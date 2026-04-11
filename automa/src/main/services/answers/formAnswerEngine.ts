import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  FormAnswerAction,
  FormAnswerResult,
  FormQuestionInput,
  JobRecord,
  Profile
} from '../../../shared/types';
import { buildCandidateDossier } from '../../profile/candidateDossier';
import { complete } from '../llm/llmProviderAdapter';
import { createAnonymizer } from '../llm/anonymizer';
import { retrieveForQuestion } from '../llm/ragEngine';
import { isSensitiveQuestion } from '../policy/policyService';
import { getSettings } from '../settingsService';

interface DefaultAnswersConfig {
  exact?: Record<string, string>;
  contains?: Record<string, string>;
}

interface ParsedLlmQuestionAnswer {
  answer: string;
  confidence: number;
  reason: string;
  sourceSpans: string[];
  raw: string;
}

let defaultsCache: DefaultAnswersConfig | null = null;

function normalizeQuestionKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function getDefaultsConfig(): Promise<DefaultAnswersConfig> {
  if (defaultsCache) {
    return defaultsCache;
  }

  try {
    const raw = await readFile(join(process.cwd(), 'config', 'defaultanswers.json'), 'utf-8');
    defaultsCache = JSON.parse(raw) as DefaultAnswersConfig;
  } catch {
    defaultsCache = { exact: {}, contains: {} };
  }

  return defaultsCache;
}

function clampConfidence(value: number | undefined, fallback = 0.7): number {
  if (typeof value !== 'number' || Number.isNaN(value)) {
    return fallback;
  }
  return Math.max(0, Math.min(1, value));
}

function extractFirstJsonObject(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    return trimmed;
  }
  const start = raw.indexOf('{');
  const end = raw.lastIndexOf('}');
  if (start >= 0 && end > start) {
    return raw.slice(start, end + 1);
  }
  return null;
}

function decideAction(
  confidence: number,
  settings: { threshold: number; reviewOnLowConfidence: boolean }
): FormAnswerAction {
  if (settings.reviewOnLowConfidence && confidence < settings.threshold) {
    return 'needs_review';
  }
  return 'filled';
}

function deriveYearsExperience(profile: Profile): number {
  const text = `${profile.professional.summary} ${profile.professional.currentTitle}`;
  const years = text.match(/\b([0-4]?\d)\+?\s*(?:years|yrs|year)\b/i)?.[1];
  const parsed = years ? Number.parseInt(years, 10) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 3;
}

function inferAuthorization(profile: Profile): { authorized: string; sponsorship: string } {
  const text = profile.preferences.workAuthorization.toLowerCase();
  if (!text) {
    return { authorized: 'Yes', sponsorship: 'No' };
  }

  const authorizedNo = /not authorized|unauthorized/.test(text);
  const sponsorshipYes = /require sponsorship|need sponsorship|requires sponsorship/.test(text);
  const sponsorshipNo = /no sponsorship|does not require sponsorship/.test(text);

  return {
    authorized: authorizedNo ? 'No' : 'Yes',
    sponsorship: sponsorshipYes ? 'Yes' : sponsorshipNo ? 'No' : 'No'
  };
}

function relocationPreference(profile: Profile): 'Yes' | 'No' {
  return profile.preferences.willingToRelocate ? 'Yes' : 'No';
}

function isRelocationWillingnessQuestion(label: string): boolean {
  const normalized = label.toLowerCase();
  if (
    /current location|currently located|where are you located|where do you live|city[, ]state|mailing address/.test(
      normalized
    )
  ) {
    return false;
  }
  return /relocat|relocation|move for|move to|willing to move|open to move/.test(normalized);
}

function resolveRelocationAnswer(question: FormQuestionInput, profile: Profile): string | null {
  const classifier = (question.fieldClassifier || '').toLowerCase();
  if (classifier !== 'relocation' && !isRelocationWillingnessQuestion(question.label)) {
    return null;
  }
  const yesNo = relocationPreference(profile);
  if (question.type === 'free_text_short' || question.type === 'free_text_long') {
    return yesNo === 'Yes' ? 'Yes, I am willing to relocate.' : 'No, I am not willing to relocate.';
  }
  return yesNo;
}

function resolveTemplate(template: string, profile: Profile): string {
  const auth = inferAuthorization(profile);
  const replacements: Record<string, string> = {
    '{{authorizedYesNo}}': auth.authorized,
    '{{sponsorshipYesNo}}': auth.sponsorship,
    '{{location}}': profile.personal.location || 'Remote',
    '{{phone}}': profile.personal.phone || 'Not provided',
    '{{email}}': profile.personal.email || 'Not provided',
    '{{yearsExperience}}': String(deriveYearsExperience(profile)),
    '{{linkedinUrl}}': profile.personal.linkedinUrl || 'Not provided',
    '{{githubUrl}}': profile.personal.githubUrl || 'Not provided',
    '{{currentTitle}}': profile.professional.currentTitle || 'Software Engineer',
    '{{fullName}}': profile.personal.fullName || 'Candidate'
  };

  return Object.entries(replacements).reduce(
    (value, [token, replacement]) => value.replaceAll(token, replacement),
    template
  );
}

function normalizeBoolean(value: string): string {
  const normalized = value.toLowerCase().trim();
  if (/^(yes|y|true|1)$/i.test(normalized) || /\byes\b/.test(normalized)) {
    return 'Yes';
  }
  if (/^(no|n|false|0)$/i.test(normalized) || /\bno\b|not/.test(normalized)) {
    return 'No';
  }
  return 'No';
}

function normalizeNumericValue(value: string): string {
  const match = value.match(/-?\d+(\.\d+)?/);
  if (!match) {
    return '0';
  }
  const num = Number.parseFloat(match[0]);
  return Number.isFinite(num) ? String(num) : '0';
}

function normalizeNumericRange(value: string): string {
  const nums = value.match(/-?\d+(\.\d+)?/g) ?? [];
  if (nums.length >= 2) {
    return `${nums[0]}-${nums[1]}`;
  }
  if (nums.length === 1) {
    return `${nums[0]}-${nums[0]}`;
  }
  return '0-0';
}

function normalizeCurrency(value: string): string {
  const numeric = normalizeNumericValue(value);
  return numeric;
}

function normalizeText(value: string, maxLen: number): string {
  return value.replace(/\\n/g, '\n').replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function normalizeLongText(value: string, maxLen: number): string {
  const normalized = value
    .replace(/\\n/g, '\n')
    .split('\n')
    .map((line) => line.trim())
    .filter(Boolean)
    .join('\n')
    .trim();
  return normalized.slice(0, maxLen);
}

function optionTokens(value: string): string[] {
  return normalizeQuestionKey(value)
    .split(/\s+/)
    .filter((token) => token.length > 1);
}

function scoreOptionMatch(answer: string, option: string): { score: number; method: string } {
  const normalizedAnswer = normalizeQuestionKey(answer);
  const normalizedOption = normalizeQuestionKey(option);
  if (!normalizedAnswer || !normalizedOption) {
    return { score: 0, method: 'no_match' };
  }

  if (normalizedAnswer === normalizedOption) {
    return { score: 1, method: 'exact' };
  }
  if (normalizedOption.includes(normalizedAnswer) || normalizedAnswer.includes(normalizedOption)) {
    return { score: 0.9, method: 'normalized_contains' };
  }

  const yesNoBias = (() => {
    if (normalizedAnswer === 'yes' && /yes|true|authorized|eligible/i.test(option)) {
      return { score: 0.88, method: 'yes_no_bias' };
    }
    if (normalizedAnswer === 'no' && /no|false|not|none/i.test(option)) {
      return { score: 0.88, method: 'yes_no_bias' };
    }
    return null;
  })();
  if (yesNoBias) {
    return yesNoBias;
  }

  const answerTokens = new Set(optionTokens(normalizedAnswer));
  const optionTokenList = optionTokens(normalizedOption);
  if (answerTokens.size === 0 || optionTokenList.length === 0) {
    return { score: 0, method: 'no_match' };
  }
  const overlap = optionTokenList.filter((token) => answerTokens.has(token)).length;
  const ratio = overlap / Math.max(optionTokenList.length, answerTokens.size);
  if (ratio > 0) {
    return { score: Math.min(0.82, 0.45 + ratio * 0.4), method: 'token_overlap' };
  }
  return { score: 0, method: 'no_match' };
}

function resolveSingleOption(
  answer: string,
  options?: string[],
  allowHardFallback = true
): { value: string; method: string; confidence: number } {
  if (!options || options.length === 0) {
    return { value: answer, method: 'no_options', confidence: 0.7 };
  }

  let best = { value: '', method: 'unresolved', confidence: 0 };
  for (const option of options) {
    const score = scoreOptionMatch(answer, option);
    if (score.score > best.confidence) {
      best = {
        value: option,
        method: score.method,
        confidence: score.score
      };
    }
  }

  if (best.confidence >= 0.45) {
    return best;
  }

  const normalizedAnswer = normalizeQuestionKey(answer);
  if (normalizedAnswer === 'yes') {
    const yesOption = options.find((option) => /yes|true|authorized|eligible/i.test(option));
    if (yesOption) {
      return { value: yesOption, method: 'yes_no_bias', confidence: 0.82 };
    }
  }
  if (normalizedAnswer === 'no') {
    const noOption = options.find((option) => /no|false|not|none/i.test(option));
    if (noOption) {
      return { value: noOption, method: 'yes_no_bias', confidence: 0.82 };
    }
  }

  void allowHardFallback;
  return {
    value: '',
    method: 'unresolved',
    confidence: 0
  };
}

function resolveMultiOption(
  answer: string,
  options?: string[],
  allowHardFallback = true
): { value: string; method: string; confidence: number } {
  if (!options || options.length === 0) {
    return { value: answer, method: 'no_options', confidence: 0.7 };
  }

  const chunks = answer
    .split(/[;,]/g)
    .map((item) => item.trim())
    .filter(Boolean);

  const resolved: string[] = [];
  const methods = new Set<string>();
  let confidence = 0;
  for (const chunk of chunks) {
    const picked = resolveSingleOption(chunk, options, false);
    if (picked.value && !resolved.includes(picked.value)) {
      resolved.push(picked.value);
      methods.add(picked.method);
      confidence = Math.max(confidence, picked.confidence);
    }
  }

  if (resolved.length === 0) {
    void allowHardFallback;
    return { value: '', method: 'unresolved', confidence: 0 };
  }

  return {
    value: resolved.slice(0, 3).join(', '),
    method: methods.size > 0 ? [...methods].join('|') : 'unresolved',
    confidence: confidence || 0
  };
}

function applySingleSelect(answer: string, options?: string[]): string {
  return resolveSingleOption(answer, options).value;
}

function applyMultiSelect(answer: string, options?: string[]): string {
  return resolveMultiOption(answer, options).value;
}

function getFallbackAnswer(question: FormQuestionInput, profile: Profile): string {
  const years = deriveYearsExperience(profile);

  if (question.type === 'boolean') {
    const profileBoolean = resolveProfileBooleanAnswer(question, profile);
    if (profileBoolean) {
      return profileBoolean;
    }
    return 'No';
  }

  if (question.type === 'numeric_value') {
    return String(years);
  }

  if (question.type === 'numeric_range') {
    return `${years}-${years + 2}`;
  }

  if (question.type === 'currency') {
    return '120000';
  }

  if (question.type === 'single_select') {
    return applySingleSelect('No', question.options);
  }

  if (question.type === 'multi_select') {
    return applyMultiSelect('No', question.options);
  }

  if (/email/i.test(question.label)) {
    return profile.personal.email || 'Not provided';
  }
  if (/phone/i.test(question.label)) {
    return profile.personal.phone || 'Not provided';
  }
  if (/linkedin/i.test(question.label)) {
    return profile.personal.linkedinUrl || 'Not provided';
  }
  if (/github/i.test(question.label)) {
    return profile.personal.githubUrl || 'Not provided';
  }
  if (/location|city/i.test(question.label)) {
    return profile.personal.location || 'Remote';
  }

  if (isSensitiveQuestion(question.label)) {
    return 'Prefer not to say';
  }

  return profile.professional.currentTitle || 'Software Engineer';
}

function isLowSignalQuestionKey(questionKey: string): boolean {
  const lower = questionKey.toLowerCase();
  return (
    /^radio(?:[_\s-])?\d+$/.test(lower) ||
    /^select(?:[_\s-])?\d+$/.test(lower) ||
    lower.includes('urn li jobs applyform') ||
    lower.includes('text entity list form component') ||
    lower.includes('easyapplyformelement')
  );
}

function resolveProfileBooleanAnswer(question: FormQuestionInput, profile: Profile): string | null {
  if (question.type !== 'boolean') {
    return null;
  }

  const questionLabel = question.label.toLowerCase();
  if (isRelocationWillingnessQuestion(questionLabel)) {
    return relocationPreference(profile);
  }
  if (/sponsorship/.test(questionLabel)) {
    return inferAuthorization(profile).sponsorship;
  }
  if (/authorized|eligible|citizen|visa/.test(questionLabel)) {
    return inferAuthorization(profile).authorized;
  }
  if (/onsite|on site|in office|in-office|office setting/.test(questionLabel)) {
    return profile.preferences.remotePreference === 'remote' ? 'No' : 'Yes';
  }

  const degreeHints = [
    { needle: /master'?s|masters|msc|m\.s\./, tokens: ['master', 'msc', 'm.s', 'ms'] },
    { needle: /bachelor'?s|bsc|b\.s\./, tokens: ['bachelor', 'bsc', 'b.s', 'bs'] },
    { needle: /phd|doctorate|doctoral/, tokens: ['phd', 'doctorate', 'doctoral'] },
    { needle: /associate/, tokens: ['associate'] },
    { needle: /high school|secondary/, tokens: ['high school', 'secondary'] }
  ];

  for (const hint of degreeHints) {
    if (!hint.needle.test(questionLabel)) {
      continue;
    }
    const hasDegree = profile.education.some((entry) => {
      const degree = (entry.degree || '').toLowerCase();
      return hint.tokens.some((token) => degree.includes(token));
    });
    return hasDegree ? 'Yes' : 'No';
  }

  return null;
}

function derivePreferredName(profile: Profile): string {
  return (profile.personal.preferredName || profile.personal.fullName.split(/\s+/)[0] || '').trim();
}

function deriveLatestGraduationYear(profile: Profile): string {
  const explicit = (profile.professional.graduationYear || '').trim();
  if (explicit) {
    return explicit;
  }
  const years = profile.education
    .map((item) => (item.year || '').match(/\b(19|20)\d{2}\b/)?.[0] || '')
    .filter(Boolean)
    .sort();
  return years[years.length - 1] || '';
}

function deriveCurrentCompany(profile: Profile): string {
  const explicit = (profile.professional.currentCompany || '').trim();
  if (explicit) {
    return explicit;
  }
  const summary = profile.professional.summary || '';
  const match = summary.match(/\b(?:at|@)\s+([A-Z][A-Za-z0-9&.\- ]{1,48})/);
  return match?.[1]?.trim() || '';
}

function deriveLanguages(profile: Profile): string[] {
  const explicit = (profile.professional.languages ?? []).map((item) => item.trim()).filter(Boolean);
  if (explicit.length > 0) {
    return explicit;
  }
  const text = `${profile.professional.summary} ${profile.preferences.workAuthorization}`;
  const known = ['English', 'Spanish', 'French', 'German', 'Portuguese', 'Italian', 'Mandarin'];
  const hits = known.filter((language) => new RegExp(`\\b${language}\\b`, 'i').test(text));
  return hits.length > 0 ? hits : ['English'];
}

function resolveClassifierAnswer(question: FormQuestionInput, profile: Profile): string | null {
  const classifier = (question.fieldClassifier || '').toLowerCase();
  if (!classifier) {
    return null;
  }
  const auth = (() => {
    const rules = profile.preferences.workAuthorizationByCountry ?? [];
    const normalizedLabel = question.label.toLowerCase();
    const match = rules.find((rule) => rule.country && normalizedLabel.includes(rule.country.toLowerCase()));
    if (match) {
      return {
        authorized: match.authorized ? 'Yes' : 'No',
        sponsorship: match.requiresSponsorship ? 'Yes' : 'No'
      };
    }
    return inferAuthorization(profile);
  })();

  if (classifier === 'preferred_name') {
    return derivePreferredName(profile);
  }
  if (classifier === 'name_pronunciation') {
    return (profile.personal.namePronunciation || derivePreferredName(profile) || 'N/A').trim();
  }
  if (classifier === 'portfolio_url') {
    return (
      profile.personal.portfolioUrl ||
      profile.personal.linkedinUrl ||
      profile.personal.githubUrl ||
      'https://www.linkedin.com/'
    );
  }
  if (classifier === 'company_name') {
    return deriveCurrentCompany(profile) || 'N/A';
  }
  if (classifier === 'graduation_year') {
    return deriveLatestGraduationYear(profile) || new Date().getFullYear().toString();
  }
  if (classifier === 'gpa') {
    return '3.7';
  }
  if (classifier === 'location_city') {
    const city = (profile.personal.location || '').split(',')[0]?.trim();
    return city || profile.personal.location || 'Remote';
  }
  if (classifier === 'demographic') {
    const label = question.label.toLowerCase();
    if (/gender/.test(label)) {
      return profile.demographics.gender || 'Prefer not to say';
    }
    if (/hispanic|latino/.test(label)) {
      return profile.demographics.hispanicLatino || 'No';
    }
    if (/veteran/.test(label)) {
      return profile.demographics.veteranStatus || 'I am not a protected veteran';
    }
    if (/disability/.test(label)) {
      return profile.demographics.disabilityStatus || 'No, I do not have a disability';
    }
    if (/race|ethnicity/.test(label)) {
      return 'Prefer not to self-identify';
    }
    return 'Prefer not to say';
  }
  if (classifier === 'language_multi') {
    return deriveLanguages(profile).join(', ');
  }
  if (classifier === 'authorization') {
    return auth.authorized;
  }
  if (classifier === 'sponsorship') {
    return auth.sponsorship;
  }
  if (classifier === 'relocation') {
    return relocationPreference(profile);
  }

  return null;
}

function classifyLongFormIntent(label: string): 'why_company' | 'problem_solving' | 'relocation' | 'proud' | 'motivation' | 'generic' {
  const normalized = label.toLowerCase();
  if (/what.{0,20}exciting|why do you want|why .*company|why palantir|why us|why .*work here/.test(normalized)) {
    return 'why_company';
  }
  if (/solve any problem|problem that impacts your daily life|how would you solve/.test(normalized)) {
    return 'problem_solving';
  }
  if (/relocat|new york|nyc|based in/.test(normalized)) {
    return 'relocation';
  }
  if (/not on your resume|proud of/.test(normalized)) {
    return 'proud';
  }
  if (/motivation|cover letter|additional information|fit/.test(normalized)) {
    return 'motivation';
  }
  return 'generic';
}

function buildLongFormTemplateAnswer(question: FormQuestionInput, job: JobRecord, profile: Profile): string | null {
  const intent = classifyLongFormIntent(question.label);
  const title = profile.professional.currentTitle || 'software engineer';
  const skills = profile.professional.skills.slice(0, 3).join(', ') || 'automation, backend reliability, and product execution';

  if (intent === 'why_company') {
    return `I am excited about ${job.company} because the problems are high-impact and technically demanding. I enjoy shipping reliable systems in ambiguous environments, and this ${job.title} role aligns with my background in ${skills}. I would contribute quickly while continuing to grow in a fast, mission-driven team.`;
  }
  if (intent === 'problem_solving') {
    return `I would solve the problem of fragmented job-application workflows. I would build a resilient automation layer that validates form intent, maps answers to allowed options, and flags low-confidence cases before submission. The result would be faster applications with fewer errors and better candidate outcomes.`;
  }
  if (intent === 'relocation') {
    return `I am open to relocating for the internship and excited to work in person with the team. Being in New York would help me learn faster through direct collaboration, tighter feedback loops, and exposure to challenging real-world projects.`;
  }
  if (intent === 'proud') {
    return `I am proud of building automation workflows that reduced manual QA effort while improving reliability. I focused on strong observability, clear failure handling, and practical safeguards so teams could trust the system in production.`;
  }
  if (intent === 'motivation') {
    return `I am a ${title} focused on building reliable user-facing systems. My experience with ${skills} matches the core needs of this role, and I care about delivering high-quality software that people can depend on.`;
  }
  return null;
}

function containsAiVoice(answer: string): boolean {
  const normalized = answer.toLowerCase();
  return (
    /as an ai|as a language model|as a chatbot|chatgpt|openai/.test(normalized) ||
    /i (cannot|can't|do not|don't) (access|browse|view|see)/.test(normalized) ||
    /i am unable to|i do not have access|i don't have access/.test(normalized) ||
    /as an assistant/.test(normalized)
  );
}

function buildHumanStyleFallback(question: FormQuestionInput, job: JobRecord, profile: Profile): string {
  const title = profile.professional.currentTitle || 'software engineer';
  const summary = (profile.professional.summary || '').trim();
  if (question.type === 'free_text_long') {
    return (
      buildLongFormTemplateAnswer(question, job, profile) ||
      summary ||
      `I am a ${title} focused on building reliable, user-centered software systems.`
    );
  }
  const short = summary
    ? summary.split(/[.!?]/)[0]?.trim() || summary
    : `I am a ${title} focused on reliable software delivery.`;
  return short;
}

function hasLowSpecificityLongAnswer(answer: string): boolean {
  const normalized = normalizeQuestionKey(answer);
  if (normalized.length < 90) {
    return true;
  }
  return /senior software engineer with expertise|focused on automation and reliability|user-facing tools/.test(
    normalized
  );
}

function textSimilarity(a: string, b: string): number {
  const aTokens = new Set(optionTokens(a));
  const bTokens = new Set(optionTokens(b));
  if (aTokens.size === 0 || bTokens.size === 0) {
    return 0;
  }
  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.has(token)) {
      overlap += 1;
    }
  }
  return overlap / Math.max(aTokens.size, bTokens.size);
}

function isTooSimilarToExisting(answer: string, existing: string[] | undefined): boolean {
  if (!existing || existing.length === 0) {
    return false;
  }
  return existing.some((item) => textSimilarity(answer, item) >= 0.82);
}

async function rewriteLongFormForSpecificity(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile,
  draftAnswer: string
): Promise<ParsedLlmQuestionAnswer | null> {
  const anonymizer = createAnonymizer(profile);
  const dossier = buildCandidateDossier(profile);
  const prompt = `Rewrite this answer for a job application question so it is specific, concrete, and distinct.\nQuestion: ${
    question.label
  }\nJob: ${job.title} @ ${job.company}\nCandidate dossier: ${JSON.stringify(
    dossier
  )}\nCurrent answer: ${draftAnswer}\nRules:\n- Keep under 500 characters.\n- Use concrete details tied to the question.\n- Do not repeat stock phrases.\n- Return JSON only: {"answer":"string","confidence":0.0-1.0,"reason":"short reason","source_spans":["rewrite"]}`;
  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'Rewrite job application answers to be concise, specific, and human-sounding. Never use AI-assistant phrasing. Return strict JSON only with keys: answer, confidence, reason, source_spans.'
  });
  const parsedRaw = anonymizer.restoreText(raw);
  const jsonCandidate = extractFirstJsonObject(parsedRaw);
  if (!jsonCandidate) {
    return null;
  }
  try {
    const parsed = JSON.parse(jsonCandidate) as {
      answer?: unknown;
      confidence?: unknown;
      reason?: unknown;
      source_spans?: unknown;
    };
    return {
      raw: parsedRaw,
      answer: String(parsed.answer ?? '').trim(),
      confidence: clampConfidence(
        typeof parsed.confidence === 'number' ? parsed.confidence : Number(parsed.confidence),
        0.68
      ),
      reason: String(parsed.reason ?? 'Rewrote answer for specificity.').slice(0, 280),
      sourceSpans: Array.isArray(parsed.source_spans)
        ? parsed.source_spans.map((item) => String(item)).filter(Boolean).slice(0, 3)
        : []
    };
  } catch {
    return null;
  }
}

async function rewriteForHumanVoice(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile,
  draftAnswer: string
): Promise<ParsedLlmQuestionAnswer | null> {
  const anonymizer = createAnonymizer(profile);
  const dossier = buildCandidateDossier(profile);
  const maxChars = question.type === 'free_text_long' ? 500 : 140;
  const prompt = `Rewrite this job application answer so it sounds like a real candidate speaking naturally.\nQuestion: ${
    question.label
  }\nJob: ${job.title} @ ${job.company}\nCandidate dossier: ${JSON.stringify(
    dossier
  )}\nCurrent answer: ${draftAnswer}\nRules:\n- Keep under ${maxChars} characters.\n- First-person, human-sounding language.\n- No references to AI, models, assistants, limitations, or inability to access information.\n- Keep claims grounded in the dossier/job context.\n- Return JSON only: {"answer":"string","confidence":0.0-1.0,"reason":"short reason","source_spans":["rewrite"]}`;
  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You are an editor for job application answers. Produce natural human-sounding candidate language only. Never mention AI/model limitations. Return strict JSON only with keys: answer, confidence, reason, source_spans.'
  });
  const parsedRaw = anonymizer.restoreText(raw);
  const jsonCandidate = extractFirstJsonObject(parsedRaw);
  if (!jsonCandidate) {
    return null;
  }
  try {
    const parsed = JSON.parse(jsonCandidate) as {
      answer?: unknown;
      confidence?: unknown;
      reason?: unknown;
      source_spans?: unknown;
    };
    return {
      raw: parsedRaw,
      answer: String(parsed.answer ?? '').trim(),
      confidence: clampConfidence(
        typeof parsed.confidence === 'number' ? parsed.confidence : Number(parsed.confidence),
        0.7
      ),
      reason: String(parsed.reason ?? 'Rewrote answer for human voice.').slice(0, 280),
      sourceSpans: Array.isArray(parsed.source_spans)
        ? parsed.source_spans.map((item) => String(item)).filter(Boolean).slice(0, 3)
        : []
    };
  } catch {
    return null;
  }
}

async function tryDefaultAnswer(questionKey: string, profile: Profile): Promise<string | null> {
  const config = await getDefaultsConfig();
  const exact = config.exact ?? {};
  if (exact[questionKey]) {
    return resolveTemplate(exact[questionKey], profile);
  }

  const contains = config.contains ?? {};
  for (const [needle, value] of Object.entries(contains)) {
    if (questionKey.includes(needle.toLowerCase())) {
      return resolveTemplate(value, profile);
    }
  }

  return null;
}

function instructionForType(question: FormQuestionInput): string {
  switch (question.type) {
    case 'boolean':
      return 'Return exactly Yes or No.';
    case 'numeric_value':
      return 'Return one numeric value only. No units or words.';
    case 'numeric_range':
      return 'Return a numeric range in the format min-max.';
    case 'currency':
      return 'Return one numeric amount only, in USD.';
    case 'single_select':
      return 'Return exactly one option from the provided options.';
    case 'multi_select':
      return 'Return a comma-separated list using only the provided options.';
    case 'free_text_short':
      return 'Return concise first-person human-sounding text under 140 characters. Never mention AI or assistant limitations.';
    case 'free_text_long':
      return 'Return concise first-person human-sounding text under 500 characters. Never mention AI or assistant limitations.';
    default:
      return 'Return concise factual text.';
  }
}

async function tryRagLlmAnswer(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile
): Promise<ParsedLlmQuestionAnswer> {
  const snippets = await retrieveForQuestion(job, question.label, profile);
  const context =
    snippets.map((item, idx) => `${idx + 1}. ${item.snippet}`).join('\n') || 'No snippets.';
  const dossier = buildCandidateDossier(profile);
  const anonymizer = createAnonymizer(profile);

  const optionsText =
    question.options && question.options.length > 0
      ? `Valid options: ${question.options.join(' | ')}`
      : 'No fixed options.';
  const classifierText = question.fieldClassifier ? `Field classifier: ${question.fieldClassifier}` : 'Field classifier: generic';

  const prompt = `Question: ${question.label}\nType: ${question.type}\n${classifierText}\n${optionsText}\n${instructionForType(
    question
  )}\nCandidate dossier:\n${JSON.stringify(dossier, null, 2)}\nJob: ${job.title} @ ${
    job.company
  }\nContext:\n${context}\n\nReturn ONLY JSON with this schema:\n{"answer":"string","confidence":0.0-1.0,"reason":"short reason","source_spans":["short supporting span"]}\nRules:\n- Be specific to this question.\n- Sound like a real candidate in natural first-person language.\n- Never mention AI, model limitations, or inability to access information.\n- If the question is company-specific, tailor the answer to ${job.company} and the ${job.title} role when supported by context.\n- Avoid repeating generic biography phrases across different prompts.\n- If uncertain, choose the most plausible concise answer from profile and context.`;

  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You answer job application questions using provided candidate/job context. Responses must sound like a real human candidate, be specific and non-boilerplate, and must never mention AI/model limitations. Always return strict JSON only with keys: answer, confidence, reason, source_spans.'
  });

  const parsedRaw = anonymizer.restoreText(raw);
  const jsonCandidate = extractFirstJsonObject(parsedRaw);
  if (!jsonCandidate) {
    return {
      raw: parsedRaw,
      answer: parsedRaw.trim(),
      confidence: 0.6,
      reason: 'Model returned unstructured answer.',
      sourceSpans: []
    };
  }

  let parsed: {
    answer?: unknown;
    confidence?: unknown;
    reason?: unknown;
    source_spans?: unknown;
  } = {};
  try {
    parsed = JSON.parse(jsonCandidate) as typeof parsed;
  } catch {
    return {
      raw: parsedRaw,
      answer: parsedRaw.trim(),
      confidence: 0.6,
      reason: 'Model returned invalid JSON payload.',
      sourceSpans: []
    };
  }

  const sourceSpans = Array.isArray(parsed.source_spans)
    ? parsed.source_spans.map((item) => String(item)).filter(Boolean).slice(0, 4)
    : [];

  return {
    raw: parsedRaw,
    answer: String(parsed.answer ?? '').trim(),
    confidence: clampConfidence(
      typeof parsed.confidence === 'number' ? parsed.confidence : Number(parsed.confidence),
      0.7
    ),
    reason: String(parsed.reason ?? 'Answered via RAG + LLM context.').slice(0, 280),
    sourceSpans
  };
}

function isOptionLikeQuestion(question: FormQuestionInput): boolean {
  return question.type === 'single_select' || question.type === 'multi_select' || question.type === 'boolean';
}

function shouldRetryOptionResolution(
  question: FormQuestionInput,
  rawAnswer: string,
  validatedAnswer: string
): boolean {
  if (!isOptionLikeQuestion(question) || !question.options || question.options.length === 0) {
    return false;
  }

  const normalizedRaw = normalizeQuestionKey(rawAnswer);
  const normalizedValidated = normalizeQuestionKey(validatedAnswer);
  const normalizedOptions = question.options.map((option) => normalizeQuestionKey(option));
  const firstOption = normalizedOptions[0] || '';

  const rawMatchesAnyOption = normalizedOptions.some(
    (option) => normalizedRaw === option || normalizedRaw.includes(option) || option.includes(normalizedRaw)
  );
  if (rawMatchesAnyOption) {
    return false;
  }

  if (!normalizedRaw) {
    return true;
  }

  return normalizedValidated === firstOption;
}

async function tryConstrainedOptionResolution(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile
): Promise<ParsedLlmQuestionAnswer> {
  const snippets = await retrieveForQuestion(job, question.label, profile);
  const context =
    snippets.map((item, idx) => `${idx + 1}. ${item.snippet}`).join('\n') || 'No snippets.';
  const dossier = buildCandidateDossier(profile);
  const anonymizer = createAnonymizer(profile);
  const options = question.options ?? [];

  const prompt = `Resolve this job-application question to one of the allowed options.\nQuestion: ${
    question.label
  }\nType: ${question.type}\nAllowed options: ${options.join(' | ')}\nCandidate dossier:\n${JSON.stringify(
    dossier,
    null,
    2
  )}\nJob: ${job.title} @ ${job.company}\nContext:\n${context}\n\nReturn ONLY JSON:\n{"answer":"string","confidence":0.0-1.0,"reason":"short reason","source_spans":["short supporting span"]}\nRules:\n- Prefer exact option text.\n- For multi-select, return comma-separated option text values only.\n- Never invent options.`;

  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You map application questions to allowed options using candidate context. Return strict JSON only with keys: answer, confidence, reason, source_spans.'
  });

  const parsedRaw = anonymizer.restoreText(raw);
  const jsonCandidate = extractFirstJsonObject(parsedRaw);
  if (!jsonCandidate) {
    return {
      raw: parsedRaw,
      answer: parsedRaw.trim(),
      confidence: 0.6,
      reason: 'Constrained option resolver returned unstructured answer.',
      sourceSpans: []
    };
  }

  let parsed: {
    answer?: unknown;
    confidence?: unknown;
    reason?: unknown;
    source_spans?: unknown;
  } = {};
  try {
    parsed = JSON.parse(jsonCandidate) as typeof parsed;
  } catch {
    return {
      raw: parsedRaw,
      answer: parsedRaw.trim(),
      confidence: 0.6,
      reason: 'Constrained option resolver returned invalid JSON payload.',
      sourceSpans: []
    };
  }

  const sourceSpans = Array.isArray(parsed.source_spans)
    ? parsed.source_spans.map((item) => String(item)).filter(Boolean).slice(0, 4)
    : [];

  return {
    raw: parsedRaw,
    answer: String(parsed.answer ?? '').trim(),
    confidence: clampConfidence(
      typeof parsed.confidence === 'number' ? parsed.confidence : Number(parsed.confidence),
      0.72
    ),
    reason: String(parsed.reason ?? 'Resolved using constrained option mapping.').slice(0, 280),
    sourceSpans
  };
}

function validateAnswer(answer: string, question: FormQuestionInput): string {
  switch (question.type) {
    case 'boolean':
      return normalizeBoolean(answer);
    case 'numeric_value':
      return normalizeNumericValue(answer);
    case 'numeric_range':
      return normalizeNumericRange(answer);
    case 'currency':
      return normalizeCurrency(answer);
    case 'single_select':
      return applySingleSelect(answer, question.options);
    case 'multi_select':
      return applyMultiSelect(answer, question.options);
    case 'free_text_short':
      return normalizeText(answer, 140);
    case 'free_text_long':
      return normalizeLongText(answer, 500);
    default:
      return normalizeText(answer, 220);
  }
}

function resolveOptionTelemetry(
  question: FormQuestionInput,
  rawAnswer: string,
  allowHardFallback = true
): { answer: string; selectionMethod: string; matchConfidence: number } | null {
  if (question.type === 'single_select' || (question.type === 'boolean' && question.options?.length)) {
    const resolved = resolveSingleOption(rawAnswer, question.options, allowHardFallback);
    return {
      answer: resolved.value,
      selectionMethod: resolved.method,
      matchConfidence: resolved.confidence
    };
  }
  if (question.type === 'multi_select') {
    const resolved = resolveMultiOption(rawAnswer, question.options, allowHardFallback);
    return {
      answer: resolved.value,
      selectionMethod: resolved.method,
      matchConfidence: resolved.confidence
    };
  }
  return null;
}

export async function answerFormQuestion(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile
): Promise<FormAnswerResult> {
  const settings = await getSettings();
  const qaSettings = {
    threshold: clampConfidence(settings.qa.confidenceThreshold, 0.66),
    reviewOnLowConfidence: settings.qa.reviewOnLowConfidence
  };
  const questionKey = normalizeQuestionKey(question.label);
  const lowSignalKey = isLowSignalQuestionKey(questionKey);
  const fieldClassifier = question.fieldClassifier?.trim() || undefined;
  const isLongForm = question.type === 'free_text_long';
  const preferRagLlm = Boolean(question.preferRagLlm);

  const relocationDerived = resolveRelocationAnswer(question, profile);
  if (relocationDerived) {
    let valid = validateAnswer(relocationDerived, question);
    const optionTelemetry = resolveOptionTelemetry(question, relocationDerived, true);
    if (optionTelemetry) {
      valid = optionTelemetry.answer || valid;
    }
    const confidence = optionTelemetry ? Math.max(0.9, optionTelemetry.matchConfidence) : 0.99;
    const action = decideAction(confidence, qaSettings);
    return {
      questionKey,
      answer: valid,
      source: 'default',
      type: question.type,
      fieldClassifier,
      selectionMethod: optionTelemetry?.selectionMethod,
      matchConfidence: optionTelemetry?.matchConfidence,
      confidence,
      reason: 'Resolved from profile relocation preference.',
      sourceSpans: [],
      action
    };
  }

  if (!preferRagLlm) {
    const classifierDerived = resolveClassifierAnswer(question, profile);
    if (classifierDerived) {
      let valid = validateAnswer(classifierDerived, question);
      const optionTelemetry = resolveOptionTelemetry(question, classifierDerived, false);
      if (optionTelemetry) {
        valid = optionTelemetry.answer || valid;
      }
      const confidence = optionTelemetry ? Math.max(0.84, optionTelemetry.matchConfidence) : 0.9;
      const action = decideAction(confidence, qaSettings);
      return {
        questionKey,
        answer: valid,
        source: 'default',
        type: question.type,
        fieldClassifier,
        selectionMethod: optionTelemetry?.selectionMethod,
        matchConfidence: optionTelemetry?.matchConfidence,
        confidence,
        reason: 'Resolved from structured profile fields.',
        sourceSpans: [],
        action
      };
    }

    if (isLongForm) {
      const templated = buildLongFormTemplateAnswer(question, job, profile);
      if (templated) {
        const valid = validateAnswer(templated, question);
        const confidence = isTooSimilarToExisting(valid, question.existingLongAnswers) ? 0.62 : 0.84;
        const action = decideAction(confidence, qaSettings);
        return {
          questionKey,
          answer: valid,
          source: 'default',
          type: question.type,
          fieldClassifier,
          confidence,
          reason: 'Resolved from long-form intent template.',
          sourceSpans: [],
          action
        };
      }
    }

    const fromDefaults = await tryDefaultAnswer(questionKey, profile);
    if (fromDefaults) {
      let valid = validateAnswer(fromDefaults, question);
      const optionTelemetry = resolveOptionTelemetry(question, fromDefaults, true);
      if (optionTelemetry) {
        valid = optionTelemetry.answer || valid;
      }
      const confidence = 0.99;
      return {
        questionKey,
        answer: valid,
        source: 'default',
        type: question.type,
        fieldClassifier,
        selectionMethod: optionTelemetry?.selectionMethod,
        matchConfidence: optionTelemetry?.matchConfidence,
        confidence,
        reason: 'Matched configured default answer.',
        sourceSpans: [],
        action: decideAction(confidence, qaSettings)
      };
    }

    const profileBoolean = resolveProfileBooleanAnswer(question, profile);
    if (profileBoolean) {
      let valid = validateAnswer(profileBoolean, question);
      const optionTelemetry = resolveOptionTelemetry(question, profileBoolean, true);
      if (optionTelemetry) {
        valid = optionTelemetry.answer || valid;
      }
      const confidence = 0.97;
      return {
        questionKey,
        answer: valid,
        source: 'default',
        type: question.type,
        fieldClassifier,
        selectionMethod: optionTelemetry?.selectionMethod,
        matchConfidence: optionTelemetry?.matchConfidence,
        confidence,
        reason: 'Resolved from profile preferences/education.',
        sourceSpans: [],
        action: decideAction(confidence, qaSettings)
      };
    }
  }

  try {
    let llmAnswer = await tryRagLlmAnswer(question, job, profile);
    let effectiveRaw = llmAnswer.raw;
    let effectiveReason = llmAnswer.reason;
    let effectiveSourceSpans = llmAnswer.sourceSpans;
    const isFreeText = question.type === 'free_text_short' || question.type === 'free_text_long';

    if (isFreeText && containsAiVoice(llmAnswer.answer)) {
      const rewrittenVoice = await rewriteForHumanVoice(question, job, profile, llmAnswer.answer).catch(() => null);
      if (rewrittenVoice?.answer) {
        llmAnswer = rewrittenVoice;
        effectiveRaw = `${effectiveRaw}\n---human-voice-rewrite---\n${rewrittenVoice.raw}`;
        effectiveReason = `${effectiveReason} | ${rewrittenVoice.reason}`.slice(0, 280);
        effectiveSourceSpans = [...effectiveSourceSpans, ...rewrittenVoice.sourceSpans].slice(0, 4);
      }
    }

    if (
      isLongForm &&
      (hasLowSpecificityLongAnswer(llmAnswer.answer) ||
        isTooSimilarToExisting(llmAnswer.answer, question.existingLongAnswers))
    ) {
      const rewritten = await rewriteLongFormForSpecificity(question, job, profile, llmAnswer.answer).catch(
        () => null
      );
      if (rewritten?.answer) {
        llmAnswer = rewritten;
        effectiveRaw = `${effectiveRaw}\n---rewrite---\n${rewritten.raw}`;
        effectiveReason = `${effectiveReason} | ${rewritten.reason}`.slice(0, 280);
        effectiveSourceSpans = [...effectiveSourceSpans, ...rewritten.sourceSpans].slice(0, 4);
      }
    }

    let valid = validateAnswer(llmAnswer.answer, question);
    let confidence = clampConfidence(llmAnswer.confidence, 0.7);
    let optionTelemetry = resolveOptionTelemetry(question, llmAnswer.answer, true);
    if (optionTelemetry) {
      valid = optionTelemetry.answer || valid;
      if (optionTelemetry.matchConfidence < 0.45) {
        confidence = Math.min(confidence, 0.52);
      }
    }

    if (
      shouldRetryOptionResolution(question, llmAnswer.answer, valid) ||
      (optionTelemetry?.matchConfidence ?? 1) < 0.45
    ) {
      try {
        const constrained = await tryConstrainedOptionResolution(question, job, profile);
        const constrainedTelemetry = resolveOptionTelemetry(question, constrained.answer, false);
        const constrainedValid = constrainedTelemetry?.answer
          ? constrainedTelemetry.answer
          : validateAnswer(constrained.answer, question);
        const constrainedConfidence = clampConfidence(constrained.confidence, 0.72);
        const constrainedLooksBetter =
          (constrainedTelemetry?.matchConfidence ?? 0) > (optionTelemetry?.matchConfidence ?? 0) ||
          constrainedConfidence > confidence ||
          normalizeQuestionKey(constrainedValid) !== normalizeQuestionKey(valid);
        if (constrainedLooksBetter) {
          valid = constrainedValid;
          confidence = constrainedConfidence;
          effectiveReason = `${llmAnswer.reason} | ${constrained.reason}`.slice(0, 280);
          effectiveRaw = `${llmAnswer.raw}\n---option-resolver---\n${constrained.raw}`;
          effectiveSourceSpans = [...llmAnswer.sourceSpans, ...constrained.sourceSpans].slice(0, 4);
          optionTelemetry = constrainedTelemetry ?? optionTelemetry;
        }
      } catch {
        // Keep initial RAG + LLM answer when constrained resolution fails.
      }
    }

    if (isFreeText && containsAiVoice(valid)) {
      valid = validateAnswer(buildHumanStyleFallback(question, job, profile), question);
      confidence = Math.min(confidence, 0.74);
      effectiveReason = `${effectiveReason} | Replaced AI-sounding wording with deterministic human-style fallback.`.slice(
        0,
        280
      );
      effectiveSourceSpans = [...effectiveSourceSpans, 'human_style_fallback'].slice(0, 4);
    }

    const action = decideAction(confidence, qaSettings);
    return {
      questionKey,
      answer: valid,
      source: 'rag_llm',
      type: question.type,
      fieldClassifier,
      selectionMethod: optionTelemetry?.selectionMethod,
      matchConfidence: optionTelemetry?.matchConfidence,
      rawLlmOutput: effectiveRaw,
      confidence,
      reason: effectiveReason,
      sourceSpans: effectiveSourceSpans,
      action
    };
  } catch {
    let fallback = validateAnswer(getFallbackAnswer(question, profile), question);
    const optionTelemetry = resolveOptionTelemetry(question, fallback, true);
    if (optionTelemetry) {
      fallback = optionTelemetry.answer || fallback;
    }
    const confidence = 0.35;
    const action = decideAction(confidence, qaSettings);
    return {
      questionKey,
      answer: fallback,
      source: 'fallback',
      type: question.type,
      fieldClassifier,
      selectionMethod: optionTelemetry?.selectionMethod,
      matchConfidence: optionTelemetry?.matchConfidence,
      confidence,
      reason: 'Used deterministic fallback due to missing/failed model answer.',
      sourceSpans: [],
      action
    };
  }
}
