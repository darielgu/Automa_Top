import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  DiscoverScanInput,
  DiscoverScanResult,
  DiscoverSearchInput,
  JobRecord,
  PortalScannerConfig,
  PortalScannerTarget
} from '../../shared/types';
import { createJob, listJobs } from './pipelineService';
import { getProfile } from './profileService';
import { scoreJobFit } from './scoring/fitScoringService';

const PORTALS_CONFIG_PATH = join(process.cwd(), 'config', 'portals.json');
const PORTAL_PROBE_TIMEOUT_MS = 15_000;
const LEVER_API_TIMEOUT_MS = 15_000;
const PROBE_USER_AGENT =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36';

const FALLBACK_PORTALS_CONFIG: PortalScannerConfig = {
  version: 1,
  targets: []
};

interface PortalProbeResult {
  ok: boolean;
  reason: string;
  status?: number;
  finalUrl?: string;
}

interface LeverPosting {
  id: string;
  text: string;
  hostedUrl: string;
  applyUrl?: string;
  description?: string;
  categories?: {
    location?: string;
    team?: string;
    commitment?: string;
    department?: string;
  };
}

function slug(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

function titleCase(value: string): string {
  return value
    .split(/\s+/)
    .map((word) => (word ? word[0].toUpperCase() + word.slice(1) : word))
    .join(' ')
    .trim();
}

function buildPortalJobUrl(target: PortalScannerTarget, query: string, location: string): string {
  const baseUrl = target.portalBaseUrl.replace(/\/+$/, '');
  const keyword = encodeURIComponent(query);
  const locationEncoded = encodeURIComponent(location);

  if (target.platform === 'linkedin') {
    return `${baseUrl}/?keywords=${keyword}&location=${locationEncoded}`;
  }

  if (target.platform === 'greenhouse') {
    return `${baseUrl}?q=${keyword}&loc=${locationEncoded}`;
  }

  if (target.platform === 'lever') {
    return `${baseUrl}?query=${keyword}&location=${locationEncoded}`;
  }

  if (target.platform === 'ashby') {
    return `${baseUrl}?search=${keyword}`;
  }

  if (target.platform === 'workday') {
    return `${baseUrl}?q=${keyword}&location=${locationEncoded}`;
  }

  return `${baseUrl}?q=${keyword}&location=${locationEncoded}`;
}

function normalizeForProbe(value: string): string {
  return value.toLowerCase().replace(/\s+/g, ' ').trim();
}

function isPortalLikelyInactive(markup: string): boolean {
  const normalized = normalizeForProbe(markup);
  const inactiveMarkers = [
    'page not found',
    'job board you were viewing is no longer active',
    'the job board you were viewing is no longer active',
    'sorry, we couldn\'t find anything here',
    '404 error',
    'just a moment...',
    'enable javascript and cookies to continue',
    'access denied'
  ];

  return inactiveMarkers.some((marker) => normalized.includes(marker));
}

function hasExpectedPortalMarkers(platform: PortalScannerTarget['platform'], markup: string): boolean {
  const normalized = normalizeForProbe(markup);

  if (platform === 'greenhouse') {
    return normalized.includes('/jobs/') || normalized.includes('greenhouse');
  }

  if (platform === 'lever') {
    return (
      normalized.includes('jobs.lever.co') ||
      normalized.includes('data-qa-posting-id') ||
      normalized.includes('posting-apply')
    );
  }

  if (platform === 'ashby') {
    return normalized.includes('ashby') || normalized.includes('/jobs/');
  }

  if (platform === 'workday') {
    return normalized.includes('myworkdayjobs') || normalized.includes('search for jobs');
  }

  return true;
}

async function probePortalTarget(
  target: PortalScannerTarget,
  cache: Map<string, PortalProbeResult>
): Promise<PortalProbeResult> {
  if (target.platform === 'linkedin') {
    return { ok: true, reason: 'skipped_linkedin_probe' };
  }

  const probeUrl = target.portalBaseUrl.replace(/\/+$/, '');
  if (cache.has(probeUrl)) {
    return cache.get(probeUrl)!;
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), PORTAL_PROBE_TIMEOUT_MS);
    const response = await fetch(probeUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': PROBE_USER_AGENT
      }
    });
    clearTimeout(timeout);

    const body = await response.text();
    const probe: PortalProbeResult = {
      ok:
        response.ok &&
        !isPortalLikelyInactive(body) &&
        hasExpectedPortalMarkers(target.platform, body),
      reason: response.ok
        ? isPortalLikelyInactive(body)
          ? 'inactive_marker_detected'
          : hasExpectedPortalMarkers(target.platform, body)
            ? 'ok'
            : 'missing_expected_markers'
        : `http_${response.status}`,
      status: response.status,
      finalUrl: response.url
    };
    cache.set(probeUrl, probe);
    return probe;
  } catch (error) {
    const message = error instanceof Error ? error.message : 'probe_failed';
    const probe: PortalProbeResult = {
      ok: false,
      reason: `probe_error:${message}`
    };
    cache.set(probeUrl, probe);
    return probe;
  }
}

function matchesAnyPlatform(target: PortalScannerTarget, platforms?: DiscoverScanInput['platforms']): boolean {
  if (!platforms || platforms.length === 0) {
    return true;
  }
  return platforms.includes(target.platform);
}

function matchesKeyword(targetQuery: string, requestedKeywords?: string[]): boolean {
  if (!requestedKeywords || requestedKeywords.length === 0) {
    return true;
  }

  const lower = targetQuery.toLowerCase();
  return requestedKeywords.some((item) => lower.includes(item.toLowerCase()));
}

function parseKeywords(input?: string[]): string[] {
  return (input ?? []).map((item) => item.trim()).filter(Boolean);
}

function stripHtml(input: string): string {
  return input.replace(/<[^>]+>/g, ' ');
}

function normalizeSearchText(input: string): string {
  return stripHtml(input).toLowerCase().replace(/[^a-z0-9\s]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function queryTokens(query: string): string[] {
  return normalizeSearchText(query)
    .split(' ')
    .map((token) => token.trim())
    .filter((token) => token.length >= 3);
}

function parseLeverCompanySlug(baseUrl: string): string | null {
  try {
    const parsed = new URL(baseUrl);
    const host = parsed.hostname.toLowerCase();
    if (!host.includes('lever.co')) {
      return null;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    return segments[0] || null;
  } catch {
    const match = baseUrl.match(/lever\.co\/([^/?#]+)/i);
    return match?.[1] ?? null;
  }
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function normalizeLeverPostingUrl(posting: LeverPosting): string {
  if (posting.hostedUrl?.trim()) {
    return posting.hostedUrl.trim();
  }
  if (posting.applyUrl?.trim()) {
    return posting.applyUrl.trim();
  }
  return '';
}

function leverPostingScore(posting: LeverPosting, query: string, desiredLocation: string): number {
  const titleText = normalizeSearchText(posting.text || '');
  const textHaystack = normalizeSearchText(
    [
      posting.text,
      posting.categories?.team,
      posting.categories?.commitment,
      posting.categories?.department,
      posting.categories?.location,
      posting.description
    ]
      .filter(Boolean)
      .join(' ')
  );
  const tokens = queryTokens(query);
  const tokenMatches = tokens.filter((token) => textHaystack.includes(token)).length;
  const titleTokenMatches = tokens.filter((token) => titleText.includes(token)).length;
  const exactPhraseMatch = normalizeSearchText(query) && textHaystack.includes(normalizeSearchText(query));
  if (tokens.length > 0 && tokenMatches === 0 && !exactPhraseMatch) {
    return -1;
  }

  const targetLocation = normalizeSearchText(desiredLocation);
  const postingLocation = normalizeSearchText(posting.categories?.location || '');
  const locationBonus = (() => {
    if (!targetLocation) {
      return 0;
    }
    if (targetLocation.includes('remote') && postingLocation.includes('remote')) {
      return 3;
    }
    if (postingLocation && (postingLocation.includes(targetLocation) || targetLocation.includes(postingLocation))) {
      return 2;
    }
    return 0;
  })();

  const hasEngineerInQuery = tokens.includes('engineer');
  const hasEngineerInTitle = titleText.includes('engineer');
  const hasInternInQuery = tokens.includes('intern') || tokens.includes('internship');
  const hasInternInTitle = titleText.includes('intern') || titleText.includes('internship');

  const intentBonus =
    (hasEngineerInQuery && hasEngineerInTitle ? 3 : 0) +
    (hasInternInQuery && hasInternInTitle ? 4 : 0);
  const intentPenalty =
    (hasEngineerInQuery && !hasEngineerInTitle ? 3 : 0) +
    (hasInternInQuery && !hasInternInTitle ? 2 : 0);

  return tokenMatches * 2 + titleTokenMatches * 4 + (exactPhraseMatch ? 2 : 0) + locationBonus + intentBonus - intentPenalty;
}

async function fetchLeverPostings(
  target: PortalScannerTarget,
  cache: Map<string, LeverPosting[]>
): Promise<LeverPosting[]> {
  const cacheKey = target.portalBaseUrl.replace(/\/+$/, '').toLowerCase();
  const existing = cache.get(cacheKey);
  if (existing) {
    return existing;
  }

  const slug = parseLeverCompanySlug(target.portalBaseUrl);
  if (!slug) {
    cache.set(cacheKey, []);
    return [];
  }

  const endpoint = `https://api.lever.co/v0/postings/${encodeURIComponent(slug)}?mode=json`;
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LEVER_API_TIMEOUT_MS);
    const response = await fetch(endpoint, {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': PROBE_USER_AGENT
      }
    });
    clearTimeout(timeout);
    if (!response.ok) {
      const fallback = await fetchLeverPostingsFromBoardHtml(target, slug);
      cache.set(cacheKey, fallback);
      return fallback;
    }

    const data = (await response.json()) as unknown;
    if (!Array.isArray(data)) {
      const fallback = await fetchLeverPostingsFromBoardHtml(target, slug);
      cache.set(cacheKey, fallback);
      return fallback;
    }

    const postings = data
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return null;
        }
        const posting = item as Record<string, unknown>;
        const id = typeof posting.id === 'string' ? posting.id : '';
        const text = typeof posting.text === 'string' ? posting.text : '';
        const hostedUrl = typeof posting.hostedUrl === 'string' ? posting.hostedUrl : '';
        const applyUrl = typeof posting.applyUrl === 'string' ? posting.applyUrl : undefined;
        const description = typeof posting.description === 'string' ? posting.description : undefined;
        const rawCategories =
          posting.categories && typeof posting.categories === 'object'
            ? (posting.categories as Record<string, unknown>)
            : {};
        const categories = {
          location: typeof rawCategories.location === 'string' ? rawCategories.location : undefined,
          team: typeof rawCategories.team === 'string' ? rawCategories.team : undefined,
          commitment: typeof rawCategories.commitment === 'string' ? rawCategories.commitment : undefined,
          department: typeof rawCategories.department === 'string' ? rawCategories.department : undefined
        };
        if (!id || !text || !hostedUrl) {
          return null;
        }
        return {
          id,
          text,
          hostedUrl,
          applyUrl,
          description,
          categories
        } as LeverPosting;
      })
      .filter((posting): posting is LeverPosting => Boolean(posting))
      .slice(0, 250);

    if (postings.length > 0) {
      cache.set(cacheKey, postings);
      return postings;
    }

    const fallback = await fetchLeverPostingsFromBoardHtml(target, slug);
    cache.set(cacheKey, fallback);
    return fallback;
  } catch {
    const slug = parseLeverCompanySlug(target.portalBaseUrl);
    const fallback = slug ? await fetchLeverPostingsFromBoardHtml(target, slug) : [];
    cache.set(cacheKey, fallback);
    return fallback;
  }
}

async function fetchLeverPostingsFromBoardHtml(
  target: PortalScannerTarget,
  companySlug: string
): Promise<LeverPosting[]> {
  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), LEVER_API_TIMEOUT_MS);
    const response = await fetch(target.portalBaseUrl.replace(/\/+$/, ''), {
      method: 'GET',
      redirect: 'follow',
      signal: controller.signal,
      headers: {
        'user-agent': PROBE_USER_AGENT
      }
    });
    clearTimeout(timeout);
    if (!response.ok) {
      return [];
    }
    const body = await response.text();

    const pattern = new RegExp(
      `https://jobs\\.lever\\.co/${escapeRegex(companySlug)}/([0-9a-f-]{8,})`,
      'gi'
    );
    const urls = new Set<string>();
    let match = pattern.exec(body);
    while (match) {
      const fullUrl = match[0];
      if (fullUrl) {
        urls.add(fullUrl);
      }
      match = pattern.exec(body);
    }

    return [...urls].slice(0, 120).map((url) => {
      const parts = url.split('/').filter(Boolean);
      const id = parts[parts.length - 1] || '';
      return {
        id,
        text: 'Lever posting',
        hostedUrl: url,
        applyUrl: `${url.replace(/\/+$/, '')}/apply`
      };
    });
  } catch {
    return [];
  }
}

export async function getPortalConfig(): Promise<PortalScannerConfig> {
  try {
    const raw = await readFile(PORTALS_CONFIG_PATH, 'utf-8');
    const parsed = JSON.parse(raw) as PortalScannerConfig;
    if (!parsed.targets || !Array.isArray(parsed.targets)) {
      return FALLBACK_PORTALS_CONFIG;
    }
    return parsed;
  } catch {
    return FALLBACK_PORTALS_CONFIG;
  }
}

export async function scanPortals(input: DiscoverScanInput = {}): Promise<DiscoverScanResult> {
  const config = await getPortalConfig();
  const profile = await getProfile();
  const requestedKeywords = parseKeywords(input.keywords);
  const locationOverride = input.location?.trim();
  const probeCache = new Map<string, PortalProbeResult>();
  const leverPostingCache = new Map<string, LeverPosting[]>();

  const jobs: JobRecord[] = [];

  for (const target of config.targets) {
    if (!matchesAnyPlatform(target, input.platforms)) {
      continue;
    }

    const probe = await probePortalTarget(target, probeCache);
    if (!probe.ok) {
      continue;
    }

    const candidateQueries =
      requestedKeywords.length > 0
        ? target.queries.filter((query) => matchesKeyword(query, requestedKeywords))
        : target.queries;

    const querySet = candidateQueries.length > 0 ? candidateQueries : target.queries;
    const location = locationOverride || target.locations[0] || 'Remote';

    if (target.platform === 'lever') {
      const postings = await fetchLeverPostings(target, leverPostingCache);
      const consumedUrls = new Set<string>();

      for (const query of querySet.slice(0, 3)) {
        const ranked = postings
          .map((posting) => ({
            posting,
            score: leverPostingScore(posting, query, location)
          }))
          .filter((entry) => entry.score >= 0)
          .sort((left, right) => right.score - left.score);

        let candidate = ranked.find((entry) => {
          const url = normalizeLeverPostingUrl(entry.posting);
          return Boolean(url) && !consumedUrls.has(url);
        });
        if (!candidate) {
          const fallbackPosting = postings.find((posting) => {
            const url = normalizeLeverPostingUrl(posting);
            return Boolean(url) && !consumedUrls.has(url);
          });
          if (fallbackPosting) {
            candidate = {
              posting: fallbackPosting,
              score: 0
            };
          }
        }
        if (!candidate) {
          continue;
        }

        const postingUrl = normalizeLeverPostingUrl(candidate.posting);
        if (!postingUrl) {
          continue;
        }
        consumedUrls.add(postingUrl);

        const title = candidate.posting.text || `${titleCase(query)} Engineer`;
        const postingLocation = candidate.posting.categories?.location?.trim() || location;

        const baseRecord: JobRecord = {
          id: 'temp',
          url: postingUrl,
          title,
          company: target.company,
          platform: target.platform,
          location: postingLocation,
          score: null,
          rawJson: {
            discovery: {
              source: 'portal_scanner',
              company: target.company,
              platform: target.platform,
              query,
              configVersion: config.version,
              probe,
              postingId: candidate.posting.id,
              hostedUrl: candidate.posting.hostedUrl,
              applyUrl: candidate.posting.applyUrl ?? null
            },
            description: `Auto-discovered from ${target.company} ${target.platform} posting for query "${query}".`
          },
          createdAt: new Date().toISOString()
        };

        const fit = scoreJobFit(baseRecord, profile);
        const persisted = await createJob({
          url: postingUrl,
          title,
          company: target.company,
          platform: target.platform,
          location: postingLocation,
          score: fit.score,
          scoreReasons: fit.reasons,
          rawJson: {
            ...(baseRecord.rawJson ?? {}),
            fitScore: {
              score: fit.score,
              reasons: fit.reasons,
              factors: fit.factors
            },
            sourceKey: `${slug(target.company)}:${slug(query)}:${slug(postingLocation)}:${slug(candidate.posting.id)}`
          }
        });
        jobs.push(persisted);
      }
      continue;
    }

    for (const query of querySet.slice(0, 3)) {
      const title = `${titleCase(query)} Engineer`;
      const jobUrl = buildPortalJobUrl(target, query, location);

      const baseRecord: JobRecord = {
        id: 'temp',
        url: jobUrl,
        title,
        company: target.company,
        platform: target.platform,
        location,
        score: null,
        rawJson: {
          discovery: {
            source: 'portal_scanner',
            company: target.company,
            platform: target.platform,
            query,
            configVersion: config.version,
            probe
          },
          description: `Auto-discovered from ${target.company} ${target.platform} portal for query "${query}".`
        },
        createdAt: new Date().toISOString()
      };

      const fit = scoreJobFit(baseRecord, profile);

      const persisted = await createJob({
        url: jobUrl,
        title,
        company: target.company,
        platform: target.platform,
        location,
        score: fit.score,
        scoreReasons: fit.reasons,
        rawJson: {
          ...(baseRecord.rawJson ?? {}),
          fitScore: {
            score: fit.score,
            reasons: fit.reasons,
            factors: fit.factors
          },
          sourceKey: `${slug(target.company)}:${slug(query)}:${slug(location)}`
        }
      });

      jobs.push(persisted);
    }
  }

  return {
    scannedTargets: config.targets.length,
    createdJobs: jobs.length,
    jobs
  };
}

export async function searchJobs(input: DiscoverSearchInput = {}): Promise<JobRecord[]> {
  const jobs = await listJobs({ platform: 'all' });
  const keyword = input.keyword?.trim().toLowerCase() ?? '';
  const location = input.location?.trim().toLowerCase() ?? '';
  const platforms = input.platforms ?? [];

  return jobs.filter((job) => {
    if (platforms.length > 0 && !platforms.includes(job.platform)) {
      return false;
    }

    if (location) {
      const jobLocation = (job.location || '').toLowerCase();
      if (!jobLocation.includes(location)) {
        return false;
      }
    }

    if (keyword) {
      const haystack = `${job.title} ${job.company} ${JSON.stringify(job.rawJson ?? {})}`.toLowerCase();
      if (!haystack.includes(keyword)) {
        return false;
      }
    }

    return true;
  });
}
