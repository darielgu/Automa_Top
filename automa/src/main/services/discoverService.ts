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
