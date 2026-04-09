import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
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
import { getCachedAnswer, normalizeQuestionKey, saveAnswer } from './answerCacheService';

interface DefaultAnswersConfig {
  exact?: Record<string, string>;
  contains?: Record<string, string>;
}

let defaultsCache: DefaultAnswersConfig | null = null;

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
  return value.replace(/\s+/g, ' ').trim().slice(0, maxLen);
}

function applySingleSelect(answer: string, options?: string[]): string {
  if (!options || options.length === 0) {
    return answer;
  }

  const normalizedAnswer = answer.toLowerCase();
  const direct = options.find((option) => option.toLowerCase() === normalizedAnswer);
  if (direct) {
    return direct;
  }

  const contains = options.find((option) => option.toLowerCase().includes(normalizedAnswer));
  if (contains) {
    return contains;
  }

  if (normalizedAnswer === 'yes') {
    return options.find((option) => /yes|true/i.test(option)) ?? options[0];
  }
  if (normalizedAnswer === 'no') {
    return options.find((option) => /no|false/i.test(option)) ?? options[0];
  }

  return options[0];
}

function applyMultiSelect(answer: string, options?: string[]): string {
  if (!options || options.length === 0) {
    return answer;
  }

  const chunks = answer
    .split(/[;,]/g)
    .map((item) => item.trim())
    .filter(Boolean);

  const resolved: string[] = [];
  for (const chunk of chunks) {
    const picked = applySingleSelect(chunk, options);
    if (!resolved.includes(picked)) {
      resolved.push(picked);
    }
  }

  if (resolved.length === 0) {
    resolved.push(options[0]);
  }

  return resolved.slice(0, 3).join(', ');
}

function getFallbackAnswer(question: FormQuestionInput, profile: Profile): string {
  const years = deriveYearsExperience(profile);

  if (question.type === 'boolean') {
    if (/sponsorship/i.test(question.label)) {
      return inferAuthorization(profile).sponsorship;
    }
    if (/authorized|eligible|citizen|visa/i.test(question.label)) {
      return inferAuthorization(profile).authorized;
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

function shouldCache(questionKey: string, answer: string, job: JobRecord): boolean {
  const lower = questionKey.toLowerCase();
  if (lower.includes(job.company.toLowerCase()) || lower.includes(job.title.toLowerCase())) {
    return false;
  }
  if (answer.length > 220) {
    return false;
  }
  return true;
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
      return 'Return concise text under 140 characters.';
    case 'free_text_long':
      return 'Return concise text under 500 characters.';
    default:
      return 'Return concise factual text.';
  }
}

async function tryRagLlmAnswer(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile
): Promise<{ answer: string; raw: string }> {
  const snippets = await retrieveForQuestion(job, question.label, profile);
  const context = snippets.map((item, idx) => `${idx + 1}. ${item.snippet}`).join('\n') || 'No snippets.';
  const dossier = buildCandidateDossier(profile);
  const anonymizer = createAnonymizer(profile);

  const optionsText =
    question.options && question.options.length > 0
      ? `Valid options: ${question.options.join(' | ')}`
      : 'No fixed options.';

  const prompt = `Question: ${question.label}\nType: ${question.type}\n${optionsText}\n${instructionForType(
    question
  )}\nCandidate dossier:\n${JSON.stringify(dossier, null, 2)}\nJob: ${job.title} @ ${job.company}\nContext:\n${context}`;

  const raw = await complete(anonymizer.anonymizeText(prompt), {
    systemPrompt:
      'You answer job application questions using the provided context. Return only the answer text.'
  });

  return {
    raw,
    answer: anonymizer.restoreText(raw)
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
      return normalizeText(answer, 500);
    default:
      return normalizeText(answer, 220);
  }
}

export async function answerFormQuestion(
  question: FormQuestionInput,
  job: JobRecord,
  profile: Profile
): Promise<FormAnswerResult> {
  const questionKey = normalizeQuestionKey(question.label);

  const fromDefaults = await tryDefaultAnswer(questionKey, profile);
  if (fromDefaults) {
    const valid = validateAnswer(fromDefaults, question);
    if (shouldCache(questionKey, valid, job)) {
      await saveAnswer(questionKey, question.type, valid);
    }
    return {
      questionKey,
      answer: valid,
      source: 'default',
      type: question.type
    };
  }

  const cached = await getCachedAnswer(questionKey, question.type);
  if (cached) {
    return {
      questionKey,
      answer: validateAnswer(cached, question),
      source: 'cache',
      type: question.type
    };
  }

  try {
    const llmAnswer = await tryRagLlmAnswer(question, job, profile);
    const valid = validateAnswer(llmAnswer.answer, question);
    if (shouldCache(questionKey, valid, job)) {
      await saveAnswer(questionKey, question.type, valid);
    }
    return {
      questionKey,
      answer: valid,
      source: 'rag_llm',
      type: question.type,
      rawLlmOutput: llmAnswer.raw
    };
  } catch {
    const fallback = validateAnswer(getFallbackAnswer(question, profile), question);
    if (shouldCache(questionKey, fallback, job)) {
      await saveAnswer(questionKey, question.type, fallback);
    }
    return {
      questionKey,
      answer: fallback,
      source: 'fallback',
      type: question.type
    };
  }
}
