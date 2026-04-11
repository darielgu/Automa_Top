import type { Locator, Page } from 'playwright-core';
import type {
  ApplyRunConfig,
  FormQuestionType,
  JobContext,
  JobRecord,
  LinkedInSimulationResult,
  Profile
} from '../../../../shared/types';
import { setRunning, launchBrowser, withPage } from '../automationService';
import { applyToLinkedInPortalJob } from './linkedinAdapter';
import { answerFormQuestion } from '../../answers/formAnswerEngine';
import { logQuestionAnswer } from '../../pipelineService';

export interface ResumeDescriptor {
  id: string;
  label: string;
  source?: 'base' | 'tailored';
}

export interface AnswerPersistenceContext {
  runId?: string;
  applicationId?: string;
}

export interface WorkdayLoginOptions {
  allowed: boolean;
  allowCredentialEntry?: boolean;
  allowAccountCreation?: boolean;
  email?: string;
  password?: string;
}

export type AnswerEntry = LinkedInSimulationResult['questionAnswers'][number];
export type PortalStepState = NonNullable<LinkedInSimulationResult['portalStepState']>;
type WorkdayAuthStage = 'auth_login' | 'auth_signup' | 'authenticated' | 'unknown';

export interface SubmitAttempt {
  selector: string;
  label: string;
  clicked: boolean;
}

interface LeverQuestionOption {
  value: string;
  label: string;
}

interface LeverQuestionField {
  key: string;
  name: string;
  label: string;
  htmlType: string;
  required: boolean;
  options: LeverQuestionOption[];
}

interface AshbyResolvedPosting {
  applyUrl: string;
  title: string;
  source: 'link' | 'app_data';
}

const APPLY_ENTRY_SELECTORS = [
  'button:has-text("Apply now")',
  'button:has-text("Apply Now")',
  'button:has-text("Apply")',
  'button:has-text("Start application")',
  'button:has-text("Start Application")',
  'button:has-text("Apply manually")',
  'button:has-text("Apply Manually")',
  'button:has-text("Apply for job")',
  'button:has-text("Apply for Job")',
  'a:has-text("Apply")',
  'a:has-text("Apply now")',
  'input[type="submit"][value*="Apply"]'
];

const SUBMIT_SELECTORS = [
  'button:has-text("Submit application")',
  'button:has-text("Submit Application")',
  'button:has-text("Send application")',
  'button:has-text("Send Application")',
  'button:has-text("Submit")',
  'button[aria-label*="Submit" i]',
  '[role="button"][aria-label*="Submit" i]',
  'input[type="submit"][value*="Submit" i]',
  'form button[type="submit"]',
  'form input[type="submit"]'
];

const CONTINUE_SELECTORS = [
  'button:has-text("Next")',
  'button:has-text("Continue")',
  'button:has-text("Save and Continue")',
  'button:has-text("Review")',
  'button[aria-label*="Continue" i]',
  'button[aria-label*="Next" i]',
  'button[aria-label*="Review" i]'
];

const CONSENT_SELECTORS = [
  'button:has-text("Accept all cookies")',
  'button:has-text("Accept All Cookies")',
  'button:has-text("Allow all cookies")',
  'button:has-text("Allow All Cookies")',
  'button:has-text("Accept all")',
  'button:has-text("Accept All")',
  'button:has-text("Allow all")',
  'button:has-text("Allow All")',
  'button:has-text("I agree")',
  'button:has-text("I Agree")',
  'button:has-text("Accept")',
  'button:has-text("Deny")',
  'button:has-text("Reject all")',
  'button:has-text("Reject All")',
  '[role="button"][aria-label*="cookie" i]',
  '[role="button"][aria-label*="consent" i]',
  'button[aria-label*="cookie" i]',
  'button[aria-label*="consent" i]'
];

const LEVER_CAPTCHA_SELECTORS = [
  'iframe[src*="captcha"]',
  'iframe[src*="hcaptcha"]',
  '.g-recaptcha',
  '.h-captcha',
  '.cf-turnstile',
  '[data-sitekey]',
  'input[name="h-captcha-response"]'
];

const ASHBY_CAPTCHA_SELECTORS = [
  'iframe[src*="recaptcha"]',
  'iframe[src*="captcha"]',
  '.g-recaptcha',
  '.h-captcha',
  '.cf-turnstile',
  'textarea[name="g-recaptcha-response"]',
  'input[name="g-recaptcha-response"]'
];

const ASHBY_SUBMIT_SELECTORS = [
  '.ashby-application-form-submit-button',
  'button:has-text("Submit Application")',
  'button:has-text("Submit application")',
  'button:has-text("Submit")',
  'input[type="submit"][value*="Submit" i]'
];

type AtsFieldClassifier =
  | 'preferred_name'
  | 'name_pronunciation'
  | 'company_name'
  | 'linkedin_url'
  | 'github_url'
  | 'portfolio_url'
  | 'relocation'
  | 'location_city'
  | 'graduation_year'
  | 'gpa'
  | 'demographic'
  | 'language_multi'
  | 'authorization'
  | 'sponsorship'
  | 'generic';

interface OptionResolution {
  picks: string[];
  method: string;
  confidence: number;
}

function chooseDemographicFallback(options: string[]): string {
  const preferred = options.find((option) =>
    /prefer not|decline|do not wish|not disclose|not specified|unknown|self-identify|self identify/i.test(
      option
    )
  );
  if (preferred) {
    return preferred;
  }
  const nonPlaceholder = options.find((option) => !/select|choose|please select/i.test(option));
  return nonPlaceholder || options[0] || '';
}

function isLikelyDirectApplyUrl(url: string, platform: JobContext['platform']): boolean {
  const normalized = url.toLowerCase();
  if (platform === 'ashby') {
    return /\/application(?:$|[/?#])/.test(normalized);
  }
  if (platform === 'lever') {
    return /\/apply(?:$|[/?#])/.test(normalized);
  }
  if (platform === 'greenhouse') {
    return /\/jobs\/\d+/.test(normalized);
  }
  if (platform === 'workday') {
    return /\/job\//.test(normalized);
  }
  return /\/(apply|application)(?:$|[/?#])/.test(normalized);
}

function isContinueLikeLabel(label: string): boolean {
  return /next|continue|review|save and continue/i.test(label);
}

function isSubmitLikeLabel(label: string): boolean {
  return /submit|send application|send your application/i.test(label);
}

function inferQuestionType(
  label: string,
  inputType: string | null,
  options?: string[],
  multiSelect = false,
  classifier: AtsFieldClassifier = 'generic'
): FormQuestionType {
  const normalized = label.toLowerCase();

  if (classifier === 'language_multi') {
    return 'multi_select';
  }
  if (classifier === 'authorization' || classifier === 'sponsorship') {
    return 'boolean';
  }
  if (classifier === 'relocation') {
    return 'boolean';
  }
  if (classifier === 'graduation_year') {
    return 'numeric_value';
  }
  if (classifier === 'gpa') {
    return 'numeric_value';
  }
  if (classifier === 'demographic') {
    return 'single_select';
  }

  if (multiSelect) {
    return 'multi_select';
  }

  if (options && options.length > 0) {
    if (options.every((option) => /yes|no|true|false/i.test(option))) {
      return 'boolean';
    }
    return 'single_select';
  }

  if (inputType && /number/.test(inputType)) {
    return /range|between|from.*to/.test(normalized) ? 'numeric_range' : 'numeric_value';
  }
  if (/salary|compensation|hourly|annual pay|expected pay/.test(normalized)) {
    return 'currency';
  }
  if (/range|between|from.*to|minimum.*maximum/.test(normalized)) {
    return 'numeric_range';
  }
  if (/years?|experience|notice period/.test(normalized)) {
    return 'numeric_value';
  }
  if (/gpa/.test(normalized)) {
    return 'numeric_value';
  }
  if (/authorized|sponsorship|eligible|citizen|visa/.test(normalized)) {
    return 'boolean';
  }
  if (/relocat|relocation|willing to move|open to move|move for|move to/.test(normalized)) {
    return 'boolean';
  }
  if (/cover letter|why .* fit|motivation|additional information/.test(normalized)) {
    return 'free_text_long';
  }
  return 'free_text_short';
}

function isDateLikePrompt(text: string): boolean {
  const normalized = normalizeFieldText(text);
  if (!normalized) {
    return false;
  }
  return /\bdate\b|pick date|calendar|graduat|start date|end date|availability date|available from/.test(normalized);
}

function formatUsDate(year: string, month: number, day: number): string {
  const mm = String(month).padStart(2, '0');
  const dd = String(day).padStart(2, '0');
  return `${mm}/${dd}/${year}`;
}

function resolveDeterministicDateAnswer(input: {
  label: string;
  fallbackLabel: string;
  placeholder: string;
  inputType: string | null;
  profile: Profile;
}): string {
  const signal = `${input.label} ${input.fallbackLabel} ${input.placeholder}`;
  if (!isDateLikePrompt(signal)) {
    return '';
  }
  const normalized = normalizeFieldText(signal);
  if (/\bbirth\b|\bdob\b|date of birth/.test(normalized)) {
    return '';
  }

  const education = latestEducation(input.profile);
  const yearMatch = (education.graduationYear || '').match(/\b(19|20)\d{2}\b/);
  const graduationYear = yearMatch?.[0] || `${new Date().getFullYear()}`;
  const upcoming = new Date();
  upcoming.setDate(upcoming.getDate() + 14);
  const upcomingYear = `${upcoming.getFullYear()}`;
  const upcomingMonth = upcoming.getMonth() + 1;
  const upcomingDay = upcoming.getDate();

  if (input.inputType === 'date') {
    if (/graduat|school|education/.test(normalized)) {
      return `${graduationYear}-05-15`;
    }
    return `${upcomingYear}-${String(upcomingMonth).padStart(2, '0')}-${String(upcomingDay).padStart(2, '0')}`;
  }
  if (input.inputType === 'month') {
    if (/graduat|school|education/.test(normalized)) {
      return `${graduationYear}-05`;
    }
    return `${upcomingYear}-${String(upcomingMonth).padStart(2, '0')}`;
  }
  if (/year/.test(normalized) && !/\bdate\b/.test(normalized)) {
    return graduationYear;
  }
  if (/month/.test(normalized) && !/\bdate\b/.test(normalized)) {
    return 'May';
  }
  if (/start|availability|available from/.test(normalized)) {
    return formatUsDate(upcomingYear, upcomingMonth, upcomingDay);
  }
  return formatUsDate(graduationYear, 5, 15);
}

function cleanQuestionLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function normalizeFieldText(value: string): string {
  return cleanQuestionLabel(value).toLowerCase();
}

function isLowSignalQuestionLabel(label: string): boolean {
  const normalized = normalizeFieldText(label);
  if (!normalized || normalized.length < 2) {
    return true;
  }

  if (/^(yes|no|true|false|n\/a|na|none|other|unknown)$/i.test(normalized)) {
    return true;
  }

  if (/^(yes|no)[,\s]/i.test(normalized)) {
    return true;
  }

  if (
    /^(male|female|asian|white|black|hispanic|latino|veteran|disabled|cisgender|transgender|lgbtq\+?)$/i.test(
      normalized
    )
  ) {
    return true;
  }

  const keywordSignal =
    /authorization|sponsorship|worked|experience|relocat|degree|university|school|location|name|email|phone|linkedin|github|portfolio|gender|race|ethnicity|veteran|disability|language|salary|compensation|company|internship|intern|availability|graduation/.test(
      normalized
    );

  if (!keywordSignal && normalized.split(/\s+/).length <= 2) {
    return true;
  }

  return false;
}

function canonicalFieldKey(value: string): string {
  return normalizeFieldText(value).replace(/[^a-z0-9]/g, '');
}

function classifyField(label: string, inputType: string | null, options?: string[]): AtsFieldClassifier {
  const normalized = normalizeFieldText(label);
  if (/preferred name|what would you like us to call you|what should we call you|call you/.test(normalized)) {
    return 'preferred_name';
  }
  if (/pronunciation|how do you pronounce your name|pronounce your name/.test(normalized)) {
    return 'name_pronunciation';
  }
  if (/current company|employer|company name/.test(normalized)) {
    return 'company_name';
  }
  if (/linkedin|linked in/.test(normalized)) {
    return 'linkedin_url';
  }
  if (/github|git hub/.test(normalized)) {
    return 'github_url';
  }
  if (/relocat|relocation|willing to move|open to move|move for|move to/.test(normalized)) {
    return 'relocation';
  }
  if (/location|city|town/.test(normalized)) {
    return 'location_city';
  }
  if (/portfolio|website|personal site/.test(normalized) || (inputType === 'url' && /link|url/.test(normalized))) {
    return 'portfolio_url';
  }
  if (/graduation year|year of graduation|intended graduation|when do you graduate|graduate\??$/.test(normalized)) {
    return 'graduation_year';
  }
  if (/gpa|grade point average/.test(normalized)) {
    return 'gpa';
  }
  if (/gender|hispanic|latino|veteran|disability|race|ethnicity/.test(normalized)) {
    return 'demographic';
  }
  if (
    /language skill|languages|spoken language|language proficiency/.test(normalized) ||
    (Array.isArray(options) && options.length > 5 && options.some((opt) => /english|french|spanish/i.test(opt)))
  ) {
    return 'language_multi';
  }
  if (/legally authorized|authorized to work|eligible to work/.test(normalized)) {
    return 'authorization';
  }
  if (/require sponsorship|need sponsorship|visa sponsorship/.test(normalized)) {
    return 'sponsorship';
  }
  return 'generic';
}

function greenhouseValueForField(label: string, classifier: AtsFieldClassifier, profile: Profile): string {
  const normalized = normalizeFieldText(label);
  const education = latestEducation(profile);
  if (/^full name\b|full legal name|your full name/.test(normalized)) {
    return (profile.personal.fullName || derivePreferredName(profile) || '').trim();
  }
  if (classifier === 'preferred_name' || /preferred name|what would you like us to call you|call you/.test(normalized)) {
    return derivePreferredName(profile);
  }
  if (classifier === 'name_pronunciation' || /name pronunciation|how do you pronounce your name|pronounce your name/.test(normalized)) {
    return (profile.personal.namePronunciation || derivePreferredName(profile) || 'N/A').trim();
  }
  if (classifier === 'linkedin_url') {
    return toValidUrl(profile.personal.linkedinUrl || '') || '';
  }
  if (classifier === 'github_url') {
    return toValidUrl(profile.personal.githubUrl || '') || '';
  }
  if (classifier === 'portfolio_url') {
    return (
      toValidUrl(profile.personal.portfolioUrl || '') ||
      toValidUrl(profile.personal.githubUrl || '') ||
      toValidUrl(profile.personal.linkedinUrl || '')
    );
  }
  if (classifier === 'relocation' || /relocat|relocation|willing to move|open to move|move for|move to/.test(normalized)) {
    return profile.preferences.willingToRelocate ? 'Yes' : 'No';
  }
  if (classifier === 'graduation_year' || /when do you graduate|graduation|end date year/.test(normalized)) {
    return education.graduationYear;
  }
  if (classifier === 'gpa' || /\bgpa\b|grade point average/.test(normalized)) {
    return education.gpa;
  }
  if (/final internship before graduating/.test(normalized)) {
    const graduationYear = Number(education.graduationYear);
    if (!Number.isFinite(graduationYear)) {
      return 'No';
    }
    return graduationYear <= new Date().getFullYear() ? 'Yes' : 'No';
  }
  if (/accredited french university|french university/.test(normalized)) {
    const school = normalizeFieldText(education.school || '');
    if (!school) {
      return 'No';
    }
    return /(france|french|paris|sorbonne|ecole|école|polytechnique|lyon|marseille|grenoble|toulouse|strasbourg)/.test(
      school
    )
      ? 'Yes'
      : 'No';
  }
  if (classifier === 'demographic' || /gender|race|ethnicity|hispanic|latino|veteran|disability/.test(normalized)) {
    if (/gender/.test(normalized)) {
      return /female/i.test(profile.demographics.gender || '') ? 'Female' : 'Male';
    }
    if (/hispanic|latino/.test(normalized)) {
      return profile.demographics.hispanicLatino || 'No';
    }
    if (/veteran/.test(normalized)) {
      return profile.demographics.veteranStatus || 'I am not a protected veteran';
    }
    if (/disability/.test(normalized)) {
      return 'No, I do not have a disability and have not had one in the past';
    }
    if (/race|ethnicity/.test(normalized)) {
      return 'Decline To Self Identify';
    }
    return 'Prefer not to say';
  }
  if (/school|university|college/.test(normalized) || /\bschool--\d+\b/.test(normalized)) {
    return education.school;
  }
  if (/degree/.test(normalized) || /\bdegree--\d+\b/.test(normalized)) {
    return /bachelor/i.test(education.degree) ? "Bachelor's Degree" : education.degree;
  }
  if (/discipline|major|field of study/.test(normalized) || /\bdiscipline--\d+\b/.test(normalized)) {
    return education.discipline;
  }
  if (/end date month|end month|month/.test(normalized) || /\bend-month--\d+\b/.test(normalized)) {
    return 'May';
  }
  if (/location|city/.test(normalized)) {
    return extractCity(profile.personal.location || '');
  }
  return '';
}

function toValidUrl(value: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    return '';
  }
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (/^[\w.-]+\.[a-z]{2,}(\/.*)?$/i.test(trimmed)) {
    return `https://${trimmed}`;
  }
  return '';
}

function sanitizeAnswerForClassifier(answer: string, classifier: AtsFieldClassifier): string {
  const trimmed = answer.trim();
  if (!trimmed) {
    return trimmed;
  }
  if (classifier === 'portfolio_url') {
    return toValidUrl(trimmed) || trimmed;
  }
  if (classifier === 'linkedin_url' || classifier === 'github_url') {
    return toValidUrl(trimmed) || trimmed;
  }
  if (classifier === 'relocation') {
    return /\b(no|false|0)\b/i.test(trimmed) ? 'No' : 'Yes';
  }
  if (classifier === 'graduation_year') {
    const year = trimmed.match(/\b(19|20)\d{2}\b/)?.[0];
    return year || trimmed;
  }
  if (classifier === 'gpa') {
    const match = trimmed.match(/\d(?:\.\d{1,2})?/);
    return match?.[0] || '3.5';
  }
  if (classifier === 'location_city') {
    const city = trimmed.split(',')[0]?.trim();
    return city || trimmed;
  }
  if (classifier === 'preferred_name') {
    return trimmed.split(/\s+/)[0]?.slice(0, 40) || trimmed.slice(0, 40);
  }
  if (classifier === 'name_pronunciation') {
    return trimmed.slice(0, 80);
  }
  if (classifier === 'company_name') {
    return trimmed.slice(0, 80);
  }
  return trimmed;
}

function greenhouseShortAnswerFallback(
  label: string,
  questionType: FormQuestionType,
  profile: Profile
): string {
  if (questionType !== 'free_text_short' && questionType !== 'free_text_long') {
    return '';
  }
  const normalized = normalizeFieldText(label);
  const title = profile.professional.currentTitle?.trim() || 'Software Engineer';
  const company = profile.professional.currentCompany?.trim();
  const summary = cleanQuestionLabel(profile.professional.summary || '');
  const skills = (profile.professional.skills || [])
    .map((skill) => cleanQuestionLabel(skill))
    .filter(Boolean)
    .slice(0, 4);

  let answer = '';
  if (/why|motivation|interested|interest|why .* role|why .* company|what excites/.test(normalized)) {
    const lead = company
      ? `I am a ${title} at ${company} and this role aligns with my experience.`
      : `I am a ${title} and this role aligns with my experience.`;
    const tail = summary || (skills.length > 0 ? `My strengths include ${skills.join(', ')}.` : '');
    answer = `${lead}${tail ? ` ${tail}` : ''}`.trim();
  } else if (/additional|anything else|short answer|tell us|about you|background/.test(normalized)) {
    const lead = company
      ? `I am a ${title} at ${company}.`
      : `I am a ${title}.`;
    const tail = summary || (skills.length > 0 ? `Core skills: ${skills.join(', ')}.` : '');
    answer = `${lead}${tail ? ` ${tail}` : ''}`.trim();
  }

  if (!answer) {
    answer = summary || `I am a ${title} focused on delivering high-quality software outcomes.`;
  }

  const maxLen = questionType === 'free_text_long' ? 900 : 280;
  return answer.slice(0, maxLen).trim();
}

function scoreOptionMatch(answer: string, option: string): { score: number; method: string } {
  const normalizedAnswer = normalizeFieldText(answer);
  const normalizedOption = normalizeFieldText(option);
  if (!normalizedAnswer || !normalizedOption) {
    return { score: 0, method: 'no_match' };
  }
  if (normalizedAnswer === normalizedOption) {
    return { score: 1, method: 'exact' };
  }
  if (normalizedOption.includes(normalizedAnswer) || normalizedAnswer.includes(normalizedOption)) {
    return { score: 0.9, method: 'contains' };
  }
  if (normalizedAnswer === 'yes' && /yes|true|authorized|eligible/.test(normalizedOption)) {
    return { score: 0.88, method: 'yes_no_bias' };
  }
  if (normalizedAnswer === 'no' && /no|false|not|none/.test(normalizedOption)) {
    return { score: 0.88, method: 'yes_no_bias' };
  }

  const answerTokens = new Set(normalizedAnswer.split(/\s+/).filter((token) => token.length > 1));
  const optionTokens = normalizedOption.split(/\s+/).filter((token) => token.length > 1);
  if (answerTokens.size === 0 || optionTokens.length === 0) {
    return { score: 0, method: 'no_match' };
  }
  const overlap = optionTokens.filter((token) => answerTokens.has(token)).length;
  const ratio = overlap / Math.max(answerTokens.size, optionTokens.length);
  if (ratio > 0) {
    return { score: Math.min(0.82, 0.45 + ratio * 0.4), method: 'token_overlap' };
  }
  return { score: 0, method: 'no_match' };
}

function resolveOptionsFromAnswer(answer: string, options: string[], multiSelect: boolean): OptionResolution {
  const chunks = answer
    .split(/[;,]/g)
    .map((item) => item.trim())
    .filter(Boolean);
  const queryParts = chunks.length > 0 ? chunks : [answer];

  const picks: string[] = [];
  const methods = new Set<string>();
  let bestConfidence = 0;

  for (const query of queryParts) {
    let best = { option: '', score: 0, method: 'no_match' };
    for (const option of options) {
      const scored = scoreOptionMatch(query, option);
      if (scored.score > best.score) {
        best = {
          option,
          score: scored.score,
          method: scored.method
        };
      }
    }
    if (best.score >= 0.45 && best.option && !picks.includes(best.option)) {
      picks.push(best.option);
      methods.add(best.method);
      bestConfidence = Math.max(bestConfidence, best.score);
      if (!multiSelect) {
        break;
      }
    }
  }

  if (picks.length === 0 && options.length > 0) {
    return {
      picks: [],
      method: 'unresolved',
      confidence: 0
    };
  }

  return {
    picks: multiSelect ? picks.slice(0, 3) : picks.slice(0, 1),
    method: [...methods].join('|') || 'unresolved',
    confidence: bestConfidence || 0
  };
}

function canUseTextboxOptionResolver(label: string, classifier: AtsFieldClassifier): boolean {
  const normalized = normalizeFieldText(label);
  if (classifier === 'demographic') {
    return true;
  }
  return /school|degree|discipline|major|location|city|country|month|year|graduate|gpa|status|date|pick date|calendar/i.test(
    normalized
  );
}

async function maybeSelectTextboxOption(
  page: Page,
  field: Locator,
  label: string,
  desiredAnswer: string,
  classifier: AtsFieldClassifier
): Promise<OptionResolution | null> {
  if (!canUseTextboxOptionResolver(label, classifier)) {
    return null;
  }

  const fieldId = ((await field.getAttribute('id')) || '').trim();
  const fieldClass = ((await field.getAttribute('class')) || '').trim();
  const listboxId = ((await field.getAttribute('aria-controls')) || (await field.getAttribute('aria-owns')) || '')
    .trim();
  const looksLikeReactSelect =
    /select__input|react-select|--\d+$/i.test(`${fieldId} ${fieldClass}`) ||
    Boolean(await field.locator('xpath=ancestor::*[contains(@class,"select__container")][1]').count());
  const escapedListboxId = listboxId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const candidateSelectors = [
    escapedListboxId ? `[id="${escapedListboxId}"] [role="option"]` : '',
    escapedListboxId ? `[id="${escapedListboxId}"] li` : '',
    '[class*="select__menu"] [class*="select__option"]',
    '[class*="select__option"]',
    '[role="listbox"] [role="option"]',
    'li[role="option"]'
  ].filter(Boolean);

  if (looksLikeReactSelect) {
    const control = field.locator('xpath=ancestor::*[contains(@class,"select__control")][1]').first();
    if ((await control.count()) > 0 && (await control.isVisible())) {
      await control.click().catch(() => undefined);
    } else {
      await field.click().catch(() => undefined);
    }
  } else {
    await field.click().catch(() => undefined);
  }
  await field.fill('').catch(() => undefined);
  if (desiredAnswer.trim()) {
    await field.fill(desiredAnswer).catch(() => undefined);
  }
  await page.waitForTimeout(250);

  const options: Array<{ selector: string; index: number; text: string }> = [];
  const seen = new Set<string>();

  for (const selector of candidateSelectors) {
    const nodes = page.locator(selector);
    const count = Math.min(await nodes.count(), 30);
    for (let idx = 0; idx < count; idx += 1) {
      const option = nodes.nth(idx);
      if (!(await option.isVisible())) {
        continue;
      }
      const text = cleanQuestionLabel((await option.textContent()) || '');
      if (!text || seen.has(text)) {
        continue;
      }
      seen.add(text);
      options.push({ selector, index: idx, text });
    }
    if (options.length > 0) {
      break;
    }
  }

  if (options.length === 0) {
    return null;
  }

  let best = { option: options[0], score: 0, method: 'unresolved' };
  for (const option of options) {
    const score = scoreOptionMatch(desiredAnswer, option.text);
    if (score.score > best.score) {
      best = {
        option,
        score: score.score,
        method: score.method
      };
    }
  }

  let chosen = best.option;
  let method = best.method;
  let confidence = best.score;

  if (classifier === 'demographic' && confidence < 0.45) {
    const fallbackText = chooseDemographicFallback(options.map((option) => option.text));
    const fallback = options.find((option) => normalizeFieldText(option.text) === normalizeFieldText(fallbackText));
    if (fallback) {
      chosen = fallback;
      method = 'demographic_fallback';
      confidence = 0.86;
    }
  } else if (confidence < 0.45) {
    return {
      picks: [],
      method: 'unresolved',
      confidence: 0
    };
  }

  await page.locator(chosen.selector).nth(chosen.index).click().catch(() => undefined);
  await page.waitForTimeout(150);

  // Greenhouse often mirrors React-select choice into hidden required inputs.
  await field
    .evaluate((el, selected) => {
      const dispatchValue = (node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void => {
        const proto =
          node instanceof HTMLTextAreaElement
            ? HTMLTextAreaElement.prototype
            : node instanceof HTMLSelectElement
              ? HTMLSelectElement.prototype
              : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(node, value);
        } else {
          node.value = value;
        }
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        node.dispatchEvent(new Event('blur', { bubbles: true }));
      };

      dispatchValue(el as HTMLInputElement, selected);
      const container =
        el.closest('.select-shell, .select, [class*="select__container"], .field, [class*="field"]') || el.parentElement;
      if (!container) {
        return;
      }

      const hiddenFields = Array.from(
        container.querySelectorAll(
          'input[required][aria-hidden="true"], input[required][type="hidden"], input[type="hidden"][name]'
        )
      ) as HTMLInputElement[];
      hiddenFields.forEach((hidden) => dispatchValue(hidden, selected));
    }, chosen.text)
    .catch(() => undefined);

  return {
    picks: [chosen.text],
    method: `textbox_option_${method}`,
    confidence
  };
}

async function isGreenhouseReactSelectInput(field: Locator): Promise<boolean> {
  const id = ((await field.getAttribute('id')) || '').trim();
  const className = ((await field.getAttribute('class')) || '').trim();
  if (/--\d+$/i.test(id) || /react-select|select__input/i.test(className)) {
    return true;
  }
  return (await field.locator('xpath=ancestor::*[contains(@class,"select__container")][1]').count()) > 0;
}

async function selectGreenhouseReactOption(
  page: Page,
  field: Locator,
  desiredAnswer: string,
  classifier: AtsFieldClassifier
): Promise<OptionResolution | null> {
  const id = ((await field.getAttribute('id')) || '').trim();
  if (!id) {
    return null;
  }

  const escapedId = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const input = page.locator(`[id="${escapedId}"]`).first();
  if ((await input.count()) === 0 || !(await input.isVisible())) {
    return null;
  }

  const syncHiddenSelection = async (selected: string): Promise<void> => {
    await page
      .evaluate(
        (payload: { inputId: string; selected: string }) => {
          const root = document.getElementById(payload.inputId) as HTMLElement | null;
          if (!root) {
            return;
          }
          const dispatchValue = (
            node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
            value: string
          ): void => {
            const proto =
              node instanceof HTMLTextAreaElement
                ? HTMLTextAreaElement.prototype
                : node instanceof HTMLSelectElement
                  ? HTMLSelectElement.prototype
                  : HTMLInputElement.prototype;
            const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
            if (setter) {
              setter.call(node, value);
            } else {
              node.value = value;
            }
            node.dispatchEvent(new Event('input', { bubbles: true }));
            node.dispatchEvent(new Event('change', { bubbles: true }));
            node.dispatchEvent(new Event('blur', { bubbles: true }));
          };

          const container =
            root.closest('.select-shell, .select, [class*="select__container"], .field, [class*="field"]') || root;
          if (root instanceof HTMLInputElement || root instanceof HTMLTextAreaElement || root instanceof HTMLSelectElement) {
            dispatchValue(root, payload.selected);
          }
          const textInput = container.querySelector('input.select__input') as HTMLInputElement | null;
          if (textInput) {
            dispatchValue(textInput, payload.selected);
          }
          const hidden = Array.from(
            container.querySelectorAll(
              'input[required][aria-hidden="true"], input[required][type="hidden"], input[type="hidden"][name]'
            )
          ) as HTMLInputElement[];
          hidden.forEach((node) => dispatchValue(node, payload.selected));
        },
        {
          inputId: id,
          selected
        }
      )
      .catch(() => undefined);
  };
  const pressEnterOnActive = async (): Promise<void> => {
    await page
      .evaluate(() => {
        const active = document.activeElement as HTMLElement | null;
        if (!active) {
          return;
        }
        const payload = { key: 'Enter', code: 'Enter', bubbles: true };
        active.dispatchEvent(new KeyboardEvent('keydown', payload));
        active.dispatchEvent(new KeyboardEvent('keypress', payload));
        active.dispatchEvent(new KeyboardEvent('keyup', payload));
      })
      .catch(() => undefined);
  };

  await input.click().catch(() => undefined);
  await input.fill('').catch(() => undefined);
  if (desiredAnswer.trim()) {
    await input.click().catch(() => undefined);
    const keyboard = (page as unknown as { keyboard?: { type: (text: string, options?: { delay?: number }) => Promise<void> } }).keyboard;
    if (keyboard?.type) {
      await keyboard.type(desiredAnswer, { delay: 15 }).catch(() => undefined);
    } else {
      let progressive = '';
      for (const char of desiredAnswer) {
        progressive += char;
        await input.fill(progressive).catch(() => undefined);
        await page.waitForTimeout(15);
      }
    }
  }
  await page.waitForTimeout(1200);

  const picked = await page
    .evaluate(
      (payload: { inputId: string; desiredText: string }) => {
        const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();
        const prefix = `react-select-${payload.inputId}-option-`;
        const options = Array.from(document.querySelectorAll<HTMLElement>('[id]')).filter((element) =>
          element.id.startsWith(prefix)
        );
        if (options.length === 0) {
          return { selected: '', method: 'no_options' };
        }
        const desired = normalize(payload.desiredText);
        const exact = options.find((element) => normalize(element.textContent || '') === desired);
        const partial = options.find((element) => normalize(element.textContent || '').includes(desired));
        const choice = exact || partial;
        if (!choice) {
          return { selected: '', method: 'unresolved' };
        }
        const selected = (choice.textContent || '').replace(/\s+/g, ' ').trim();
        choice.click();
        return {
          selected,
          method: exact ? 'exact' : 'contains'
        };
      },
      {
        inputId: id,
        desiredText: desiredAnswer
      }
    )
    .catch(() => ({ selected: '', method: 'error' as const }));

  let selectedValue = picked.selected || '';
  let method = picked.method || 'unresolved';
  if (!selectedValue && desiredAnswer.trim()) {
    const keyboard = (page as unknown as { keyboard?: { press: (key: string) => Promise<void> } }).keyboard;
    if (keyboard?.press) {
      await keyboard.press('Enter').catch(() => undefined);
    } else {
      await pressEnterOnActive();
    }
    method = `${method}|enter`;
  }
  await page.waitForTimeout(220);
  await syncHiddenSelection(selectedValue || desiredAnswer);

  const selectedText = await page
    .evaluate((inputId: string) => {
      const root = document.getElementById(inputId) as HTMLElement | null;
      if (!root) {
        return '';
      }
      const container =
        root.closest('.select-shell, .select, [class*="select__container"], .field, [class*="field"]') || root;
      const singleValue = container?.querySelector('[class*="select__single-value"]') as HTMLElement | null;
      const visible = (singleValue?.textContent || '').replace(/\s+/g, ' ').trim();
      if (visible) {
        return visible;
      }
      const inputValue =
        ((container?.querySelector('input.select__input') as HTMLInputElement | null)?.value || '').trim() ||
        ((root as HTMLInputElement).value || '').trim();
      return inputValue.replace(/\s+/g, ' ').trim();
    }, id)
    .catch(() => '');
  selectedValue = selectedText || selectedValue || desiredAnswer;
  const scored = scoreOptionMatch(desiredAnswer, selectedValue);
  let confidence = Math.max(scored.score || 0, 0.55);
  if (classifier === 'demographic') {
    confidence = Math.max(confidence, 0.86);
  }

  return {
    picks: [selectedValue],
    method: `greenhouse_react_${method}`,
    confidence
  };
}

async function getGreenhouseFieldMetadata(
  page: Page,
  fieldName: string
): Promise<{ label?: string; options: string[] }> {
  return page.evaluate((targetFieldName: string) => {
    type GreenhouseQuestionField = {
      name?: string;
      values?: Array<{ label?: string; value?: string | number }>;
    };
    type GreenhouseQuestion = {
      label?: string;
      fields?: GreenhouseQuestionField[];
    };
    type LoaderData = {
      jobPost?: {
        questions?: GreenhouseQuestion[];
        eeoc_sections?: Array<{ questions?: GreenhouseQuestion[] }>;
      };
    };

    const remix = (window as unknown as { __remixContext?: { state?: { loaderData?: Record<string, LoaderData> } } })
      .__remixContext;
    const loaderData = remix?.state?.loaderData || {};
    const questionGroups: GreenhouseQuestion[] = [];

    for (const value of Object.values(loaderData)) {
      const jobPost = value?.jobPost;
      if (!jobPost) {
        continue;
      }
      if (Array.isArray(jobPost.questions)) {
        questionGroups.push(...jobPost.questions);
      }
      if (Array.isArray(jobPost.eeoc_sections)) {
        for (const section of jobPost.eeoc_sections) {
          if (Array.isArray(section.questions)) {
            questionGroups.push(...section.questions);
          }
        }
      }
    }

    const canonical = (value: string): string =>
      (value || '')
        .replace(/\s+/g, ' ')
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]/g, '');
    const normalizeFieldName = (value: string): string =>
      (value || '')
        .trim()
        .replace(/--\d+$/i, '')
        .replace(/-\d+$/i, '')
        .replace(/__\d+$/i, '');
    const targetCanonical = canonical(targetFieldName);
    const targetNormalized = normalizeFieldName(targetFieldName);

    for (const question of questionGroups) {
      const fields = Array.isArray(question.fields) ? question.fields : [];
      const hit = fields.find((field) => {
        const name = (field.name || '').trim();
        if (!name) {
          return false;
        }
        if (name === targetFieldName) {
          return true;
        }
        if (normalizeFieldName(name) === targetNormalized) {
          return true;
        }
        return canonical(name) === targetCanonical;
      });
      if (!hit) {
        continue;
      }
      const options =
        Array.isArray(hit.values) && hit.values.length > 0
          ? hit.values
              .map((item) => (item.label || '').trim())
              .filter((item) => item && !/select|choose|please select/i.test(item))
          : [];
      return {
        label: (question.label || '').trim(),
        options
      };
    }

    return {
      label: '',
      options: []
    };
  }, fieldName);
}

async function findGreenhouseFieldNameByQuestionLabel(
  page: Page,
  labelPattern: RegExp
): Promise<string | null> {
  return page.evaluate(
    (payload: { pattern: string; flags: string }) => {
      type GreenhouseQuestionField = {
        name?: string;
      };
      type GreenhouseQuestion = {
        label?: string;
        fields?: GreenhouseQuestionField[];
      };
      type LoaderData = {
        jobPost?: {
          questions?: GreenhouseQuestion[];
          eeoc_sections?: Array<{ questions?: GreenhouseQuestion[] }>;
        };
      };

      const regex = new RegExp(payload.pattern, payload.flags);
      const remix = (window as unknown as { __remixContext?: { state?: { loaderData?: Record<string, LoaderData> } } })
        .__remixContext;
      const loaderData = remix?.state?.loaderData || {};
      const questions: GreenhouseQuestion[] = [];
      for (const value of Object.values(loaderData)) {
        const jobPost = value?.jobPost;
        if (!jobPost) {
          continue;
        }
        if (Array.isArray(jobPost.questions)) {
          questions.push(...jobPost.questions);
        }
        if (Array.isArray(jobPost.eeoc_sections)) {
          for (const section of jobPost.eeoc_sections) {
            if (Array.isArray(section.questions)) {
              questions.push(...section.questions);
            }
          }
        }
      }

      for (const question of questions) {
        const label = (question.label || '').trim();
        if (!label || !regex.test(label)) {
          continue;
        }
        const name = (question.fields || []).find((field) => (field.name || '').trim())?.name?.trim();
        if (name) {
          return name;
        }
      }

      return null;
    },
    {
      pattern: labelPattern.source,
      flags: labelPattern.flags
    }
  );
}

async function selectGreenhouseFieldById(
  page: Page,
  fieldId: string,
  desiredAnswer: string,
  classifier: AtsFieldClassifier
): Promise<boolean> {
  const escapedId = fieldId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  let target = page.locator(`[role="combobox"][id="${escapedId}"]`).first();
  if ((await target.count()) === 0 || !(await target.isVisible())) {
    target = page.locator(`input[id="${escapedId}"]`).first();
  }
  if ((await target.count()) === 0 || !(await target.isVisible()) || !(await target.isEnabled())) {
    return false;
  }
  const selected = await selectGreenhouseReactOption(page, target, desiredAnswer, classifier);
  return Boolean(selected?.picks[0]);
}

async function primeGreenhouseRequiredFields(
  page: Page,
  profile: Profile,
  notes: string[]
): Promise<void> {
  const education = latestEducation(profile);
  const locationCity = extractCity(profile.personal.location || '');
  const graduateFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /when do you graduate/i).catch(() => null)) ||
    'question_11718374007';
  const gpaFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /\bgpa\b|grade point average/i).catch(() => null)) ||
    'question_11718375007';
  const genderFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /^gender$/i).catch(() => null)) || 'gender';
  const hispanicFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /hispanic|latino/i).catch(() => null)) ||
    'hispanic_ethnicity';
  const raceFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /^race$/i).catch(() => null)) || 'race';
  const veteranFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /veteran status/i).catch(() => null)) ||
    'veteran_status';
  const disabilityFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /disability status/i).catch(() => null)) ||
    'disability_status';

  const selectPlan: Array<{ id: string; value: string; classifier: AtsFieldClassifier }> = [
    { id: 'candidate-location', value: locationCity || 'San Francisco', classifier: 'location_city' },
    { id: 'school--0', value: education.school, classifier: 'generic' },
    {
      id: 'degree--0',
      value: /bachelor/i.test(education.degree) ? "Bachelor's Degree" : education.degree,
      classifier: 'generic'
    },
    { id: 'discipline--0', value: education.discipline, classifier: 'generic' },
    { id: 'end-month--0', value: 'May', classifier: 'generic' },
    { id: graduateFieldId, value: education.graduationYear, classifier: 'graduation_year' },
    { id: gpaFieldId, value: education.gpa, classifier: 'gpa' },
    {
      id: genderFieldId,
      value: /female/i.test(profile.demographics.gender || '') ? 'Female' : 'Male',
      classifier: 'demographic'
    },
    { id: hispanicFieldId, value: profile.demographics.hispanicLatino || 'No', classifier: 'demographic' },
    { id: raceFieldId, value: 'Decline To Self Identify', classifier: 'demographic' },
    {
      id: veteranFieldId,
      value: profile.demographics.veteranStatus || 'I am not a protected veteran',
      classifier: 'demographic'
    },
    {
      id: disabilityFieldId,
      value:
        profile.demographics.disabilityStatus ||
        'No, I do not have a disability and have not had one in the past',
      classifier: 'demographic'
    }
  ];

  let selectedCount = 0;
  for (const item of selectPlan) {
    const id = (item.id || '').trim();
    const value = (item.value || '').trim();
    if (!id || !value) {
      continue;
    }
    const selected = await selectGreenhouseFieldById(page, id, value, item.classifier).catch(() => false);
    if (selected) {
      selectedCount += 1;
    }
  }

  await fillFirstVisibleInput(page, ['input[id*="end-year--0" i]', 'input[aria-label*="End date year" i]'], education.graduationYear);

  if (selectedCount > 0) {
    notes.push(`Primed ${selectedCount} Greenhouse required select field(s) before generic question answering.`);
  }
}

async function answerGreenhouseReactSelectInputs(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  existingAnswers: AnswerEntry[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];
  const combos = page.locator('[role="combobox"][id]');
  const count = Math.min(await combos.count(), 48);
  const seenFieldIds = new Set<string>();
  for (let index = 0; index < count; index += 1) {
    const combo = combos.nth(index);
    if (!(await combo.isVisible()) || !(await combo.isEnabled())) {
      continue;
    }
    const fieldId = ((await combo.getAttribute('id')) || '').trim();
    if (!fieldId || seenFieldIds.has(fieldId)) {
      continue;
    }
    seenFieldIds.add(fieldId);

    const metadata = await getGreenhouseFieldMetadata(page, fieldId).catch(() => ({ label: '', options: [] }));
    const fallbackLabel = cleanQuestionLabel(
      metadata.label ||
        (await combo.getAttribute('aria-label')) ||
        (await combo.getAttribute('name')) ||
        fieldId
    );
    const label = await extractFieldLabel(combo, fallbackLabel);
    const effectiveLabel = cleanQuestionLabel(label || fallbackLabel || fieldId);
    if (!effectiveLabel || shouldSkipContactField(effectiveLabel)) {
      continue;
    }

    const options = metadata.options ?? [];
    const classifier = classifyField(effectiveLabel, 'text', options);
    const deterministic = greenhouseValueForField(effectiveLabel || fieldId, classifier, profile);
    const questionType = inferQuestionType(effectiveLabel, 'text', options, false, classifier);
    const longAnswers = [...existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label: effectiveLabel,
        type: questionType,
        options: options.length > 0 ? options : undefined,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers
      },
      jobRecord,
      profile
    );

    let finalDecision = {
      ...decision,
      answer: sanitizeAnswerForClassifier(deterministic || decision.answer, classifier),
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier
    };
    if (deterministic) {
      finalDecision = {
        ...finalDecision,
        source: 'default',
        reason: 'Resolved from Greenhouse deterministic mapping.',
        confidence: Math.max(finalDecision.confidence ?? 0.7, 0.9),
        action: 'filled'
      };
    }
    if (deterministic && options.length > 0) {
      const seeded = resolveOptionsFromAnswer(deterministic, options, false);
      if (seeded.picks[0]) {
        finalDecision = {
          ...finalDecision,
          answer: seeded.picks[0],
          source: 'default',
          reason: 'Resolved from Greenhouse deterministic mapping.',
          confidence: Math.max(finalDecision.confidence ?? 0.7, 0.9),
          action: 'filled',
          selectionMethod: `greenhouse_seed_${seeded.method}`,
          matchConfidence: Math.max(finalDecision.matchConfidence ?? 0, seeded.confidence)
        };
      }
    }

    const selected = await selectGreenhouseReactOption(
      page,
      combo,
      finalDecision.answer,
      classifier
    );
    if (selected?.picks[0]) {
      finalDecision = {
        ...finalDecision,
        answer: selected.picks[0],
        selectionMethod: selected.method || finalDecision.selectionMethod,
        matchConfidence: Math.max(finalDecision.matchConfidence ?? 0, selected.confidence),
        action:
          classifier === 'demographic' &&
          (finalDecision.action === 'needs_review' || selected.confidence < 0.5)
            ? 'filled'
            : finalDecision.action,
        confidence:
          classifier === 'demographic'
            ? Math.max(finalDecision.confidence ?? 0.6, 0.86)
            : finalDecision.confidence
      };
    }

    await persistQuestionAnswer(
      persistence,
      jobRecord.id,
      effectiveLabel,
      finalDecision,
      options.length > 0 ? options : undefined
    );
    entries.push({
      question: effectiveLabel,
      answer: finalDecision.answer,
      type: finalDecision.type,
      source: finalDecision.source,
      confidence: finalDecision.confidence,
      reason: finalDecision.reason,
      action: finalDecision.action,
      fieldClassifier: finalDecision.fieldClassifier,
      selectionMethod: finalDecision.selectionMethod,
      matchConfidence: finalDecision.matchConfidence
    });
  }
  return entries;
}

async function extractFieldLabel(field: Locator, fallback: string): Promise<string> {
  const readText = async (locator: Locator): Promise<string> => {
    if ((await locator.count()) === 0) {
      return '';
    }
    const text = await locator.first().textContent().catch(() => '');
    return cleanQuestionLabel(text || '');
  };

  const candidates: string[] = [];
  const push = (value: string | null | undefined): void => {
    const normalized = cleanQuestionLabel(value || '');
    if (!normalized) {
      return;
    }
    if (!candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  push(await field.getAttribute('aria-label'));
  push(await field.getAttribute('placeholder'));
  const ariaLabelledByText = await field
    .evaluate((node) => {
      const ids = (node.getAttribute('aria-labelledby') || '')
        .split(/\s+/)
        .map((item) => item.trim())
        .filter(Boolean);
      if (ids.length === 0) {
        return '';
      }
      return ids
        .map((id) => (document.getElementById(id)?.textContent || '').replace(/\s+/g, ' ').trim())
        .filter(Boolean)
        .join(' ');
    })
    .catch(() => '');
  push(ariaLabelledByText);

  const id = cleanQuestionLabel((await field.getAttribute('id')) || '');
  if (id) {
    const escapedId = id.replace(/"/g, '\\"');
    push(await readText(field.locator(`xpath=//label[@for="${escapedId}"]`)));
  }

  push(await readText(field.locator('xpath=ancestor::label[1]')));
  push(await readText(field.locator('xpath=ancestor::fieldset[1]//legend[1]')));
  push(await field.getAttribute('name'));
  push(await field.getAttribute('id'));

  const best = candidates.find((candidate) => candidate.length >= 3 && candidate.length <= 180);
  return cleanQuestionLabel(best || fallback);
}

async function extractOptionLabel(input: Locator, fallback: string): Promise<string> {
  const readText = async (locator: Locator): Promise<string> => {
    if ((await locator.count()) === 0) {
      return '';
    }
    const text = await locator.first().textContent().catch(() => '');
    return cleanQuestionLabel(text || '');
  };

  const candidates: string[] = [];
  const push = (value: string | null | undefined): void => {
    const normalized = cleanQuestionLabel(value || '');
    if (!normalized) {
      return;
    }
    if (!candidates.includes(normalized)) {
      candidates.push(normalized);
    }
  };

  const id = cleanQuestionLabel((await input.getAttribute('id')) || '');
  if (id) {
    const escapedId = id.replace(/"/g, '\\"');
    push(await readText(input.locator(`xpath=//label[@for="${escapedId}"]`)));
  }
  push(await readText(input.locator('xpath=ancestor::label[1]')));
  push(await input.getAttribute('aria-label'));
  push(await input.getAttribute('value'));

  const best = candidates.find((candidate) => candidate.length >= 1 && candidate.length <= 120);
  return cleanQuestionLabel(best || fallback);
}

function shouldSkipContactField(label: string): boolean {
  return /first name|last name|email|phone|resume|cv|upload/i.test(label);
}

function extractCity(location: string): string {
  return location.split(',')[0]?.trim() || location.trim();
}

function currentUsDate(): string {
  const now = new Date();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const day = String(now.getDate()).padStart(2, '0');
  const year = String(now.getFullYear());
  return `${month}/${day}/${year}`;
}

function derivePreferredName(profile: Profile): string {
  const preferred = (profile.personal.preferredName || '').trim();
  if (preferred) {
    return preferred;
  }
  const fullName = (profile.personal.fullName || '').trim();
  if (!fullName) {
    return 'N/A';
  }
  return fullName.split(/\s+/)[0] || fullName;
}

function latestEducation(profile: Profile): {
  school: string;
  degree: string;
  discipline: string;
  graduationYear: string;
  gpa: string;
} {
  const entry = profile.education[0];
  const school = entry?.institution?.trim() || 'San Diego State University';
  const degreeRaw = entry?.degree?.trim() || "Bachelor's Degree";
  const degree = /bachelor/i.test(degreeRaw)
    ? "Bachelor's Degree"
    : /master/i.test(degreeRaw)
      ? 'Master'
      : degreeRaw;
  const discipline = /computer|software|engineering|science/i.test(degreeRaw)
    ? 'Computer Science'
    : 'Engineering';
  const yearMatch = (entry?.year || profile.professional.graduationYear || '').match(/\b(19|20)\d{2}\b/);
  const graduationYear = yearMatch?.[0] || `${new Date().getFullYear()}`;
  const gpa = '3.5';
  return { school, degree, discipline, graduationYear, gpa };
}

async function persistQuestionAnswer(
  persistence: AnswerPersistenceContext,
  jobId: string,
  questionLabel: string,
  decision: Awaited<ReturnType<typeof answerFormQuestion>>,
  options?: string[]
): Promise<void> {
  if (!persistence.applicationId) {
    return;
  }

  await logQuestionAnswer({
    applicationId: persistence.applicationId,
    runId: persistence.runId,
    jobId,
    rawLabel: questionLabel,
    normalizedLabel: decision.questionKey,
    fieldType: decision.type,
    options,
    answerText: decision.answer,
    source: decision.source,
    rawLlmOutput: decision.rawLlmOutput,
    confidence: decision.confidence,
    action: decision.action,
    reason: decision.reason,
    fieldClassifier: decision.fieldClassifier,
    selectionMethod: decision.selectionMethod,
    matchConfidence: decision.matchConfidence
  });
}

function firstName(fullName: string): string {
  return fullName.trim().split(/\s+/)[0] || '';
}

function lastName(fullName: string): string {
  return fullName
    .trim()
    .split(/\s+/)
    .slice(1)
    .join(' ');
}

async function fillFirstVisibleInput(
  page: Page,
  selectors: string[],
  value: string
): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }

  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) === 0 || !(await locator.isVisible()) || !(await locator.isEnabled())) {
      continue;
    }
    await locator.fill('');
    await locator.fill(value);
    return true;
  }

  return false;
}

export async function detectButtons(page: Page): Promise<string[]> {
  const buttons = page.locator('button, input[type="button"], input[type="submit"]');
  const count = Math.min(await buttons.count(), 40);
  const labels: string[] = [];

  for (let index = 0; index < count; index += 1) {
    const item = buttons.nth(index);
    if (!(await item.isVisible())) {
      continue;
    }

    const label =
      ((await item.textContent()) || '').trim() ||
      ((await item.getAttribute('value')) || '').trim() ||
      ((await item.getAttribute('aria-label')) || '').trim();

    if (label) {
      labels.push(label);
    }
  }

  return [...new Set(labels)];
}

async function hasVisibleCandidate(page: Page, selectors: string[]): Promise<boolean> {
  for (const selector of selectors) {
    const locator = page.locator(selector).first();
    if ((await locator.count()) > 0 && (await locator.isVisible())) {
      return true;
    }
  }
  return false;
}

async function hasLikelyFormFields(page: Page): Promise<boolean> {
  const selectorGroups = [
    'input[name*=firstName i], input[id*=firstName i], input[aria-label*="first name" i]',
    'input[name*=lastName i], input[id*=lastName i], input[aria-label*="last name" i]',
    'input[name*=email i], input[id*=email i], input[aria-label*="email" i]',
    'input[name*=phone i], input[id*=phone i], input[aria-label*="phone" i]',
    'input[type="file"]'
  ];
  let found = 0;
  for (const selector of selectorGroups) {
    const locator = page.locator(selector);
    if ((await locator.count()) > 0) {
      found += 1;
    }
  }
  return found >= 2;
}

async function detectDirectApplicationContext(
  page: Page,
  platform: JobContext['platform']
): Promise<boolean> {
  if (isLikelyDirectApplyUrl(page.url(), platform)) {
    return true;
  }

  const platformMarkers: Record<JobContext['platform'], string[]> = {
    linkedin: ['.jobs-easy-apply-modal'],
    greenhouse: ['#application', '#application_form', 'form[action*="greenhouse"]'],
    ashby: [
      '#_systemfield_resume',
      'input[id$="__systemfield_resume"]',
      'input[name*="_systemfield_resume"]',
      '.ashby-application-form-submit-button',
      'button:has-text("Submit Application")',
      'form[action*="application"]',
      '[data-ashby-application-form]'
    ],
    lever: ['form#application-form', 'form[action*="/apply"]', '[data-qa="btn-submit"]'],
    workday: ['[data-automation-id="jobApplication"]', 'button:has-text("Save and Continue")'],
    other: []
  };

  const markers = platformMarkers[platform] ?? [];
  if (markers.length > 0 && (await hasVisibleCandidate(page, markers))) {
    return true;
  }

  return hasLikelyFormFields(page);
}

async function hasLikelyConsentGate(page: Page): Promise<boolean> {
  const cookieSignal = page.locator(
    'text=/cookie|consent|privacy preferences|your privacy choices|we use cookies/i'
  );
  if ((await cookieSignal.count()) === 0) {
    return false;
  }
  return hasVisibleCandidate(page, CONSENT_SELECTORS);
}

export async function clearConsentOverlays(page: Page, notes: string[]): Promise<string[]> {
  const actions: string[] = [];
  const contexts = [page, ...page.frames()];

  for (const context of contexts) {
    const contextLabel = context === page ? 'main' : 'frame';
    for (const selector of CONSENT_SELECTORS) {
      const button = context.locator(selector).first();
      if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
        continue;
      }

      const label =
        ((await button.textContent()) || '').trim() ||
        ((await button.getAttribute('value')) || '').trim() ||
        ((await button.getAttribute('aria-label')) || '').trim() ||
        selector;
      await button.click().catch(() => undefined);
      await page.waitForTimeout(500);
      actions.push(`${contextLabel}:${label}`);
    }
  }

  if (actions.length > 0) {
    notes.push(`Consent overlay actions: ${actions.join(' | ')}`);
  }

  return actions;
}

async function ensureFormVisible(
  page: Page,
  platform: JobContext['platform'],
  notes: string[]
): Promise<boolean> {
  const supportsScrollDiscovery = platform === 'lever' || platform === 'greenhouse';
  const formVisibilitySelectors = [
    'form',
    'input[name*=email i], input[id*=email i], input[aria-label*="email" i]',
    'input[type="file"]',
    ...SUBMIT_SELECTORS,
    ...CONTINUE_SELECTORS
  ];

  for (let attempt = 0; attempt < (supportsScrollDiscovery ? 5 : 1); attempt += 1) {
    if (await hasVisibleCandidate(page, formVisibilitySelectors)) {
      return true;
    }
    if (!supportsScrollDiscovery) {
      break;
    }
    await page.mouse.wheel(0, 1500);
    await page.waitForTimeout(600);
  }

  if (supportsScrollDiscovery) {
    notes.push('Form visibility scan could not detect interactive form fields after scrolling.');
  }
  return false;
}

async function clickSubmitButton(
  page: Page
): Promise<{ label: string | null; attempts: SubmitAttempt[] }> {
  const attempts: SubmitAttempt[] = [];

  for (const selector of SUBMIT_SELECTORS) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      attempts.push({
        selector,
        label: selector,
        clicked: false
      });
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      selector;
    await button.click();
    await page.waitForTimeout(1400);
    attempts.push({
      selector,
      label,
      clicked: true
    });
    return {
      label,
      attempts
    };
  }

  return {
    label: null,
    attempts
  };
}

export async function collectValidationErrors(page: Page): Promise<string[]> {
  const labels = await page.evaluate(() => {
    const output: string[] = [];
    const seen = new Set<string>();

    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!element || !(element instanceof HTMLElement)) {
        return false;
      }
      if (element.getClientRects().length === 0) {
        return false;
      }
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };

    const push = (value: string | null | undefined): void => {
      const text = (value || '').replace(/\s+/g, ' ').trim();
      if (!text || text.length > 200) {
        return;
      }
      if (!seen.has(text)) {
        seen.add(text);
        output.push(text);
      }
    };

    const extractLabel = (field: Element): string => {
      const node = field as HTMLElement;
      const aria = node.getAttribute('aria-label');
      if (aria) {
        return aria;
      }
      const id = node.getAttribute('id');
      if (id) {
        const forLabel = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (forLabel && isVisible(forLabel)) {
          return forLabel.textContent || '';
        }
      }
      const ancestorLabel = node.closest('label');
      if (ancestorLabel && isVisible(ancestorLabel)) {
        return ancestorLabel.textContent || '';
      }
      const fieldset = node.closest('fieldset');
      const legend = fieldset?.querySelector('legend');
      if (legend && isVisible(legend)) {
        return legend.textContent || '';
      }
      return node.getAttribute('name') || node.getAttribute('id') || 'invalid field';
    };

    const invalidFields = document.querySelectorAll(
      [
        'input[aria-invalid="true"]',
        'select[aria-invalid="true"]',
        'textarea[aria-invalid="true"]',
        '[data-invalid="true"] input',
        '[data-invalid="true"] select',
        '[data-invalid="true"] textarea'
      ].join(', ')
    );
    invalidFields.forEach((field) => {
      if (!isVisible(field)) {
        return;
      }
      push(extractLabel(field));
    });

    const errorLikeNodes = document.querySelectorAll(
      [
        '.field-error',
        '.error',
        '.errors',
        '.invalid-feedback',
        '[role="alert"]',
        '[aria-live="assertive"]',
        '[data-qa*="error"]',
        '[id*="error"]'
      ].join(', ')
    );

    const errorTextPattern =
      /required|invalid|please|must|enter|select|complete|missing|cannot be blank|is required/i;

    errorLikeNodes.forEach((node) => {
      if (!isVisible(node)) {
        return;
      }
      const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!text || !errorTextPattern.test(text)) {
        return;
      }
      push(text);
    });

    return output.slice(0, 12);
  });

  return labels;
}

async function recoverValidationErrors(
  page: Page,
  profile: Profile,
  validationErrors: string[]
): Promise<string[]> {
  if (validationErrors.length === 0) {
    return [];
  }

  const education = latestEducation(profile);
  const city = extractCity(profile.personal.location || '');

  return page.evaluate(
    (seed: {
      labels: string[];
      city: string;
      school: string;
      degree: string;
      discipline: string;
      graduationYear: string;
      gpa: string;
    }) => {
      const patched: string[] = [];
      const seen = new Set<string>();

      const textPattern = /required|invalid|please|must|enter|select|complete|missing|cannot be blank|is required/i;

      const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();

      const isVisible = (element: Element | null): element is HTMLElement => {
        if (!element || !(element instanceof HTMLElement)) {
          return false;
        }
        if (element.getClientRects().length === 0) {
          return false;
        }
        const style = window.getComputedStyle(element);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };

      const push = (value: string): void => {
        const clean = value.replace(/\s+/g, ' ').trim();
        if (!clean || seen.has(clean)) {
          return;
        }
        seen.add(clean);
        patched.push(clean);
      };

      const eventBubbles = { bubbles: true };
      const setInputValue = (node: HTMLInputElement | HTMLTextAreaElement, value: string): void => {
        const nativeSetter = Object.getOwnPropertyDescriptor(
          Object.getPrototypeOf(node),
          'value'
        )?.set;
        if (nativeSetter) {
          nativeSetter.call(node, value);
        } else {
          node.value = value;
        }
        node.dispatchEvent(new Event('input', eventBubbles));
        node.dispatchEvent(new Event('change', eventBubbles));
        node.dispatchEvent(new Event('blur', eventBubbles));
      };

      const extractLabel = (field: Element): string => {
        const node = field as HTMLElement;
        const aria = node.getAttribute('aria-label');
        if (aria) {
          return aria;
        }
        const id = node.getAttribute('id');
        if (id) {
          const forLabel = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          if (forLabel && isVisible(forLabel)) {
            return forLabel.textContent || '';
          }
        }
        const ancestorLabel = node.closest('label');
        if (ancestorLabel && isVisible(ancestorLabel)) {
          return ancestorLabel.textContent || '';
        }
        const fieldset = node.closest('fieldset');
        const legend = fieldset?.querySelector('legend');
        if (legend && isVisible(legend)) {
          return legend.textContent || '';
        }
        return node.getAttribute('name') || node.getAttribute('id') || 'invalid field';
      };

      const shouldHandleLabel = (label: string): boolean => {
        const lower = normalize(label);
        return seed.labels.some(
          (item: string) => lower.includes(normalize(item)) || normalize(item).includes(lower)
        );
      };

      const valueForLabel = (label: string): string => {
        const lower = normalize(label);
        if (/location|city|town/.test(lower)) {
          return seed.city;
        }
        if (/school|university|college/.test(lower)) {
          return seed.school;
        }
        if (/degree/.test(lower)) {
          return seed.degree;
        }
        if (/discipline|major|field of study/.test(lower)) {
          return seed.discipline;
        }
        if (/graduate|graduation|end date year|year/.test(lower)) {
          return seed.graduationYear;
        }
        if (/gpa|grade point average/.test(lower)) {
          return seed.gpa;
        }
        if (/country/.test(lower)) {
          return 'United States';
        }
        return '';
      };

      const preferOption = (label: string, options: HTMLOptionElement[]): HTMLOptionElement | null => {
        const lower = normalize(label);
        const normalizedOptions = options.filter((option) => {
          const text = normalize(option.textContent || option.value || '');
          return text && !/select|choose|please select/.test(text);
        });
        if (normalizedOptions.length === 0) {
          return null;
        }

        const byRegex = (pattern: RegExp): HTMLOptionElement | undefined =>
          normalizedOptions.find((option) => pattern.test(normalize(option.textContent || option.value || '')));

        if (/gender|hispanic|latino|veteran|disability/.test(lower)) {
          return (
            byRegex(/prefer not|decline|do not wish|not disclose|self-identify|not specified|unknown/) ||
            normalizedOptions[0]
          );
        }
        if (/country/.test(lower)) {
          return byRegex(/united states|usa|us/) || normalizedOptions[0];
        }
        if (/month/.test(lower)) {
          return byRegex(/may|june|april|march|december|november/) || normalizedOptions[0];
        }
        if (/yes|no|authorized|sponsor/.test(lower)) {
          return byRegex(/^no$|not/) || byRegex(/^yes$|authorized|eligible/) || normalizedOptions[0];
        }
        return normalizedOptions[0];
      };

      const invalidFields = document.querySelectorAll(
        [
          'input[aria-invalid="true"]',
          'select[aria-invalid="true"]',
          'textarea[aria-invalid="true"]',
          '[data-invalid="true"] input',
          '[data-invalid="true"] select',
          '[data-invalid="true"] textarea'
        ].join(', ')
      );

      invalidFields.forEach((field) => {
        if (!isVisible(field)) {
          return;
        }

        const label = extractLabel(field);
        if (!shouldHandleLabel(label)) {
          return;
        }

        if (field instanceof HTMLSelectElement) {
          const options = Array.from(field.options);
          const picked = preferOption(label, options);
          if (!picked) {
            return;
          }
          field.value = picked.value;
          field.dispatchEvent(new Event('input', eventBubbles));
          field.dispatchEvent(new Event('change', eventBubbles));
          field.dispatchEvent(new Event('blur', eventBubbles));
          push(`${label} => ${picked.textContent || picked.value}`);
          return;
        }

        if (field instanceof HTMLInputElement) {
          if (field.type === 'radio') {
            const name = field.name;
            if (!name) {
              return;
            }
            const radios = Array.from(
              document.querySelectorAll(`input[type="radio"][name="${CSS.escape(name)}"]`)
            ) as HTMLInputElement[];
            const preferred = radios.find((item) => {
              const text = normalize(extractLabel(item));
              return /prefer not|decline|do not wish|not disclose/.test(text);
            });
            if (preferred) {
              preferred.click();
              preferred.dispatchEvent(new Event('change', eventBubbles));
              push(`${label} => selected`);
            }
            return;
          }

          if (field.type === 'checkbox') {
            if (!field.checked) {
              field.click();
              field.dispatchEvent(new Event('change', eventBubbles));
              push(`${label} => checked`);
            }
            return;
          }

          const value = valueForLabel(label);
          if (!value) {
            return;
          }
          setInputValue(field, value);
          push(`${label} => ${value}`);
          return;
        }

        if (field instanceof HTMLTextAreaElement) {
          const value = valueForLabel(label) || 'N/A';
          setInputValue(field, value);
          push(`${label} => ${value}`);
        }
      });

      const errorLikeNodes = Array.from(
        document.querySelectorAll(
          [
            '.field-error',
            '.error',
            '.errors',
            '.invalid-feedback',
            '[role="alert"]',
            '[aria-live="assertive"]',
            '[data-qa*="error"]',
            '[id*="error"]'
          ].join(', ')
        )
      ).filter((node) => isVisible(node));

      // Best-effort recover for custom controls where invalid markers are only on error text.
      errorLikeNodes.forEach((node) => {
        const text = (node.textContent || '').replace(/\s+/g, ' ').trim();
        if (!text || !textPattern.test(text) || !shouldHandleLabel(text)) {
          return;
        }
        const container =
          node.closest('fieldset, [role="group"], .field, .question, .application-field') || node.parentElement;
        if (!container) {
          return;
        }
        const select = container.querySelector('select');
        if (select instanceof HTMLSelectElement && isVisible(select)) {
          const picked = preferOption(text, Array.from(select.options));
          if (picked) {
            select.value = picked.value;
            select.dispatchEvent(new Event('input', eventBubbles));
            select.dispatchEvent(new Event('change', eventBubbles));
            push(`${text} => ${picked.textContent || picked.value}`);
          }
          return;
        }
        const input = container.querySelector('input[type="text"], input[type="number"], textarea');
        if (input instanceof HTMLInputElement || input instanceof HTMLTextAreaElement) {
          const value = valueForLabel(text);
          if (value) {
            setInputValue(input, value);
            push(`${text} => ${value}`);
          }
        }
      });

      return patched.slice(0, 24);
    },
    {
      labels: validationErrors,
      city,
      school: education.school,
      degree: education.degree,
      discipline: education.discipline,
      graduationYear: education.graduationYear,
      gpa: education.gpa
    }
  );
}

async function clearInvalidInputsForRefill(page: Page, validationErrors: string[]): Promise<string[]> {
  if (validationErrors.length === 0) {
    return [];
  }

  return page.evaluate((labels: string[]) => {
    const cleared: string[] = [];
    const seen = new Set<string>();

    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();
    const shouldHandleLabel = (label: string): boolean => {
      const lower = normalize(label);
      return labels.some((item) => lower.includes(normalize(item)) || normalize(item).includes(lower));
    };

    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!element || !(element instanceof HTMLElement)) {
        return false;
      }
      if (element.getClientRects().length === 0) {
        return false;
      }
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };

    const extractLabel = (field: Element): string => {
      const node = field as HTMLElement;
      const aria = node.getAttribute('aria-label');
      if (aria) {
        return aria;
      }
      const id = node.getAttribute('id');
      if (id) {
        const forLabel = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (forLabel && isVisible(forLabel)) {
          return forLabel.textContent || '';
        }
      }
      const ancestorLabel = node.closest('label');
      if (ancestorLabel && isVisible(ancestorLabel)) {
        return ancestorLabel.textContent || '';
      }
      const fieldset = node.closest('fieldset');
      const legend = fieldset?.querySelector('legend');
      if (legend && isVisible(legend)) {
        return legend.textContent || '';
      }
      return node.getAttribute('name') || node.getAttribute('id') || 'invalid field';
    };

    const eventBubbles = { bubbles: true };
    const invalidFields = document.querySelectorAll(
      [
        'input[aria-invalid="true"]',
        'select[aria-invalid="true"]',
        'textarea[aria-invalid="true"]',
        '[data-invalid="true"] input',
        '[data-invalid="true"] select',
        '[data-invalid="true"] textarea'
      ].join(', ')
    );

    invalidFields.forEach((field) => {
      if (!isVisible(field)) {
        return;
      }
      const label = extractLabel(field);
      if (!shouldHandleLabel(label)) {
        return;
      }
      if (seen.has(label)) {
        return;
      }

      if (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) {
        if (field.type === 'radio' || field.type === 'checkbox') {
          return;
        }
        field.value = '';
        field.dispatchEvent(new Event('input', eventBubbles));
        field.dispatchEvent(new Event('change', eventBubbles));
        seen.add(label);
        cleared.push(label);
        return;
      }

      if (field instanceof HTMLSelectElement) {
        field.selectedIndex = 0;
        field.dispatchEvent(new Event('change', eventBubbles));
        seen.add(label);
        cleared.push(label);
      }
    });

    return cleared;
  }, validationErrors);
}

async function clickContinueButton(page: Page): Promise<string | null> {
  for (const selector of CONTINUE_SELECTORS) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      selector;
    await button.click();
    await page.waitForTimeout(1200);
    return label;
  }
  return null;
}

export async function clickApplyEntry(page: Page): Promise<boolean> {
  for (const selector of APPLY_ENTRY_SELECTORS) {
    const node = page.locator(selector).first();
    if ((await node.count()) === 0 || !(await node.isVisible())) {
      continue;
    }
    await node.click();
    await page.waitForTimeout(900);
    return true;
  }

  return false;
}

export async function classifyPortalStepState(
  page: Page,
  detectedButtons: string[],
  reachedApply: boolean
): Promise<PortalStepState> {
  const submittedMarker = page.locator(
    'text=/application submitted|thank you for applying|your application has been submitted|we received your application/i'
  );
  if ((await submittedMarker.count()) > 0) {
    return 'submitted_candidate';
  }
  if (detectedButtons.some((label) => isSubmitLikeLabel(label))) {
    return 'review';
  }
  if (detectedButtons.some((label) => isContinueLikeLabel(label)) || (await hasLikelyFormFields(page))) {
    return 'form';
  }
  if (!reachedApply && (await hasVisibleCandidate(page, APPLY_ENTRY_SELECTORS))) {
    return 'pre_form';
  }
  return 'blocked';
}

function atsJobSelectorsForPlatform(platform: JobContext['platform']): string[] {
  if (platform === 'greenhouse') {
    return ['a[href*="/jobs/"]'];
  }
  if (platform === 'lever') {
    return ['a[href*="jobs.lever.co"]', 'a[href*="/lever.co/"]'];
  }
  if (platform === 'ashby') {
    return [
      'a[href*="/application"]',
      'a[href^="/"][href*="?search="]',
      'a[href*="jobs.ashbyhq.com/"][href*="?search="]'
    ];
  }
  if (platform === 'workday') {
    return ['a[href*="/job/"]', 'a[href*="/jobs/"]'];
  }
  return ['a[href*="/job/"]', 'a[href*="/jobs/"]'];
}

async function collectAtsCandidateUrls(
  page: Page,
  platform: JobContext['platform'],
  baseUrl: string,
  maxCandidates = 10
): Promise<string[]> {
  const selectors = atsJobSelectorsForPlatform(platform);
  const out: string[] = [];
  const seen = new Set<string>();

  for (const selector of selectors) {
    const links = page.locator(selector);
    const count = Math.min(await links.count(), 80);
    const limit = Math.max(1, maxCandidates);
    for (let index = 0; index < count; index += 1) {
      const href = (await links.nth(index).getAttribute('href')) || '';
      if (!href) {
        continue;
      }

      let absolute = '';
      try {
        absolute = new URL(href, baseUrl).href;
      } catch {
        continue;
      }

      const url = absolute.split('?')[0];
      if (!seen.has(url)) {
        seen.add(url);
        out.push(url);
      }
      if (out.length >= maxCandidates) {
        return out;
      }
    }
    if (out.length >= limit) {
      return out;
    }
  }

  return out;
}

async function clickApplyFromListingPage(
  page: Page,
  platform: JobContext['platform'],
  baseUrl: string,
  notes: string[]
): Promise<boolean> {
  const candidates = await collectAtsCandidateUrls(page, platform, baseUrl, 12);
  if (candidates.length === 0) {
    notes.push('ATS listing fallback had no visible candidate job links.');
    return false;
  }

  notes.push(`ATS listing fallback found ${candidates.length} candidate job links.`);
  for (const candidate of candidates) {
    await page.goto(candidate, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    });
    await page.waitForTimeout(900);
    await clearConsentOverlays(page, notes);
    if (await detectDirectApplicationContext(page, platform)) {
      notes.push(`Candidate is already an application page: ${candidate}`);
      return true;
    }
    if (await clickApplyEntry(page)) {
      notes.push(`Opened apply entry from listing result: ${candidate}`);
      return true;
    }
  }

  notes.push('ATS listing fallback exhausted candidates without Apply entry.');
  return false;
}

async function maybeUploadResume(page: Page, resumePath?: string): Promise<boolean> {
  if (!resumePath) {
    return false;
  }
  const fileInput = page.locator('input[type="file"]').first();
  if ((await fileInput.count()) === 0 || !(await fileInput.isVisible())) {
    return false;
  }
  await fileInput.setInputFiles(resumePath);
  return true;
}

async function maybeUploadGreenhouseTranscript(page: Page, profile: Profile): Promise<boolean> {
  const transcriptPath = (profile.documents.transcriptPath || '').trim();
  if (!transcriptPath) {
    return false;
  }

  const transcriptFieldId =
    (await findGreenhouseFieldNameByQuestionLabel(page, /undergraduate transcript/i).catch(() => null)) ||
    'question_11718372007';
  const escapedId = transcriptFieldId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
  const byId = page.locator(`input[type="file"][id="${escapedId}"]`).first();
  if ((await byId.count()) > 0) {
    await byId.setInputFiles(transcriptPath).catch(() => undefined);
    return true;
  }

  const fileInputs = page.locator('input[type="file"]');
  const count = Math.min(await fileInputs.count(), 6);
  for (let index = 0; index < count; index += 1) {
    const input = fileInputs.nth(index);
    const id = ((await input.getAttribute('id')) || '').trim().toLowerCase();
    const name = ((await input.getAttribute('name')) || '').trim().toLowerCase();
    if (/resume/.test(`${id} ${name}`)) {
      continue;
    }
    await input.setInputFiles(transcriptPath).catch(() => undefined);
    return true;
  }

  return false;
}

function isUuidLike(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value.trim());
}

function scoreAshbyTitleMatch(title: string, query: string): number {
  const normalize = (value: string): string =>
    value
      .toLowerCase()
      .replace(/[^a-z0-9\s]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
  const normalizedTitle = normalize(title);
  const normalizedQuery = normalize(query);
  if (!normalizedTitle || !normalizedQuery) {
    return 0;
  }
  if (normalizedTitle === normalizedQuery) {
    return 1;
  }
  if (normalizedTitle.includes(normalizedQuery) || normalizedQuery.includes(normalizedTitle)) {
    return 0.95;
  }
  const queryTokens = new Set(normalizedQuery.split(' ').filter((token) => token.length > 1));
  if (queryTokens.size === 0) {
    return 0;
  }
  const titleTokens = new Set(normalizedTitle.split(' ').filter((token) => token.length > 1));
  let overlap = 0;
  queryTokens.forEach((token) => {
    if (titleTokens.has(token)) {
      overlap += 1;
    }
  });
  return overlap / queryTokens.size;
}

function parseAshbySearchTerm(url: string): string {
  try {
    const parsed = new URL(url);
    return (
      parsed.searchParams.get('search') ||
      parsed.searchParams.get('q') ||
      parsed.searchParams.get('query') ||
      ''
    ).trim();
  } catch {
    return '';
  }
}

export function normalizeAshbyApplyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const normalizedPath = parsed.pathname.replace(/\/+$/, '');
    const segments = normalizedPath.split('/').filter(Boolean);
    if (segments.length >= 2 && segments[segments.length - 1] === 'application') {
      parsed.pathname = normalizedPath;
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    }
    if (segments.length >= 2 && isUuidLike(segments[segments.length - 1])) {
      const slug = segments[segments.length - 2];
      const postingId = segments[segments.length - 1];
      parsed.pathname = `/${slug}/${postingId}/application`;
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    }
    if (segments.length >= 3 && segments[segments.length - 2] === 'jobs' && isUuidLike(segments[segments.length - 1])) {
      const slug = segments[segments.length - 3];
      const postingId = segments[segments.length - 1];
      parsed.pathname = `/${slug}/${postingId}/application`;
      parsed.search = '';
      parsed.hash = '';
      return parsed.toString();
    }
    return parsed.toString();
  } catch {
    return url;
  }
}

async function resolveAshbyPostingFromLinks(
  page: Page,
  baseUrl: string,
  query: string
): Promise<AshbyResolvedPosting | null> {
  const links = await page.evaluate(() => {
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
    return Array.from(document.querySelectorAll('a[href]'))
      .map((node) => ({
        href: node.getAttribute('href') || '',
        text: normalize(node.textContent || '')
      }))
      .filter((entry) => entry.href.trim().length > 0);
  });
  if (links.length === 0) {
    return null;
  }

  let best: AshbyResolvedPosting | null = null;
  let bestScore = -1;
  const seen = new Set<string>();

  for (const entry of links) {
    let absolute = '';
    try {
      absolute = new URL(entry.href, baseUrl).toString();
    } catch {
      continue;
    }
    let parsed: URL;
    try {
      parsed = new URL(absolute);
    } catch {
      continue;
    }
    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length < 2) {
      continue;
    }
    const postingSegment = segments[segments.length - 1] === 'application' ? segments[segments.length - 2] : segments[segments.length - 1];
    const slug = segments[0];
    if (!isUuidLike(postingSegment) || !slug) {
      continue;
    }
    const applyUrl = `${parsed.origin}/${slug}/${postingSegment}/application`;
    if (seen.has(applyUrl)) {
      continue;
    }
    seen.add(applyUrl);

    const score = query ? scoreAshbyTitleMatch(entry.text, query) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = {
        applyUrl,
        title: entry.text || postingSegment,
        source: 'link'
      };
    }
    if (bestScore >= 0.99) {
      break;
    }
  }

  return best;
}

async function resolveAshbyPostingFromAppData(
  page: Page,
  baseUrl: string,
  query: string
): Promise<AshbyResolvedPosting | null> {
  const parsedBase = new URL(baseUrl);
  const baseSegments = parsedBase.pathname.split('/').filter(Boolean);
  const defaultSlug = baseSegments[0] || '';
  const postings = await page.evaluate(() => {
    const board = (window as { __appData?: unknown }).__appData as
      | {
          jobBoard?: {
            jobPostings?: Array<{ id?: string; title?: string }>;
          };
        }
      | undefined;
    const list = board?.jobBoard?.jobPostings;
    if (!Array.isArray(list)) {
      return [];
    }
    return list
      .slice(0, 300)
      .map((posting) => ({
        id: (posting?.id || '').trim(),
        title: (posting?.title || '').trim()
      }))
      .filter((posting) => posting.id.length > 0);
  });
  if (postings.length === 0) {
    return null;
  }

  let best: AshbyResolvedPosting | null = null;
  let bestScore = -1;
  for (const posting of postings) {
    if (!isUuidLike(posting.id)) {
      continue;
    }
    const score = query ? scoreAshbyTitleMatch(posting.title, query) : 0;
    if (score > bestScore) {
      bestScore = score;
      best = {
        applyUrl: `${parsedBase.origin}/${defaultSlug}/${posting.id}/application`,
        title: posting.title || posting.id,
        source: 'app_data'
      };
    }
    if (bestScore >= 0.99) {
      break;
    }
  }

  return best;
}

export async function resolveAshbyApplyPosting(
  page: Page,
  sourceUrl: string,
  jobTitleHint: string,
  notes: string[]
): Promise<AshbyResolvedPosting | null> {
  const searchTerm = parseAshbySearchTerm(sourceUrl);
  const query = [searchTerm, jobTitleHint].map((value) => value.trim()).filter(Boolean).join(' ').trim();

  const fromLinks = await resolveAshbyPostingFromLinks(page, sourceUrl, query);
  if (fromLinks) {
    notes.push(`Ashby adapter resolved posting from listing links: ${fromLinks.applyUrl}.`);
    return fromLinks;
  }

  const fromAppData = await resolveAshbyPostingFromAppData(page, sourceUrl, query);
  if (fromAppData) {
    notes.push(`Ashby adapter resolved posting from window.__appData: ${fromAppData.applyUrl}.`);
    return fromAppData;
  }

  return null;
}

export async function hasAshbyApplicationForm(page: Page): Promise<boolean> {
  return hasVisibleCandidate(page, [
    '#_systemfield_resume',
    'input[id$="__systemfield_resume"]',
    'input[name*="_systemfield_resume"]',
    '.ashby-application-form-submit-button',
    ...ASHBY_SUBMIT_SELECTORS
  ]);
}

async function fillAshbyInputValue(page: Page, selector: string, value: string): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }
  const field = page.locator(selector).first();
  if ((await field.count()) === 0 || !(await field.isVisible()) || !(await field.isEnabled())) {
    return false;
  }
  await field
    .evaluate(
      (element, next) => {
        const node = element as HTMLInputElement | HTMLTextAreaElement;
        const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(node, next ?? '');
        } else {
          node.value = next ?? '';
        }
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        node.dispatchEvent(new Event('blur', { bubbles: true }));
      },
      value
    )
    .catch(() => undefined);
  return true;
}

async function fillAshbyFieldByLabel(page: Page, labelPattern: RegExp, value: string): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }
  return page.evaluate(
    ({ pattern, flags, answer }) => {
      const regex = new RegExp(pattern, flags);
      const normalize = (input: string): string => input.replace(/\s+/g, ' ').trim();
      const isVisible = (element: Element | null): element is HTMLElement => {
        if (!element || !(element instanceof HTMLElement)) {
          return false;
        }
        if (element.getClientRects().length === 0) {
          return false;
        }
        const style = window.getComputedStyle(element);
        return style.visibility !== 'hidden' && style.display !== 'none';
      };
      const controls = Array.from(document.querySelectorAll('input, textarea')).filter((node) => {
        if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) {
          return false;
        }
        if (!isVisible(node)) {
          return false;
        }
        if (node instanceof HTMLInputElement && ['hidden', 'file', 'radio', 'checkbox', 'submit', 'button'].includes(node.type)) {
          return false;
        }
        return true;
      });

      const labelFor = (node: HTMLInputElement | HTMLTextAreaElement): string => {
        const id = normalize(node.getAttribute('id') || '');
        if (id) {
          const byFor = document.querySelector(`label[for="${CSS.escape(id)}"]`);
          if (isVisible(byFor)) {
            return normalize(byFor?.textContent || '');
          }
        }
        const wrapped = node.closest('label');
        if (isVisible(wrapped)) {
          return normalize(wrapped?.textContent || '');
        }
        const row = node.closest('[class*="entry"], [class*="field"], [class*="question"], fieldset');
        if (isVisible(row)) {
          const labelNode = row?.querySelector('label, legend, h3, h4');
          if (isVisible(labelNode)) {
            return normalize(labelNode?.textContent || '');
          }
        }
        return '';
      };

      for (const node of controls) {
        const label = labelFor(node as HTMLInputElement | HTMLTextAreaElement);
        if (!label || !regex.test(label)) {
          continue;
        }
        const proto =
          node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(node, answer);
        } else {
          (node as HTMLInputElement).value = answer;
        }
        node.dispatchEvent(new Event('input', { bubbles: true }));
        node.dispatchEvent(new Event('change', { bubbles: true }));
        node.dispatchEvent(new Event('blur', { bubbles: true }));
        return true;
      }
      return false;
    },
    {
      pattern: labelPattern.source,
      flags: labelPattern.flags,
      answer: value
    }
  );
}

async function setAshbyLocation(page: Page, location: string, notes: string[]): Promise<boolean> {
  const value = extractCity(location).trim();
  if (!value) {
    return false;
  }
  const locators = [
    page.locator('#_systemfield_location').first(),
    page.locator('input[name="_systemfield_location"]').first(),
    page.locator('input[role="combobox"]').first(),
    page.locator('input[placeholder*="Start typing" i]').first()
  ];

  for (const locator of locators) {
    if ((await locator.count()) === 0 || !(await locator.isVisible()) || !(await locator.isEnabled())) {
      continue;
    }
    await locator.click().catch(() => undefined);
    await locator.fill(value).catch(() => undefined);
    await page.waitForTimeout(500);

    const selected = await page.evaluate((query) => {
      const normalize = (input: string): string => input.replace(/\s+/g, ' ').trim().toLowerCase();
      const target = normalize(query);
      const options = Array.from(
        document.querySelectorAll('[role="option"], li[role="option"], [class*="option"]')
      ).filter((node) => {
        if (!(node instanceof HTMLElement)) {
          return false;
        }
        if (node.getClientRects().length === 0) {
          return false;
        }
        const style = window.getComputedStyle(node);
        return style.visibility !== 'hidden' && style.display !== 'none';
      });

      if (options.length === 0) {
        return '';
      }

      const entries = options
        .map((node) => ({
          text: normalize(node.textContent || ''),
          node
        }))
        .filter((entry) => entry.text.length > 0);
      const exact = entries.find((entry) => entry.text === target);
      const partial = entries.find((entry) => entry.text.includes(target) || target.includes(entry.text));
      const chosen = exact || partial || entries[0];
      if (!chosen) {
        return '';
      }
      (chosen.node as HTMLElement).click();
      return chosen.text;
    }, value);

    if (!selected) {
      await page
        .evaluate(() => {
          const active = document.activeElement as HTMLElement | null;
          if (!active) {
            return;
          }
          const down = { key: 'ArrowDown', code: 'ArrowDown', bubbles: true };
          const enter = { key: 'Enter', code: 'Enter', bubbles: true };
          active.dispatchEvent(new KeyboardEvent('keydown', down));
          active.dispatchEvent(new KeyboardEvent('keyup', down));
          active.dispatchEvent(new KeyboardEvent('keydown', enter));
          active.dispatchEvent(new KeyboardEvent('keypress', enter));
          active.dispatchEvent(new KeyboardEvent('keyup', enter));
        })
        .catch(() => undefined);
    }
    await page.waitForTimeout(250);
    return true;
  }

  const fallback = await fillAshbyFieldByLabel(page, /current location|location/i, value);
  if (!fallback) {
    notes.push('Ashby adapter could not locate a location combobox/input to fill.');
  }
  return fallback;
}

export async function uploadAshbyResume(page: Page, resumePath?: string): Promise<string | null> {
  if (!resumePath) {
    return null;
  }
  const selectors = [
    '#_systemfield_resume',
    'input[id$="__systemfield_resume"]',
    'input[name*="_systemfield_resume"]',
    'input[type="file"][aria-label*="resume" i]',
    'input[type="file"][name*="resume" i]',
    'input[type="file"][id*="resume" i]'
  ];
  for (const selector of selectors) {
    const input = page.locator(selector).first();
    if ((await input.count()) === 0) {
      continue;
    }
    await input.setInputFiles(resumePath).catch(() => undefined);
    return selector;
  }
  return null;
}

export async function collectAshbyMissingRequiredFields(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
    const missing: string[] = [];
    const seen = new Set<string>();
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!element || !(element instanceof HTMLElement)) {
        return false;
      }
      if (element.getClientRects().length === 0) {
        return false;
      }
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };

    const labelFor = (element: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string => {
      const id = normalize(element.getAttribute('id') || '');
      if (id) {
        const byFor = document.querySelector(`label[for="${CSS.escape(id)}"]`);
        if (isVisible(byFor)) {
          return normalize(byFor?.textContent || '');
        }
      }
      const wrapped = element.closest('label');
      if (isVisible(wrapped)) {
        return normalize(wrapped?.textContent || '');
      }
      const row = element.closest('[class*="entry"], [class*="field"], [class*="question"], fieldset');
      if (isVisible(row)) {
        const label = row?.querySelector('label, legend, h3, h4');
        if (isVisible(label)) {
          return normalize(label?.textContent || '');
        }
      }
      return normalize(element.getAttribute('name') || element.getAttribute('id') || 'required field');
    };

    const required = Array.from(document.querySelectorAll('input[required], textarea[required], select[required]'));
    required.forEach((node) => {
      if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement || node instanceof HTMLSelectElement)) {
        return;
      }
      if (!isVisible(node)) {
        return;
      }
      if (node instanceof HTMLInputElement && node.type === 'file') {
        if (node.files && node.files.length > 0) {
          return;
        }
      } else if (node instanceof HTMLInputElement && (node.type === 'checkbox' || node.type === 'radio')) {
        if (node.checked) {
          return;
        }
      } else if (normalize((node as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement).value || '').length > 0) {
        return;
      }

      const label = labelFor(node);
      if (label && !seen.has(label)) {
        seen.add(label);
        missing.push(label);
      }
    });

    return missing.slice(0, 20);
  });
}

export async function detectAshbyCaptchaState(
  page: Page
): Promise<{ selector: string | null; tokenLength: number; frameCount: number }> {
  let selector: string | null = null;
  for (const candidate of ASHBY_CAPTCHA_SELECTORS) {
    const node = page.locator(candidate).first();
    if ((await node.count()) === 0) {
      continue;
    }
    if (await node.isVisible().catch(() => false)) {
      selector = candidate;
      break;
    }
  }

  const state = await page.evaluate(() => {
    const tokenField = document.querySelector(
      'textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"], textarea#g-recaptcha-response-100000'
    ) as HTMLTextAreaElement | HTMLInputElement | null;
    const tokenLength = (tokenField?.value || '').trim().length;
    const frameCount = Array.from(document.querySelectorAll('iframe'))
      .map((frame) => frame.getAttribute('src') || '')
      .filter((src) => /captcha|recaptcha|hcaptcha/i.test(src)).length;
    return {
      tokenLength,
      frameCount
    };
  });

  return {
    selector,
    tokenLength: state.tokenLength,
    frameCount: state.frameCount
  };
}

export async function clickAshbySubmitButton(page: Page): Promise<{ label: string | null; attempts: SubmitAttempt[] }> {
  const attempts: SubmitAttempt[] = [];
  for (const selector of ASHBY_SUBMIT_SELECTORS) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      attempts.push({ selector, label: selector, clicked: false });
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      ((await button.getAttribute('aria-label')) || '').trim() ||
      selector;
    await button.click().catch(() => undefined);
    await page.waitForTimeout(1300);
    attempts.push({ selector, label, clicked: true });
    return { label, attempts };
  }
  return { label: null, attempts };
}

export async function monitorAshbySubmissionState(
  page: Page,
  notes: string[]
): Promise<'submitted' | 'captcha_pending' | 'timeout'> {
  let retriedWithToken = false;
  for (let attempt = 0; attempt < 45; attempt += 1) {
    const state = await page.evaluate(() => {
      const text = (document.body?.innerText || '').slice(0, 8000).toLowerCase();
      const tokenField = document.querySelector(
        'textarea[name="g-recaptcha-response"], input[name="g-recaptcha-response"], textarea#g-recaptcha-response-100000'
      ) as HTMLTextAreaElement | HTMLInputElement | null;
      const tokenLength = (tokenField?.value || '').trim().length;
      const captchaFrames = Array.from(document.querySelectorAll('iframe'))
        .map((frame) => frame.getAttribute('src') || '')
        .filter((src) => /captcha|recaptcha|hcaptcha/i.test(src));
      const submitted =
        /application submitted|thank you for applying|your application has been submitted|we have received your application|thanks for applying/.test(
          text
        ) || /\/application\/submitted|\/submitted(?:$|[/?#])/i.test(window.location.href);
      return {
        submitted,
        tokenLength,
        captchaFrameCount: captchaFrames.length
      };
    });

    if (state.submitted) {
      return 'submitted';
    }

    if (!retriedWithToken && state.tokenLength > 0) {
      retriedWithToken = true;
      notes.push(`Ashby reCAPTCHA token detected (length ${state.tokenLength}); retrying submit once.`);
      await clickAshbySubmitButton(page);
    }

    if (state.captchaFrameCount > 0 && attempt >= 5) {
      return 'captcha_pending';
    }

    await page.waitForTimeout(900);
  }
  return 'timeout';
}

export function normalizeLeverApplyUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const path = parsed.pathname.replace(/\/+$/, '');
    if (/\/apply$/i.test(path)) {
      parsed.pathname = path;
      return parsed.toString();
    }

    const host = parsed.hostname.toLowerCase();
    const segments = path.split('/').filter(Boolean);
    const isLeverHost = host.includes('jobs.lever.co') || host.endsWith('lever.co');

    // Keep company listing/search pages untouched; they are not directly submittable.
    if (isLeverHost && segments.length <= 1) {
      return parsed.toString();
    }

    parsed.pathname = `${path || ''}/apply`;
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    const base = url.replace(/\/+$/, '');
    if (/\/apply$/i.test(base)) {
      return base;
    }
    return `${base}/apply`;
  }
}

export async function dismissLeverCookieBanner(page: Page): Promise<string[]> {
  const dismissed: string[] = [];
  const selectors = [
    'button:has-text("Dismiss")',
    'button:has-text("Got it")',
    'button:has-text("Accept")',
    '.cc-dismiss'
  ];
  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('aria-label')) || '').trim() ||
      selector;
    await button.click().catch(() => undefined);
    dismissed.push(label);
    await page.waitForTimeout(300);
  }
  return dismissed;
}

async function hasLeverApplyForm(page: Page): Promise<boolean> {
  const selectors = [
    'form#application-form',
    'form[action*="/apply"]',
    '#resume-upload-input',
    'input[type="file"][name="resume"]',
    'input[type="file"]',
    '[data-qa="btn-submit"]',
    '#btn-submit'
  ];
  return hasVisibleCandidate(page, selectors);
}

export async function ensureLeverApplyForm(
  page: Page,
  applyUrl: string,
  notes: string[],
  sourceUrl: string
): Promise<boolean> {
  if (await hasLeverApplyForm(page)) {
    return true;
  }

  const applyLocators = [
    page.locator('a:has-text("Apply for this job")'),
    page.locator('button:has-text("Apply for this job")'),
    page.locator('a[data-qa="show-page-apply"]'),
    page.locator('a.postings-btn'),
    page.locator('button:has-text("Apply")')
  ];

  for (const locator of applyLocators) {
    try {
      if ((await locator.count()) === 0) {
        continue;
      }
      await locator.first().click();
      await page.waitForTimeout(1200);
      if (await hasLeverApplyForm(page)) {
        return true;
      }
    } catch {
      continue;
    }
  }

  const openedFromListing = await clickApplyFromListingPage(page, 'lever', sourceUrl, notes);
  if (openedFromListing && (await hasLeverApplyForm(page))) {
    return true;
  }

  const current = page.url();
  if (!/\/apply(?:$|[/?#])/i.test(current)) {
    await page.goto(applyUrl, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    });
    await page.waitForTimeout(1000);
  }

  if (!(await hasLeverApplyForm(page))) {
    notes.push('Lever adapter could not detect an application form after apply-page fallback.');
    return false;
  }
  return true;
}

export async function detectLeverCaptcha(page: Page): Promise<string | null> {
  for (const selector of LEVER_CAPTCHA_SELECTORS) {
    const node = page.locator(selector).first();
    if ((await node.count()) === 0) {
      continue;
    }
    if (await node.isVisible().catch(() => false)) {
      return selector;
    }
  }
  return null;
}

async function setLeverTextValue(page: Page, selector: string, value: string): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }
  const fields = page.locator(selector);
  const count = Math.min(await fields.count(), 6);
  for (let index = 0; index < count; index += 1) {
    const field = fields.nth(index);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }
    await field
      .evaluate((element, next) => {
        const input = element as HTMLInputElement | HTMLTextAreaElement;
        input.focus();
        const proto =
          input instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
        if (setter) {
          setter.call(input, next ?? '');
        } else {
          input.value = next ?? '';
        }
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new Event('change', { bubbles: true }));
        input.dispatchEvent(new Event('blur', { bubbles: true }));
      },
      value)
      .catch(() => undefined);
    return true;
  }
  return false;
}

async function setLeverNamedTextValue(page: Page, name: string, value: string): Promise<boolean> {
  const escaped = JSON.stringify(name);
  return setLeverTextValue(page, `input[name=${escaped}], textarea[name=${escaped}]`, value);
}

async function setLeverSelectValue(page: Page, name: string, value: string): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }
  const escaped = JSON.stringify(name);
  const selects = page.locator(`select[name=${escaped}]`);
  const count = Math.min(await selects.count(), 4);
  for (let index = 0; index < count; index += 1) {
    const field = selects.nth(index);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }
    const selected = await field
      .selectOption({ label: value })
      .then(() => true)
      .catch(async () => field.selectOption({ value }).then(() => true).catch(() => false));
    if (selected) {
      return true;
    }
  }
  return false;
}

async function setLeverRadioValue(page: Page, name: string, value: string): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }
  const escapedName = JSON.stringify(name);
  const escapedValue = JSON.stringify(value);
  const direct = page.locator(
    `input[type="radio"][name=${escapedName}][value=${escapedValue}]`
  );
  if ((await direct.count()) > 0 && (await direct.first().isVisible()) && (await direct.first().isEnabled())) {
    await direct.first().click().catch(() => undefined);
    return true;
  }

  const radios = page.locator(`input[type="radio"][name=${escapedName}]`);
  const count = Math.min(await radios.count(), 16);
  const normalizedTarget = normalizeFieldText(value);
  const yesNoCandidates: Array<{ index: number; text: string }> = [];
  let bestIndex = -1;
  let bestScore = 0;
  for (let index = 0; index < count; index += 1) {
    const item = radios.nth(index);
    if (!(await item.isVisible()) || !(await item.isEnabled())) {
      continue;
    }
    const candidateValue = cleanQuestionLabel((await item.getAttribute('value')) || '');
    const optionLabel = await extractOptionLabel(item, candidateValue);
    const combined = `${optionLabel} ${candidateValue}`.trim();
    yesNoCandidates.push({ index, text: combined });
    const score = Math.max(scoreOptionMatch(value, optionLabel).score, scoreOptionMatch(value, candidateValue).score);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }

  if (bestIndex >= 0 && bestScore >= 0.45) {
    await radios.nth(bestIndex).click().catch(() => undefined);
    return true;
  }

  if (count >= 2 && (normalizedTarget === 'yes' || normalizedTarget === 'no')) {
    const keyword = normalizedTarget === 'yes' ? /\byes\b|true|authorized|eligible/ : /\bno\b|false|not/;
    const lexical = yesNoCandidates.find((candidate) => keyword.test(normalizeFieldText(candidate.text)));
    if (lexical) {
      await radios.nth(lexical.index).click().catch(() => undefined);
      return true;
    }
    const fallbackIndex = normalizedTarget === 'yes' ? 0 : 1;
    if (fallbackIndex < count) {
      await radios.nth(fallbackIndex).click().catch(() => undefined);
      return true;
    }
  }

  if (normalizedTarget === 'yes' || normalizedTarget === 'no') {
    const clicked = await page
      .evaluate(
        (payload: { name: string; target: 'yes' | 'no' }) => {
          const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();
          const isVisible = (node: Element): node is HTMLElement => {
            if (!(node instanceof HTMLElement)) {
              return false;
            }
            if (node.getClientRects().length === 0) {
              return false;
            }
            const style = window.getComputedStyle(node);
            return style.visibility !== 'hidden' && style.display !== 'none';
          };

          const all = Array.from(document.querySelectorAll(`input[type="radio"][name="${CSS.escape(payload.name)}"]`)) as HTMLInputElement[];
          const radios = all.filter((radio) => isVisible(radio) && !radio.disabled);
          if (radios.length === 0) {
            return false;
          }

          const bySemantics = radios.find((radio) => {
            const value = normalize(radio.value || '');
            const label = normalize(radio.closest('label')?.textContent || '');
            return value === payload.target || new RegExp(`\\b${payload.target}\\b`).test(label);
          });
          const ordinal = radios[payload.target === 'yes' ? 0 : Math.min(1, radios.length - 1)] || radios[0];
          const node = bySemantics || ordinal;
          node.click();
          node.dispatchEvent(new Event('input', { bubbles: true }));
          node.dispatchEvent(new Event('change', { bubbles: true }));
          return node.checked;
        },
        { name, target: normalizedTarget as 'yes' | 'no' }
      )
      .catch(() => false);
    if (clicked) {
      return true;
    }
  }
  return false;
}

async function setLeverRadioByQuestionPrompt(page: Page, questionPrompt: string, value: string): Promise<boolean> {
  const normalizedPrompt = normalizeFieldText(questionPrompt.split('|').pop() || questionPrompt);
  const normalizedValue = normalizeFieldText(value);
  if (!normalizedPrompt || (normalizedValue !== 'yes' && normalizedValue !== 'no')) {
    return false;
  }

  return page
    .evaluate(
      (payload: { prompt: string; target: 'yes' | 'no' }) => {
        const normalize = (input: string): string => input.replace(/\s+/g, ' ').trim().toLowerCase();
        const isVisible = (node: Element | null): node is HTMLElement => {
          if (!node || !(node instanceof HTMLElement)) {
            return false;
          }
          if (node.getClientRects().length === 0) {
            return false;
          }
          const style = window.getComputedStyle(node);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };

        const groups = Array.from(document.querySelectorAll('.application-question, .custom-question'));
        const group = groups.find((node) => {
          const heading = normalize(
            (node.querySelector('.application-label .text')?.textContent ||
              node.querySelector('.application-label')?.textContent ||
              '') as string
          );
          return heading.includes(payload.prompt);
        });
        if (!group) {
          return false;
        }

        const radios = Array.from(group.querySelectorAll('input[type="radio"]')).filter(
          (radio) => radio instanceof HTMLInputElement && !radio.disabled && isVisible(radio)
        ) as HTMLInputElement[];
        if (radios.length === 0) {
          return false;
        }

        const lexical = radios.find((radio) => {
          const radioValue = normalize(radio.value || '');
          const labelText = normalize(radio.closest('label')?.textContent || '');
          return radioValue === payload.target || new RegExp(`\\b${payload.target}\\b`).test(labelText);
        });
        const ordinal = radios[payload.target === 'yes' ? 0 : Math.min(1, radios.length - 1)] || radios[0];
        const chosen = lexical || ordinal;
        chosen.click();
        chosen.dispatchEvent(new Event('input', { bubbles: true }));
        chosen.dispatchEvent(new Event('change', { bubbles: true }));
        return chosen.checked;
      },
      { prompt: normalizedPrompt, target: normalizedValue as 'yes' | 'no' }
    )
    .catch(() => false);
}

async function setLeverCheckboxValues(page: Page, name: string, values: string[]): Promise<boolean> {
  if (values.length === 0) {
    return false;
  }
  const escapedName = JSON.stringify(name);
  const selected = new Set(values.map((value) => normalizeFieldText(value)));
  const boxes = page.locator(`input[type="checkbox"][name=${escapedName}]`);
  const count = Math.min(await boxes.count(), 24);
  if (count === 0) {
    return false;
  }

  for (let index = 0; index < count; index += 1) {
    const item = boxes.nth(index);
    if (!(await item.isVisible()) || !(await item.isEnabled())) {
      continue;
    }
    const optionLabel = await extractOptionLabel(item, cleanQuestionLabel((await item.getAttribute('value')) || ''));
    const shouldSelect = selected.has(normalizeFieldText(optionLabel));
    const checked =
      ((await item.getAttribute('checked')) !== null) || ((await item.getAttribute('aria-checked')) === 'true');
    if (shouldSelect && !checked) {
      await item.click().catch(() => undefined);
    } else if (!shouldSelect && checked) {
      await item.click().catch(() => undefined);
    }
  }
  return true;
}

async function setLeverLocation(page: Page, value: string): Promise<{ ok: boolean; reason?: string }> {
  const target = value.trim();
  if (!target) {
    return { ok: false, reason: 'missing-value' };
  }

  const input = page.locator('input.location-input, #location-input, input[name="location"]').first();
  if ((await input.count()) === 0 || !(await input.isVisible().catch(() => false)) || !(await input.isEnabled().catch(() => false))) {
    return { ok: false, reason: 'missing-input' };
  }

  await input.click().catch(() => undefined);
  await input.fill('').catch(() => undefined);
  await input.fill(target).catch(() => undefined);
  await page.waitForTimeout(650);
  await input
    .evaluate((node) => {
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      node.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    })
    .catch(() => undefined);
  await page.waitForTimeout(120);

  const options = page.locator('.dropdown-location');
  const optionCount = Math.min(await options.count().catch(() => 0), 16);
  if (optionCount > 0) {
    let bestIndex = 0;
    let bestScore = 0;
    for (let index = 0; index < optionCount; index += 1) {
      const option = options.nth(index);
      if (!(await option.isVisible().catch(() => false))) {
        continue;
      }
      const optionLabel = cleanQuestionLabel((await option.textContent().catch(() => '')) || '');
      const score = scoreOptionMatch(target, optionLabel).score;
      if (score > bestScore) {
        bestScore = score;
        bestIndex = index;
      }
    }
    await options.nth(bestIndex).click().catch(() => undefined);
    await page.waitForTimeout(120);
  }

  const postClickState = await page.evaluate(() => {
    const locationInput = document.querySelector('input.location-input, #location-input, input[name="location"]') as
      | HTMLInputElement
      | null;
    const selectedLocation = document.querySelector('#selected-location, input[name="selectedLocation"]') as
      | HTMLInputElement
      | null;
    return {
      inputValue: (locationInput?.value || '').trim(),
      selectedLocationValue: (selectedLocation?.value || '').trim()
    };
  });

  if (postClickState.inputValue && postClickState.selectedLocationValue) {
    return { ok: true };
  }

  return page.evaluate(async (fallbackTarget) => {
    const input = document.querySelector('input.location-input, #location-input, input[name="location"]') as
      | HTMLInputElement
      | null;
    if (!input) {
      return { ok: false, reason: 'missing-input' };
    }

    const hidden = document.querySelector('#selected-location, input[name="selectedLocation"]') as HTMLInputElement | null;
    const captchaValue =
      (document.querySelector('#hcaptchaResponseInput, input[name="h-captcha-response"]') as HTMLInputElement | null)?.value || '';

    try {
      const response = await fetch(`/searchLocations?text=${encodeURIComponent(fallbackTarget)}&hcaptchaResponse=${encodeURIComponent(captchaValue)}`, {
        credentials: 'same-origin'
      });
      if (!response.ok) {
        return { ok: false, reason: `search-failed-${response.status}` };
      }
      const results = (await response.json()) as Array<{ name?: string }>;
      if (!Array.isArray(results) || results.length === 0) {
        return { ok: false, reason: 'no-results' };
      }
      const normalizedTarget = fallbackTarget.trim().toLowerCase();
      const chosen = results.find((item) => (item?.name || '').trim().toLowerCase() === normalizedTarget) || results[0];
      const selectedName = chosen?.name || fallbackTarget;
      input.value = selectedName;
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      if (hidden) {
        hidden.value = JSON.stringify(chosen);
        hidden.dispatchEvent(new Event('input', { bubbles: true }));
        hidden.dispatchEvent(new Event('change', { bubbles: true }));
      }
      const container = document.querySelector('.dropdown-container') as HTMLElement | null;
      if (container) {
        container.style.display = 'none';
      }
      const resultsNode = document.querySelector('.dropdown-results');
      if (resultsNode) {
        resultsNode.innerHTML = '';
      }
      return { ok: true };
    } catch (error) {
      return {
        ok: false,
        reason: String(error instanceof Error ? error.message : error || 'location-error')
      };
    }
  }, target);
}

function bestLeverOptionValue(field: LeverQuestionField, resolvedLabel: string): string {
  const exact = field.options.find(
    (option) => normalizeFieldText(option.label) === normalizeFieldText(resolvedLabel)
  );
  if (exact?.value) {
    return exact.value;
  }
  const contains = field.options.find((option) =>
    normalizeFieldText(option.label).includes(normalizeFieldText(resolvedLabel))
  );
  if (contains?.value) {
    return contains.value;
  }
  return resolvedLabel;
}

export async function fillLeverStandardFields(input: {
  page: Page;
  profile: Profile;
  filledFields: string[];
  notes: string[];
}): Promise<void> {
  const location = input.profile.personal.location?.trim();
  const filled = async (key: string, action: Promise<boolean>): Promise<void> => {
    if (await action) {
      if (!input.filledFields.includes(key)) {
        input.filledFields.push(key);
      }
    }
  };

  await filled('name', setLeverTextValue(input.page, 'input[name="name"]', input.profile.personal.fullName));
  await filled('email', setLeverTextValue(input.page, 'input[name="email"]', input.profile.personal.email));
  await filled('phone', setLeverTextValue(input.page, 'input[name="phone"]', input.profile.personal.phone));
  await filled(
    'currentCompany',
    setLeverTextValue(input.page, 'input[name="org"]', input.profile.professional.currentCompany || '')
  );
  await filled(
    'linkedinUrl',
    setLeverTextValue(input.page, 'input[name="urls[LinkedIn]"]', input.profile.personal.linkedinUrl || '')
  );
  await filled(
    'githubUrl',
    setLeverTextValue(input.page, 'input[name="urls[GitHub]"]', input.profile.personal.githubUrl || '')
  );
  await filled(
    'portfolioUrl',
    setLeverTextValue(input.page, 'input[name="urls[Portfolio]"]', input.profile.personal.portfolioUrl || '')
  );
  await filled(
    'otherUrl',
    setLeverTextValue(
      input.page,
      'input[name="urls[Other]"]',
      input.profile.personal.portfolioUrl || input.profile.personal.linkedinUrl || ''
    )
  );
  await filled(
    'comments',
    setLeverTextValue(input.page, 'textarea[name="comments"]', input.profile.professional.summary || '')
  );
  await filled(
    'eeoDisabilitySignature',
    setLeverTextValue(input.page, 'input[name="eeo[disabilitySignature]"]', input.profile.personal.fullName || '')
  );
  await filled(
    'eeoDisabilitySignatureDate',
    setLeverTextValue(input.page, 'input[name="eeo[disabilitySignatureDate]"]', currentUsDate())
  );

  if (location) {
    const locationResult = await setLeverLocation(input.page, location);
    if (locationResult.ok) {
      if (!input.filledFields.includes('location')) {
        input.filledFields.push('location');
      }
    } else {
      input.notes.push(`Lever location autocomplete fallback failed (${locationResult.reason || 'unknown'}).`);
      await filled('location', setLeverTextValue(input.page, 'input[name="location"]', location));
    }
  }
}

export async function uploadLeverResume(page: Page, resumePath?: string): Promise<string | null> {
  if (!resumePath) {
    return null;
  }
  const waitForLeverResumeReady = async (timeoutMs = 9000): Promise<void> => {
    const start = Date.now();
    while (Date.now() - start < timeoutMs) {
      const status = await page
        .evaluate(() => {
          const hidden = (document.querySelector('input[name="resumeStorageId"]') as HTMLInputElement | null)?.value?.trim() || '';
          const primaryInput =
            (document.querySelector(
              'input[name="resume"][type="file"], input[type="file"][name*="resume" i], #resume-upload-input'
            ) as HTMLInputElement | null) || null;
          const fileValue = primaryInput?.value?.trim() || '';
          const text = (document.body?.innerText || '').slice(0, 8000).toLowerCase();
          const hasSuccessCopy = /resume uploaded|upload complete|attached resume|resume attached/.test(text);
          const hasActiveUploadCopy = /uploading|parsing resume|processing resume/.test(text);
          return {
            hidden,
            fileValue,
            hasSuccessCopy,
            hasActiveUploadCopy
          };
        })
        .catch(() => ({
          hidden: '',
          fileValue: '',
          hasSuccessCopy: false,
          hasActiveUploadCopy: false
        }));
      if (status.hidden) {
        return;
      }
      if (status.fileValue && (status.hasSuccessCopy || !status.hasActiveUploadCopy)) {
        return;
      }
      await page.waitForTimeout(250);
    }
  };

  const selectors = ['#resume-upload-input', 'input[type="file"][name="resume"]', 'input[type="file"]'];
  for (const selector of selectors) {
    const input = page.locator(selector).first();
    if ((await input.count()) === 0 || !(await input.isVisible())) {
      continue;
    }
    await input.setInputFiles(resumePath);
    await waitForLeverResumeReady().catch(() => undefined);
    await page.waitForTimeout(500);
    return selector;
  }
  return null;
}

async function extractLeverQuestionFields(page: Page): Promise<LeverQuestionField[]> {
  const extracted = await page.evaluate(() => {
    const out: LeverQuestionField[] = [];
    const form =
      document.querySelector('form#application-form') ||
      document.querySelector('form[action*="/apply"]') ||
      document.querySelector('form');
    if (!form) {
      return out;
    }

    const normalize = (value: string | null | undefined): string => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!element || !(element instanceof HTMLElement)) {
        return false;
      }
      if (element.getClientRects().length === 0) {
        return false;
      }
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const isLowSignal = (value: string): boolean => {
      const normalized = normalize(value).toLowerCase();
      if (!normalized || normalized.length < 2) {
        return true;
      }
      if (/^(yes|no|true|false|n\/a|na|none|other|unknown)$/.test(normalized)) {
        return true;
      }
      if (/^(yes|no)[,\s]/.test(normalized)) {
        return true;
      }
      if (/^cards\[[^\]]+\]\[field\d+\]$/.test(normalized)) {
        return true;
      }
      if (/^(type your response|your response|response|enter your response|type here|write your response)$/.test(normalized)) {
        return true;
      }
      const keywordSignal =
        /preferred|pronunciation|pronounce|call you|authorization|sponsorship|worked|experience|relocat|degree|university|school|location|name|email|phone|linkedin|github|portfolio|gender|race|ethnicity|veteran|disability|language|salary|compensation|company|internship|availability|graduation/.test(
          normalized
        );
      if (!keywordSignal && normalized.split(/\s+/).length <= 2) {
        return true;
      }
      return false;
    };
    const mergePrompt = (primary: string, secondary: string): string => {
      const a = normalize(primary);
      const b = normalize(secondary);
      if (!a) {
        return b;
      }
      if (!b) {
        return a;
      }
      const lowerA = a.toLowerCase();
      const lowerB = b.toLowerCase();
      if (lowerA.includes(lowerB)) {
        return a;
      }
      if (lowerB.includes(lowerA)) {
        return b;
      }
      return `${a} | ${b}`;
    };
    const describedByText = (element: HTMLElement): string => {
      const describedBy = normalize(element.getAttribute('aria-describedby'));
      if (!describedBy) {
        return '';
      }
      return describedBy
        .split(/\s+/)
        .map((id) => normalize(document.getElementById(id)?.textContent))
        .filter((text) => text.length > 0 && text.length <= 160)
        .join(' | ');
    };
    const labelledByText = (element: HTMLElement): string => {
      const labelledBy = normalize(element.getAttribute('aria-labelledby'));
      if (!labelledBy) {
        return '';
      }
      return labelledBy
        .split(/\s+/)
        .map((id) => normalize(document.getElementById(id)?.textContent))
        .filter((text) => text.length > 0 && text.length <= 160)
        .join(' | ');
    };
    const promptFromNearbySiblings = (element: HTMLElement): string => {
      let cursor: HTMLElement | null = element;
      for (let depth = 0; depth < 6 && cursor; depth += 1) {
        const prev = cursor.previousElementSibling as HTMLElement | null;
        if (prev) {
          const lines = (prev.innerText || prev.textContent || '')
            .split('\n')
            .map((line) => normalize(line))
            .filter(Boolean)
            .filter((line) => line.length <= 160)
            .filter((line) => !isLowSignal(line))
            .filter((line) => !/privacy notice|cookie policy|jobs powered by|lever logo/i.test(line));
          if (lines.length > 0) {
            return lines[0];
          }
        }
        cursor = cursor.parentElement;
      }
      return '';
    };
    const promptFromContainer = (element: HTMLElement): string => {
      const container = element.closest(
        '.application-question, .custom-question, .application-field, .question, [id*="card"], [class*="card"], [data-qa*="card"]'
      ) as HTMLElement | null;
      if (!container) {
        return '';
      }
      const lines = (container.innerText || container.textContent || '')
        .split('\n')
        .map((line) => normalize(line))
        .filter(Boolean)
        .filter((line) => line.length <= 160)
        .filter((line) => !isLowSignal(line))
        .filter((line) => !/^(select|choose)(\s*\.\.\.)?$/i.test(line))
        .filter((line) => !/privacy notice|cookie policy|jobs powered by|lever logo/i.test(line));
      if (lines.length === 0) {
        return '';
      }
      const preferred = lines.find((line) =>
        /preferred name|name pronunciation|how do you pronounce|what would you like us to call you|call you|\?|language skill|legally authorized|sponsorship|graduation|university|how did you hear/.test(
          line.toLowerCase()
        )
      );
      return preferred || lines[0];
    };
    const labelFor = (element: HTMLElement): string => {
      let prompt = '';
      const aria = normalize(element.getAttribute('aria-label'));
      if (aria && !isLowSignal(aria)) {
        prompt = mergePrompt(prompt, aria);
      }
      const labels = element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement || element instanceof HTMLSelectElement
        ? Array.from(element.labels || [])
        : [];
      const direct = labels
        .map((label) => normalize(label.textContent))
        .find((text) => text.length > 0 && !isLowSignal(text));
      if (direct) {
        prompt = mergePrompt(prompt, direct);
      }
      const wrap = element.closest(
        '.application-question, .custom-question, .application-field, .question'
      ) as HTMLElement | null;
      if (wrap) {
        const headingSelectors = ['.application-label .text', 'legend', 'h3', 'h4', '.application-label', '.custom-question-title'];
        for (const selector of headingSelectors) {
          const text = normalize(wrap.querySelector(selector)?.textContent);
          if (text && !isLowSignal(text)) {
            prompt = mergePrompt(prompt, text);
            break;
          }
        }
      }
      const parentLabel = normalize(element.closest('label')?.textContent);
      if (parentLabel && !isLowSignal(parentLabel) && !(element instanceof HTMLSelectElement)) {
        prompt = mergePrompt(prompt, parentLabel);
      }
      const placeholder = normalize((element as HTMLInputElement | HTMLTextAreaElement).getAttribute('placeholder'));
      if (placeholder && !isLowSignal(placeholder)) {
        prompt = mergePrompt(prompt, placeholder);
      }
      const described = describedByText(element);
      if (described && !isLowSignal(described)) {
        prompt = mergePrompt(prompt, described);
      }
      const labelled = labelledByText(element);
      if (labelled && !isLowSignal(labelled)) {
        prompt = mergePrompt(prompt, labelled);
      }
      const containerPrompt = promptFromContainer(element);
      if (containerPrompt && !isLowSignal(containerPrompt)) {
        prompt = mergePrompt(prompt, containerPrompt);
      }
      const nearbyPrompt = promptFromNearbySiblings(element);
      if (nearbyPrompt && !isLowSignal(nearbyPrompt)) {
        prompt = mergePrompt(prompt, nearbyPrompt);
      }
      if (prompt && !isLowSignal(prompt)) {
        const parts = prompt
          .split('|')
          .map((part) => normalize(part))
          .filter(Boolean);
        if (parts.length > 1) {
          const informative =
            parts.find((part) => /[\?]|preferred name|pronunciation|authorization|sponsorship|university|graduation|location|language|hear about|deadline|internship/i.test(part)) ||
            parts.find((part) => part.split(/\s+/).length >= 5);
          if (informative) {
            return informative;
          }
        }
        return prompt;
      }
      return normalize(element.getAttribute('name') || element.getAttribute('id') || '');
    };

    const controls = Array.from(form.querySelectorAll('input, textarea, select'));
    const seen = new Set<string>();

    controls.forEach((control, index) => {
      const element = control as HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;
      const tag = element.tagName.toLowerCase();
      const inputType =
        element instanceof HTMLInputElement
          ? normalize(element.getAttribute('type') || 'text').toLowerCase()
          : tag;
      if (
        element instanceof HTMLInputElement &&
        ['hidden', 'submit', 'button', 'reset'].includes(inputType)
      ) {
        return;
      }
      if (!isVisible(element)) {
        return;
      }
      const name = normalize(element.getAttribute('name') || element.getAttribute('id') || `field_${index}`);
      if (!name) {
        return;
      }

      const grouped = inputType === 'radio' || inputType === 'checkbox';
      const key = grouped ? `${inputType}:${name}` : `${tag}:${name}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);

      const label = labelFor(element);
      if (!label) {
        return;
      }

      if (tag === 'select') {
        const select = element as HTMLSelectElement;
        const options = Array.from(select.options)
          .map((option) => ({
            value: normalize(option.value),
            label: normalize(option.textContent || option.value)
          }))
          .filter((option) => option.label && !/select|choose|please select/i.test(option.label))
          .slice(0, 40);
        out.push({
          key,
          name,
          label,
          htmlType: 'select',
          required: select.required,
          options
        });
        return;
      }

      if (inputType === 'radio' || inputType === 'checkbox') {
        const groupNodes = controls.filter((candidate) => {
          const node = candidate as HTMLInputElement;
          return (
            node instanceof HTMLInputElement &&
            normalize(node.getAttribute('type') || '').toLowerCase() === inputType &&
            normalize(node.getAttribute('name') || node.getAttribute('id') || '') === name
          );
        }) as HTMLInputElement[];
        if (groupNodes.length === 0) {
          return;
        }

        const visibleGroupNodes = groupNodes.filter((node) => isVisible(node));
        if (visibleGroupNodes.length === 0) {
          return;
        }

        const firstNode = visibleGroupNodes[0];
        const fieldset = firstNode.closest('fieldset');
        const legend = normalize(fieldset?.querySelector('legend')?.textContent);
        let groupLabel = legend && !isLowSignal(legend) ? legend : '';
        if (!groupLabel) {
          const wrap = firstNode.closest(
            '.application-question, .custom-question, .application-field, .question'
          ) as HTMLElement | null;
          if (wrap) {
            const headingSelectors = ['legend', 'h3', 'h4', '.application-label', '.custom-question-title'];
            for (const selector of headingSelectors) {
              const text = normalize(wrap.querySelector(selector)?.textContent);
              if (text && !isLowSignal(text)) {
                groupLabel = text;
                break;
              }
            }
          }
        }
        if (!groupLabel) {
          groupLabel = labelFor(firstNode);
        }
        if (!groupLabel || isLowSignal(groupLabel)) {
          return;
        }

        const options = visibleGroupNodes
          .map((candidate) => {
            const node = candidate as HTMLInputElement;
            const nodeLabels = Array.from(node.labels || [])
              .map((labelNode) => normalize(labelNode.textContent))
              .find((text) => text.length > 0);
            return {
              value: normalize(node.value || ''),
              label: nodeLabels || normalize(node.getAttribute('aria-label')) || normalize(node.value || '')
            };
          })
          .filter((option) => option.label)
          .slice(0, 50);
        const groupRequired = groupNodes.some((node) => node.required);
        out.push({
          key,
          name,
          label: groupLabel,
          htmlType: inputType,
          required: groupRequired,
          options
        });
        return;
      }

      out.push({
        key,
        name,
        label,
        htmlType: inputType === 'textarea' ? 'textarea' : 'text',
        required:
          element instanceof HTMLInputElement || element instanceof HTMLTextAreaElement
            ? Boolean(element.required)
            : false,
        options: []
      });
    });

    return out;
  });

  return extracted.filter((field) => field.label.length > 0 && field.name.length > 0);
}

export async function answerLeverCustomQuestions(input: {
  page: Page;
  jobRecord: JobRecord;
  profile: Profile;
  persistence: AnswerPersistenceContext;
  existingAnswers: AnswerEntry[];
}): Promise<AnswerEntry[]> {
  const fields = await extractLeverQuestionFields(input.page);
  const entries: AnswerEntry[] = [];

  for (const field of fields) {
    if (shouldSkipContactField(field.label)) {
      continue;
    }
    if (/cover letter|upload/i.test(normalizeFieldText(field.label)) && field.htmlType === 'file') {
      continue;
    }

    const optionLabels = field.options.map((option) => option.label);
    const classifier = classifyField(field.label, field.htmlType, optionLabels);
    const questionType = inferQuestionType(
      field.label,
      field.htmlType,
      optionLabels.length > 0 ? optionLabels : undefined,
      field.htmlType === 'checkbox',
      classifier
    );
    const longAnswers = [...input.existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label: field.label,
        type: questionType,
        options: optionLabels,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers
      },
      input.jobRecord,
      input.profile
    );

    let finalDecision = {
      ...decision,
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier
    };

    if (field.htmlType === 'select') {
      const deterministic = greenhouseValueForField(field.label, classifier, input.profile);
      const proposedAnswer = sanitizeAnswerForClassifier(deterministic || decision.answer, classifier);
      const resolution = resolveOptionsFromAnswer(proposedAnswer, optionLabels, false);
      let picks = resolution.picks;
      let selectionMethod = resolution.method;
      let matchConfidence = resolution.confidence;
      if (classifier === 'demographic' && (!picks[0] || matchConfidence < 0.45)) {
        const fallback = chooseDemographicFallback(optionLabels);
        if (fallback) {
          picks = [fallback];
          selectionMethod = 'demographic_fallback';
          matchConfidence = 0.86;
        }
      }
      if (!picks[0] && /university|school|college/i.test(field.label)) {
        const schoolFallback =
          optionLabels.find((option) => /other.+school not listed|school not listed/i.test(option)) ||
          optionLabels.find((option) => /did not attend/i.test(option));
        if (schoolFallback) {
          picks = [schoolFallback];
          selectionMethod = 'school_fallback';
          matchConfidence = Math.max(matchConfidence, 0.82);
        }
      }
      let target = picks[0] || proposedAnswer;
      const selected = await setLeverSelectValue(input.page, field.name, target);
      finalDecision = {
        ...finalDecision,
        answer: target,
        action: !selected
          ? 'needs_review'
          : classifier === 'demographic' && (decision.action === 'needs_review' || matchConfidence < 0.5)
            ? 'filled'
            : decision.action,
        reason: selected ? decision.reason : `${decision.reason} | Select option not confidently matched.`,
        confidence:
          selected && classifier === 'demographic'
            ? Math.max(decision.confidence ?? 0.6, 0.86)
            : decision.confidence,
        selectionMethod: selectionMethod || decision.selectionMethod,
        matchConfidence: Math.max(decision.matchConfidence ?? 0, matchConfidence)
      };
      if (selected && deterministic) {
        finalDecision = {
          ...finalDecision,
          source: 'default',
          reason: 'Resolved from structured profile fields.',
          confidence: Math.max(finalDecision.confidence ?? 0.7, 0.92),
          action: 'filled'
        };
      }
    } else if (field.htmlType === 'radio') {
      const deterministic = greenhouseValueForField(field.label, classifier, input.profile);
      const proposedAnswer = sanitizeAnswerForClassifier(deterministic || decision.answer, classifier);
      const resolution = resolveOptionsFromAnswer(proposedAnswer, optionLabels, false);
      let picks = resolution.picks;
      let selectionMethod = resolution.method;
      let matchConfidence = resolution.confidence;
      if (classifier === 'demographic' && (!picks[0] || matchConfidence < 0.45)) {
        const fallback = chooseDemographicFallback(optionLabels);
        if (fallback) {
          picks = [fallback];
          selectionMethod = 'demographic_fallback';
          matchConfidence = 0.86;
        }
      }
      const targetLabel = picks[0] || proposedAnswer;
      const targetValue = bestLeverOptionValue(field, targetLabel);
      let selected = await setLeverRadioValue(input.page, field.name, targetValue);
      if (!selected && /^(yes|no)$/i.test(targetLabel.trim())) {
        selected = await setLeverRadioByQuestionPrompt(input.page, field.label, targetLabel);
      }
      finalDecision = {
        ...finalDecision,
        answer: targetLabel,
        action:
          selected
            ? classifier === 'demographic' && (decision.action === 'needs_review' || matchConfidence < 0.5)
              ? 'filled'
              : decision.action
            : 'needs_review',
        reason: selected ? decision.reason : `${decision.reason} | Radio option not confidently matched.`,
        confidence:
          selected && classifier === 'demographic'
            ? Math.max(decision.confidence ?? 0.6, 0.86)
            : decision.confidence,
        selectionMethod: selectionMethod || decision.selectionMethod,
        matchConfidence: Math.max(decision.matchConfidence ?? 0, matchConfidence)
      };
      if (selected && deterministic) {
        finalDecision = {
          ...finalDecision,
          source: 'default',
          reason: 'Resolved from structured profile fields.',
          confidence: Math.max(finalDecision.confidence ?? 0.7, 0.92),
          action: 'filled'
        };
      }
    } else if (field.htmlType === 'checkbox') {
      const deterministic = greenhouseValueForField(field.label, classifier, input.profile);
      const proposedAnswer = sanitizeAnswerForClassifier(deterministic || decision.answer, classifier);
      const resolution = resolveOptionsFromAnswer(proposedAnswer, optionLabels, true);
      const picks = resolution.picks.length > 0 ? resolution.picks : [];
      const targetValues = picks.map((pick) => bestLeverOptionValue(field, pick));
      const selected = await setLeverCheckboxValues(input.page, field.name, targetValues);
      finalDecision = {
        ...finalDecision,
        answer: picks.join(', ') || decision.answer,
        action: selected ? decision.action : 'needs_review',
        selectionMethod: resolution.method || decision.selectionMethod,
        matchConfidence: Math.max(decision.matchConfidence ?? 0, resolution.confidence)
      };
    } else {
      const deterministic = greenhouseValueForField(field.label, classifier, input.profile);
      const nextAnswer = sanitizeAnswerForClassifier(deterministic || decision.answer, classifier);
      const filled = await setLeverNamedTextValue(input.page, field.name, nextAnswer);
      finalDecision = {
        ...finalDecision,
        answer: nextAnswer,
        action: filled ? decision.action : 'needs_review'
      };

      const escapedName = JSON.stringify(field.name);
      const textbox = input.page.locator(`input[name=${escapedName}], textarea[name=${escapedName}]`).first();
      if ((await textbox.count()) > 0 && (await textbox.isVisible().catch(() => false))) {
        const textOptionResolution = await maybeSelectTextboxOption(
          input.page,
          textbox,
          field.label,
          finalDecision.answer,
          classifier
        );
        if (textOptionResolution?.picks[0]) {
          finalDecision = {
            ...finalDecision,
            answer: textOptionResolution.picks[0],
            selectionMethod: textOptionResolution.method || finalDecision.selectionMethod,
            matchConfidence: Math.max(finalDecision.matchConfidence ?? 0, textOptionResolution.confidence),
            action:
              classifier === 'demographic' &&
              (finalDecision.action === 'needs_review' || textOptionResolution.confidence < 0.5)
                ? 'filled'
                : finalDecision.action,
            confidence:
              classifier === 'demographic'
                ? Math.max(finalDecision.confidence ?? 0.6, 0.86)
                : finalDecision.confidence
          };
        }
      }
    }

    await persistQuestionAnswer(input.persistence, input.jobRecord.id, field.label, finalDecision, optionLabels);
    entries.push({
      question: field.label,
      answer: finalDecision.answer,
      type: finalDecision.type,
      source: finalDecision.source,
      confidence: finalDecision.confidence,
      reason: finalDecision.reason,
      action: finalDecision.action,
      fieldClassifier: finalDecision.fieldClassifier,
      selectionMethod: finalDecision.selectionMethod,
      matchConfidence: finalDecision.matchConfidence
    });
  }

  return entries;
}

export async function collectLeverMissingRequiredFields(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const output: string[] = [];
    const seen = new Set<string>();
    const normalize = (value: string | null | undefined): string => (value || '').replace(/\s+/g, ' ').trim();
    const isVisible = (element: Element | null): element is HTMLElement => {
      if (!element || !(element instanceof HTMLElement)) {
        return false;
      }
      if (element.getClientRects().length === 0) {
        return false;
      }
      const style = window.getComputedStyle(element);
      return style.visibility !== 'hidden' && style.display !== 'none';
    };
    const push = (value: string): void => {
      const clean = normalize(value);
      if (!clean || seen.has(clean)) {
        return;
      }
      seen.add(clean);
      output.push(clean);
    };
    const labelFor = (element: HTMLElement): string => {
      const aria = normalize(element.getAttribute('aria-label'));
      if (aria) {
        return aria;
      }
      const labels =
        element instanceof HTMLInputElement ||
        element instanceof HTMLTextAreaElement ||
        element instanceof HTMLSelectElement
          ? Array.from(element.labels || [])
          : [];
      const text = labels
        .map((label) => normalize(label.textContent))
        .find((item) => item.length > 0);
      if (text) {
        return text;
      }
      const wrap = normalize(
        element
          .closest('.application-question, .custom-question, .application-field, .question')
          ?.querySelector('label, legend, h3, h4, .application-label, .custom-question-title')
          ?.textContent
      );
      if (wrap) {
        return wrap;
      }
      return normalize(element.getAttribute('name') || element.getAttribute('id') || 'required field');
    };

    const required = Array.from(
      document.querySelectorAll('input[required], textarea[required], select[required]')
    );
    for (const node of required) {
      if (!isVisible(node)) {
        continue;
      }
      if (node instanceof HTMLInputElement) {
        const type = (node.getAttribute('type') || 'text').toLowerCase();
        if (['hidden', 'submit', 'button', 'reset'].includes(type)) {
          continue;
        }
        if (type === 'radio') {
          const group = Array.from(
            document.querySelectorAll(`input[type="radio"][name="${CSS.escape(node.name)}"]`)
          ) as HTMLInputElement[];
          const checked = group.some((radio) => radio.checked);
          if (!checked) {
            push(labelFor(node));
          }
          continue;
        }
        if (type === 'checkbox') {
          if (!node.checked) {
            push(labelFor(node));
          }
          continue;
        }
        if (!normalize(node.value)) {
          push(labelFor(node));
        }
        continue;
      }
      if (node instanceof HTMLSelectElement) {
        const value = normalize(node.value);
        const selectedText = normalize(node.selectedOptions[0]?.textContent || '');
        if (!value || /select|choose|please select/i.test(selectedText)) {
          push(labelFor(node));
        }
        continue;
      }
      if (node instanceof HTMLTextAreaElement && !normalize(node.value)) {
        push(labelFor(node));
      }
    }
    return output.slice(0, 24);
  });
}

export async function clickLeverSubmitButton(page: Page): Promise<{ label: string | null; attempts: SubmitAttempt[] }> {
  const selectors = [
    '#btn-submit',
    '[data-qa="btn-submit"]',
    'button[type="submit"]',
    'input[type="submit"]',
    'button:has-text("Submit your application")',
    'button:has-text("Submit Application")',
    'button:has-text("Submit")'
  ];
  const attempts: SubmitAttempt[] = [];
  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      attempts.push({ selector, label: selector, clicked: false });
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      ((await button.getAttribute('aria-label')) || '').trim() ||
      selector;
    await button.click().catch(() => undefined);
    await page.waitForTimeout(1500);
    attempts.push({ selector, label, clicked: true });
    return { label, attempts };
  }
  return { label: null, attempts };
}

export async function detectLeverSubmission(page: Page): Promise<boolean> {
  return page.evaluate(() => {
    const text = (document.body?.innerText || '').slice(0, 6000).toLowerCase();
    const url = window.location.href.toLowerCase();
    return (
      /application submitted|thank you|we have received your application|thanks for applying|submission received/.test(
        text
      ) || /confirmation|submitted/.test(url)
    );
  });
}

async function maybeAutoLoginWorkday(
  page: Page,
  options: WorkdayLoginOptions,
  profile: Profile,
  notes: string[],
  authStageTransitions: string[]
): Promise<{ blocked: boolean; reasonCode?: string }> {
  const detectStage = async (): Promise<WorkdayAuthStage> => {
    const loginVisible = await hasVisibleCandidate(page, [
      'input[type="password"]',
      'input[name*="username" i]',
      'input[name*="email" i]',
      'button:has-text("Sign In")'
    ]);
    if (loginVisible) {
      return 'auth_login';
    }

    const signupVisible = await hasVisibleCandidate(page, [
      'button:has-text("Create Account")',
      'button:has-text("Create account")',
      'button:has-text("Register")',
      'button:has-text("Sign up")',
      'a:has-text("Create Account")',
      'a:has-text("Create account")'
    ]);
    if (signupVisible) {
      return 'auth_signup';
    }

    const appVisible = await hasVisibleCandidate(page, [
      '[data-automation-id="jobApplication"]',
      'button:has-text("Save and Continue")',
      'button:has-text("Review")'
    ]);
    if (appVisible) {
      return 'authenticated';
    }

    return 'unknown';
  };

  const completeLogin = async (): Promise<boolean> => {
    if (!options.allowCredentialEntry) {
      notes.push('Workday login wall detected but credential entry is disabled.');
      return false;
    }

    const email = (options.email || profile.workday.email || profile.personal.email || '').trim();
    const password = (options.password || profile.workday.password || '').trim();
    if (!email || !password) {
      notes.push('Workday login wall detected but profile credentials are missing.');
      return false;
    }

    const emailFilled = await fillFirstVisibleInput(
      page,
      [
        'input[name*="username" i]',
        'input[id*="username" i]',
        'input[name*="email" i]',
        'input[id*="email" i]'
      ],
      email
    );

    const passwordFilled = await fillFirstVisibleInput(
      page,
      ['input[type="password"]', 'input[name*="password" i]', 'input[id*="password" i]'],
      password
    );

    if (!emailFilled || !passwordFilled) {
      notes.push('Workday login form fields were not fully detected.');
      return false;
    }

    const submitButton = page
      .locator('button[type="submit"], input[type="submit"], button:has-text("Sign In"), button:has-text("Sign in")')
      .first();
    if ((await submitButton.count()) > 0 && (await submitButton.isVisible())) {
      await submitButton.click();
      await page.waitForTimeout(1500);
      notes.push('Submitted Workday login form with profile credentials.');
      return true;
    }
    notes.push('Workday login fields were filled, but no submit button was found.');
    return false;
  };

  const completeSignup = async (): Promise<boolean> => {
    if (!options.allowAccountCreation) {
      notes.push('Workday account-creation wall detected but account creation is disabled.');
      return false;
    }

    const email = (options.email || profile.workday.email || profile.personal.email || '').trim();
    const password = (options.password || profile.workday.password || '').trim();
    const fullName = profile.personal.fullName || '';
    const first = firstName(fullName) || 'Candidate';
    const last = lastName(fullName) || 'User';
    const phone = profile.personal.phone || '';

    await fillFirstVisibleInput(
      page,
      ['input[name*="first" i]', 'input[id*="first" i]', 'input[aria-label*="first name" i]'],
      first
    );
    await fillFirstVisibleInput(
      page,
      ['input[name*="last" i]', 'input[id*="last" i]', 'input[aria-label*="last name" i]'],
      last
    );
    await fillFirstVisibleInput(
      page,
      ['input[name*="email" i]', 'input[id*="email" i]', 'input[aria-label*="email" i]'],
      email
    );
    await fillFirstVisibleInput(
      page,
      [
        'input[name*="password" i]:not([name*="confirm" i])',
        'input[id*="password" i]:not([id*="confirm" i])',
        'input[type="password"]'
      ],
      password
    );
    await fillFirstVisibleInput(
      page,
      [
        'input[name*="confirm" i][name*="password" i]',
        'input[id*="confirm" i][id*="password" i]',
        'input[aria-label*="confirm password" i]'
      ],
      password
    );
    if (phone) {
      await fillFirstVisibleInput(
        page,
        ['input[name*="phone" i]', 'input[id*="phone" i]', 'input[aria-label*="phone" i]'],
        phone
      );
    }

    const createButton = page
      .locator(
        'button:has-text("Create Account"), button:has-text("Create account"), button:has-text("Register"), button:has-text("Sign up"), button[type="submit"], input[type="submit"]'
      )
      .first();
    if ((await createButton.count()) > 0 && (await createButton.isVisible())) {
      await createButton.click();
      await page.waitForTimeout(1800);
      notes.push('Submitted Workday account-creation form with profile data.');
      return true;
    }

    notes.push('Workday account-creation fields were filled, but no create-account submit button was found.');
    return false;
  };

  for (let attempt = 0; attempt < 4; attempt += 1) {
    const stage = await detectStage();
    authStageTransitions.push(stage);

    if (stage === 'authenticated' || stage === 'unknown') {
      return { blocked: false };
    }
    if (stage === 'auth_login') {
      const ok = await completeLogin();
      if (!ok) {
        return {
          blocked: true,
          reasonCode: 'WORKDAY_LOGIN_REQUIRED'
        };
      }
      continue;
    }
    if (stage === 'auth_signup') {
      const ok = await completeSignup();
      if (!ok) {
        return {
          blocked: true,
          reasonCode: 'WORKDAY_SIGNUP_REQUIRED'
        };
      }
      continue;
    }
  }

  return {
    blocked: true,
    reasonCode: 'WORKDAY_AUTH_FAILED'
  };
}

async function answerAtsTextInputs(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  existingAnswers: AnswerEntry[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];
  const fields = page.locator(
    'input[type="text"], input[type="number"], textarea, input:not([type]), input[type="tel"], input[type="url"]'
  );
  const count = Math.min(await fields.count(), 30);
  for (let index = 0; index < count; index += 1) {
    const field = fields.nth(index);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }
    const existing = await field.inputValue().catch(() => '');
    if (existing.trim()) {
      continue;
    }
    if (jobRecord.platform === 'greenhouse' && (await isGreenhouseReactSelectInput(field))) {
      continue;
    }
    if (
      jobRecord.platform === 'greenhouse' &&
      /select__input|react-select/i.test((await field.getAttribute('class')) || '')
    ) {
      continue;
    }

    const fallbackLabel = cleanQuestionLabel(
      (await field.getAttribute('aria-label')) ||
        (await field.getAttribute('placeholder')) ||
        (await field.getAttribute('name')) ||
        (await field.getAttribute('id')) ||
        ''
    );
    const label = await extractFieldLabel(field, fallbackLabel);
    if (!label || shouldSkipContactField(label)) {
      continue;
    }

    const inputType = await field.getAttribute('type');
    const placeholder = cleanQuestionLabel((await field.getAttribute('placeholder')) || '');
    const classifier = classifyField(label, inputType);
    const questionType = inferQuestionType(label, inputType, undefined, false, classifier);
    const longAnswers = [...existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label,
        type: questionType,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers
      },
      jobRecord,
      profile
    );

    const deterministicDate = resolveDeterministicDateAnswer({
      label,
      fallbackLabel,
      placeholder,
      inputType,
      profile
    });
    const deterministic = greenhouseValueForField(label, classifier, profile);
    const preferredAnswer = deterministicDate || deterministic || decision.answer;
    const greenhouseFallback =
      jobRecord.platform === 'greenhouse'
        ? greenhouseShortAnswerFallback(label, questionType, profile)
        : '';
    const shouldUseGreenhouseFallback =
      Boolean(greenhouseFallback) &&
      (decision.action === 'needs_review' ||
        preferredAnswer.trim().length === 0 ||
        (questionType === 'free_text_short' && preferredAnswer.trim().length < 20));

    const normalizedAnswer = deterministicDate
      ? preferredAnswer.trim()
      : sanitizeAnswerForClassifier(shouldUseGreenhouseFallback ? greenhouseFallback : preferredAnswer, classifier);
    let finalDecision = {
      ...decision,
      answer: normalizedAnswer,
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier
    };
    if (deterministicDate) {
      finalDecision = {
        ...finalDecision,
        source: 'default',
        reason: 'Resolved from deterministic date mapping.',
        confidence: Math.max(finalDecision.confidence ?? 0.72, 0.92),
        action: 'filled'
      };
    } else if (deterministic) {
      finalDecision = {
        ...finalDecision,
        source: 'default',
        reason: 'Resolved from profile deterministic mapping.',
        confidence: Math.max(finalDecision.confidence ?? 0.72, 0.92),
        action: 'filled'
      };
    } else if (shouldUseGreenhouseFallback) {
      finalDecision = {
        ...finalDecision,
        source: 'default',
        reason: 'Resolved from profile summary fallback for Greenhouse short-answer prompt.',
        confidence: Math.max(finalDecision.confidence ?? 0.7, 0.84),
        action: 'filled'
      };
    }

    await field.fill('');
    await field.fill(finalDecision.answer);

    const textOptionResolution = await maybeSelectTextboxOption(
      page,
      field,
      label,
      finalDecision.answer,
      classifier
    );
    if (textOptionResolution?.picks[0]) {
      finalDecision = {
        ...finalDecision,
        answer: textOptionResolution.picks[0],
        selectionMethod: textOptionResolution.method || finalDecision.selectionMethod,
        matchConfidence: Math.max(finalDecision.matchConfidence ?? 0, textOptionResolution.confidence),
        action:
          classifier === 'demographic' &&
          (finalDecision.action === 'needs_review' || textOptionResolution.confidence < 0.5)
            ? 'filled'
            : finalDecision.action,
        confidence:
          classifier === 'demographic'
            ? Math.max(finalDecision.confidence ?? 0.6, 0.86)
            : finalDecision.confidence
      };
    }

    await persistQuestionAnswer(persistence, jobRecord.id, label, finalDecision);
    entries.push({
      question: label,
      answer: finalDecision.answer,
      type: finalDecision.type,
      source: finalDecision.source,
      confidence: finalDecision.confidence,
      reason: finalDecision.reason,
      action: finalDecision.action,
      fieldClassifier: finalDecision.fieldClassifier,
      selectionMethod: finalDecision.selectionMethod,
      matchConfidence: finalDecision.matchConfidence
    });
  }
  return entries;
}

function latestAnswersByQuestion(entries: AnswerEntry[]): AnswerEntry[] {
  const index = new Map<string, AnswerEntry>();
  for (const entry of entries) {
    const key = canonicalFieldKey(entry.question || '');
    if (!key) {
      continue;
    }
    index.set(key, entry);
  }
  return [...index.values()];
}

async function answerAtsSelectInputs(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  existingAnswers: AnswerEntry[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];
  const selects = page.locator('select');
  const count = Math.min(await selects.count(), 16);
  for (let index = 0; index < count; index += 1) {
    const field = selects.nth(index);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }
    const fallbackLabel = cleanQuestionLabel(
      (await field.getAttribute('aria-label')) ||
        (await field.getAttribute('name')) ||
        (await field.getAttribute('id')) ||
        `select_${index}`
    );
    const label = await extractFieldLabel(field, fallbackLabel);
    if (shouldSkipContactField(label)) {
      continue;
    }

    const optionsLocator = field.locator('option');
    const optionsCount = Math.min(await optionsLocator.count(), 30);
    const options: string[] = [];
    for (let optionIndex = 0; optionIndex < optionsCount; optionIndex += 1) {
      const optionText = ((await optionsLocator.nth(optionIndex).textContent()) || '').trim();
      if (optionText && !/select|choose|please select/i.test(optionText)) {
        options.push(optionText);
      }
    }
    if (options.length === 0) {
      continue;
    }

    const isMulti = (await field.getAttribute('multiple')) !== null;
    const classifier = classifyField(label, null, options);
    const questionType = inferQuestionType(label, null, options, isMulti, classifier);
    const longAnswers = [...existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label,
        type: questionType,
        options,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers
      },
      jobRecord,
      profile
    );

    const resolution = resolveOptionsFromAnswer(decision.answer, options, isMulti);
    let picks = resolution.picks;
    let selectionMethod = resolution.method;
    let matchConfidence = resolution.confidence;
    if (classifier === 'demographic' && (!picks[0] || matchConfidence < 0.45)) {
      const fallback = chooseDemographicFallback(options);
      if (fallback) {
        picks = [fallback];
        selectionMethod = 'demographic_fallback';
        matchConfidence = 0.86;
      }
    }
    let selected = false;
    if (picks.length > 0) {
      selected = await field
        .selectOption(picks.map((pick) => ({ label: pick })))
        .then(() => true)
        .catch(async () =>
          field
            .selectOption(picks.map((pick) => ({ value: pick })))
            .then(() => true)
            .catch(() => false)
        );
    }
    if (!selected) {
      // Intentionally avoid selecting the first option as an implicit fallback.
    }

    const finalDecision = {
      ...decision,
      answer: picks.join(', ') || decision.answer,
      action:
        classifier === 'demographic' && (decision.action === 'needs_review' || matchConfidence < 0.5)
          ? 'filled'
          : decision.action,
      confidence:
        classifier === 'demographic'
          ? Math.max(decision.confidence ?? 0.6, 0.86)
          : decision.confidence,
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier,
      selectionMethod: selectionMethod || decision.selectionMethod,
      matchConfidence: Math.max(decision.matchConfidence ?? 0, matchConfidence)
    };

    await persistQuestionAnswer(persistence, jobRecord.id, label, finalDecision, options);
    entries.push({
      question: label,
      answer: finalDecision.answer,
      type: finalDecision.type,
      source: finalDecision.source,
      confidence: finalDecision.confidence,
      reason: finalDecision.reason,
      action: finalDecision.action,
      fieldClassifier: finalDecision.fieldClassifier,
      selectionMethod: finalDecision.selectionMethod,
      matchConfidence: finalDecision.matchConfidence
    });
  }
  return entries;
}

async function answerAtsRadiosAndCheckboxes(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  existingAnswers: AnswerEntry[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];
  const inputs = page.locator('input[type="radio"], input[type="checkbox"]');
  const count = Math.min(await inputs.count(), 50);
  const groups = new Map<
    string,
    {
      label: string;
      options: string[];
      type: 'radio' | 'checkbox';
    }
  >();

  for (let index = 0; index < count; index += 1) {
    const input = inputs.nth(index);
    if (!(await input.isVisible()) || !(await input.isEnabled())) {
      continue;
    }

    const inputType = ((await input.getAttribute('type')) || 'radio').toLowerCase();
    const name = (await input.getAttribute('name')) || `${inputType}_${index}`;
    const fallbackLabel = cleanQuestionLabel((await input.getAttribute('aria-label')) || name);
    const label = await extractFieldLabel(input, fallbackLabel);
    if (!label || shouldSkipContactField(label)) {
      continue;
    }
    const optionFallback = cleanQuestionLabel(
      (await input.getAttribute('value')) || (await input.getAttribute('aria-label')) || ''
    );
    const option = await extractOptionLabel(input, optionFallback);
    const key = `${inputType}:${name}`;
    if (!groups.has(key)) {
      groups.set(key, {
        label,
        options: [],
        type: inputType === 'checkbox' ? 'checkbox' : 'radio'
      });
    }
    if (option) {
      groups.get(key)?.options.push(option);
    }
  }

  for (const [key, group] of groups.entries()) {
    const options = [...new Set(group.options)];
    if (options.length === 0) {
      continue;
    }
    const classifier = classifyField(group.label, null, options);
    const answerType =
      group.type === 'checkbox'
        ? 'multi_select'
        : inferQuestionType(group.label, null, options, false, classifier);
    const longAnswers = [...existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label: group.label,
        type: answerType,
        options,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers
      },
      jobRecord,
      profile
    );

    const resolution = resolveOptionsFromAnswer(decision.answer, options, group.type === 'checkbox');
    let targetPicks = resolution.picks;
    let selectionMethod = resolution.method;
    let matchConfidence = resolution.confidence;
    if (classifier === 'demographic' && (!targetPicks[0] || matchConfidence < 0.45)) {
      const fallback = chooseDemographicFallback(options);
      if (fallback) {
        targetPicks = [fallback];
        selectionMethod = 'demographic_fallback';
        matchConfidence = 0.86;
      }
    }

    let radioClicked = false;
    if (group.type === 'radio') {
      const name = key.replace(/^radio:/, '');
      const targetValue = targetPicks[0] || decision.answer;
      const target = page
        .locator(`input[type="radio"][name="${name}"][value="${targetValue}"]`)
        .first();
      if ((await target.count()) > 0 && (await target.isVisible()) && (await target.isEnabled())) {
        await target.click();
        radioClicked = true;
      } else {
        const radios = page.locator(`input[type="radio"][name="${name}"]`);
        const total = Math.min(await radios.count(), 24);
        let bestIdx = -1;
        let bestScore = 0;
        for (let idx = 0; idx < total; idx += 1) {
          const item = radios.nth(idx);
          if (!(await item.isVisible()) || !(await item.isEnabled())) {
            continue;
          }
          const candidateValue = cleanQuestionLabel((await item.getAttribute('value')) || '');
          const candidateOption = await extractOptionLabel(item, candidateValue);
          const score = Math.max(
            scoreOptionMatch(targetValue, candidateOption).score,
            scoreOptionMatch(targetValue, candidateValue).score
          );
          if (score > bestScore) {
            bestScore = score;
            bestIdx = idx;
          }
        }
        if (bestIdx >= 0 && bestScore >= 0.45) {
          await radios.nth(bestIdx).click().catch(() => undefined);
          radioClicked = true;
        }
      }
    } else {
      const name = key.replace(/^checkbox:/, '');
      const picks = targetPicks;
      const selected = new Set(picks.map((item) => normalizeFieldText(item)));
      const checkboxes = page.locator(`input[type="checkbox"][name="${name}"]`);
      const checkboxCount = Math.min(await checkboxes.count(), 20);
      for (let idx = 0; idx < checkboxCount; idx += 1) {
        const item = checkboxes.nth(idx);
        if (!(await item.isVisible()) || !(await item.isEnabled())) {
          continue;
        }
        const value = await extractOptionLabel(item, cleanQuestionLabel((await item.getAttribute('value')) || ''));
        const shouldSelect = selected.has(normalizeFieldText(value));
        const checkedAttr = await item.getAttribute('checked');
        const ariaChecked = await item.getAttribute('aria-checked');
        const checked = checkedAttr !== null || ariaChecked === 'true';
        if (shouldSelect && !checked) {
          await item.click();
        } else if (!shouldSelect && checked) {
          await item.click();
        }
      }
    }

    const finalDecision = {
      ...decision,
      answer: targetPicks.join(', ') || decision.answer,
      action:
        group.type === 'radio' && !radioClicked
          ? 'needs_review'
          : classifier === 'demographic' && (decision.action === 'needs_review' || matchConfidence < 0.5)
            ? 'filled'
            : decision.action,
      reason:
        group.type === 'radio' && !radioClicked
          ? `${decision.reason} | Radio option not confidently matched.`
          : decision.reason,
      confidence:
        classifier === 'demographic'
          ? Math.max(decision.confidence ?? 0.6, 0.86)
          : decision.confidence,
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier,
      selectionMethod: selectionMethod || decision.selectionMethod,
      matchConfidence: Math.max(decision.matchConfidence ?? 0, matchConfidence)
    };

    await persistQuestionAnswer(persistence, jobRecord.id, group.label, finalDecision, options);
    entries.push({
      question: group.label,
      answer: finalDecision.answer,
      type: finalDecision.type,
      source: finalDecision.source,
      confidence: finalDecision.confidence,
      reason: finalDecision.reason,
      action: finalDecision.action,
      fieldClassifier: finalDecision.fieldClassifier,
      selectionMethod: finalDecision.selectionMethod,
      matchConfidence: finalDecision.matchConfidence
    });
  }

  return entries;
}

export async function fillAtsApplicationStep(input: {
  page: Page;
  jobRecord: JobRecord;
  profile: Profile;
  persistence: AnswerPersistenceContext;
  resumePath?: string;
  filledFields: string[];
  questionAnswers: AnswerEntry[];
  notes: string[];
}): Promise<{ reviewRequiredAnswers: AnswerEntry[] }> {
  const fullName = input.profile.personal.fullName;
  const first = firstName(fullName);
  const last = lastName(fullName);

  if (
    await fillFirstVisibleInput(
      input.page,
      ['input[name*=firstName i]', 'input[id*=firstName i]', 'input[aria-label*="first name" i]'],
      first
    )
  ) {
    if (!input.filledFields.includes('firstName')) {
      input.filledFields.push('firstName');
    }
  }

  if (
    await fillFirstVisibleInput(
      input.page,
      ['input[name*=lastName i]', 'input[id*=lastName i]', 'input[aria-label*="last name" i]'],
      last
    )
  ) {
    if (!input.filledFields.includes('lastName')) {
      input.filledFields.push('lastName');
    }
  }

  if (
    await fillFirstVisibleInput(
      input.page,
      ['input[name*=email i]', 'input[id*=email i]', 'input[aria-label*="email" i]'],
      input.profile.personal.email
    )
  ) {
    if (!input.filledFields.includes('email')) {
      input.filledFields.push('email');
    }
  }

  if (
    await fillFirstVisibleInput(
      input.page,
      ['input[name*=phone i]', 'input[id*=phone i]', 'input[aria-label*="phone" i]'],
      input.profile.personal.phone
    )
  ) {
    if (!input.filledFields.includes('phone')) {
      input.filledFields.push('phone');
    }
  }

  const uploaded = await maybeUploadResume(input.page, input.resumePath);
  if (uploaded) {
    if (!input.filledFields.includes('resumeUpload')) {
      input.filledFields.push('resumeUpload');
      input.notes.push('Resume uploaded to first detected file input.');
    }
  } else if (input.resumePath && !input.filledFields.includes('resumeUpload')) {
    input.notes.push('No file input detected for resume upload.');
  }

  if (input.jobRecord.platform === 'greenhouse') {
    const uploadedTranscript = await maybeUploadGreenhouseTranscript(input.page, input.profile);
    if (uploadedTranscript) {
      input.notes.push('Uploaded transcript to Greenhouse supporting-document field.');
    } else if ((input.profile.documents.transcriptPath || '').trim()) {
      input.notes.push('Transcript path is set, but no Greenhouse transcript file input was found.');
    }
  }

  if (input.jobRecord.platform === 'greenhouse') {
    await primeGreenhouseRequiredFields(input.page, input.profile, input.notes);
  }

  const answeredGreenhouseReact =
    input.jobRecord.platform === 'greenhouse'
      ? await answerGreenhouseReactSelectInputs(
          input.page,
          input.jobRecord,
          input.profile,
          input.persistence,
          input.questionAnswers
        )
      : [];
  const answeredText = await answerAtsTextInputs(
    input.page,
    input.jobRecord,
    input.profile,
    input.persistence,
    [...input.questionAnswers, ...answeredGreenhouseReact]
  );
  const answeredSelect = await answerAtsSelectInputs(
    input.page,
    input.jobRecord,
    input.profile,
    input.persistence,
    [...input.questionAnswers, ...answeredGreenhouseReact, ...answeredText]
  );
  const answeredChoice = await answerAtsRadiosAndCheckboxes(
    input.page,
    input.jobRecord,
    input.profile,
    input.persistence,
    [...input.questionAnswers, ...answeredGreenhouseReact, ...answeredText, ...answeredSelect]
  );
  input.questionAnswers.push(
    ...answeredGreenhouseReact,
    ...answeredText,
    ...answeredSelect,
    ...answeredChoice
  );

  if (answeredGreenhouseReact.length + answeredText.length + answeredSelect.length + answeredChoice.length > 0) {
    input.notes.push(
      `Answered ${
        answeredGreenhouseReact.length +
        answeredText.length +
        answeredSelect.length +
        answeredChoice.length
      } ATS screening question(s) on current step.`
    );
  }

  const reviewRequiredAnswers = latestAnswersByQuestion(input.questionAnswers).filter(
    (entry) => entry.action === 'needs_review'
  );
  return { reviewRequiredAnswers };
}

export async function fillAshbyStandardFields(input: {
  page: Page;
  profile: Profile;
  filledFields: string[];
  notes: string[];
}): Promise<void> {
  const fullName = input.profile.personal.fullName.trim();
  const email = input.profile.personal.email.trim();
  const phone = input.profile.personal.phone.trim();
  const linkedIn = (input.profile.personal.linkedinUrl || '').trim();
  const location = (input.profile.personal.location || '').trim();

  const markFilled = (key: string): void => {
    if (!input.filledFields.includes(key)) {
      input.filledFields.push(key);
    }
  };

  const fullNameFilled =
    (await fillAshbyInputValue(
      input.page,
      '#_systemfield_name, input[name="_systemfield_name"], input[id$="__systemfield_name"]',
      fullName
    )) || (await fillAshbyFieldByLabel(input.page, /full name|^name$/i, fullName));
  if (fullNameFilled) {
    markFilled('firstName');
    markFilled('lastName');
  }

  const emailFilled =
    (await fillAshbyInputValue(
      input.page,
      '#_systemfield_email, input[name="_systemfield_email"], input[id$="__systemfield_email"]',
      email
    )) || (await fillAshbyFieldByLabel(input.page, /^email/i, email));
  if (emailFilled) {
    markFilled('email');
  }

  const phoneFilled =
    (await fillAshbyInputValue(
      input.page,
      '#_systemfield_phone, input[name="_systemfield_phone"], input[id$="__systemfield_phone"], input[type="tel"]',
      phone
    )) || (await fillAshbyFieldByLabel(input.page, /^phone/i, phone));
  if (phoneFilled) {
    markFilled('phone');
  }

  const linkedInFilled =
    (await fillAshbyInputValue(
      input.page,
      '#_systemfield_linkedin, input[name="_systemfield_linkedin"], input[id$="__systemfield_linkedin"]',
      linkedIn
    )) || (await fillAshbyFieldByLabel(input.page, /linkedin/i, linkedIn));
  if (linkedInFilled) {
    markFilled('linkedinUrl');
  }

  if (location) {
    const locationFilled = await setAshbyLocation(input.page, location, input.notes);
    if (locationFilled) {
      markFilled('location');
    }
  }
}

export async function applyToAshbyPortalJob(input: {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
}): Promise<LinkedInSimulationResult> {
  await launchBrowser({
    headless: input.headless,
    reuseSession: true,
    cdpEndpoint: input.cdpEndpoint
  });

  const notes: string[] = [];
  const filledFields: string[] = [];
  const questionAnswers: AnswerEntry[] = [];
  const submitAttempts: SubmitAttempt[] = [];
  const consentActions: string[] = [];
  let pageTitle = '';
  let reachedApply = false;
  let reachedReviewStep = false;
  let detectedButtons: string[] = [];
  let portalStepState: PortalStepState = 'pre_form';
  let state: LinkedInSimulationResult['state'] = 'in_progress';
  let reasonCode: string | undefined;
  const jobRecord: JobRecord = {
    id: input.job.id,
    url: input.job.url,
    platform: input.job.platform,
    title: input.job.title || 'ashby job',
    company: input.job.company || 'Unknown',
    location: input.job.location ?? null,
    score: input.job.score ?? null,
    rawJson: null,
    createdAt: new Date().toISOString()
  };

  setRunning(true);
  try {
    await withPage('ashby', async (page) => {
      const initialUrl = normalizeAshbyApplyUrl(input.job.url);
      if (initialUrl !== input.job.url) {
        notes.push(`Ashby adapter normalized posting URL to ${initialUrl}.`);
      }
      await page.goto(initialUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      await page.waitForTimeout(900);
      pageTitle = await page.title();

      consentActions.push(...(await clearConsentOverlays(page, notes)));

      let formReady = await hasAshbyApplicationForm(page);
      if (!formReady) {
        const resolved = await resolveAshbyApplyPosting(page, page.url(), input.job.title || '', notes);
        if (resolved && normalizeAshbyApplyUrl(page.url()) !== normalizeAshbyApplyUrl(resolved.applyUrl)) {
          await page.goto(resolved.applyUrl, {
            waitUntil: 'domcontentloaded',
            timeout: 30_000
          });
          await page.waitForTimeout(900);
          pageTitle = await page.title();
          consentActions.push(...(await clearConsentOverlays(page, notes)));
          notes.push(`Ashby adapter opened ${resolved.source} posting "${resolved.title}".`);
        }
        formReady = await hasAshbyApplicationForm(page);
      }

      if (!formReady && (await clickApplyEntry(page))) {
        consentActions.push(...(await clearConsentOverlays(page, notes)));
        formReady = await hasAshbyApplicationForm(page);
      }

      if (!formReady) {
        state = 'skipped';
        reasonCode = 'APPLY_ENTRY_NOT_FOUND';
        notes.push('Ashby adapter could not locate an application form on the current page.');
        detectedButtons = await detectButtons(page);
        portalStepState = await classifyPortalStepState(page, detectedButtons, false);
        return;
      }

      reachedApply = true;
      portalStepState = 'form';

      await fillAshbyStandardFields({
        page,
        profile: input.profile,
        filledFields,
        notes
      });

      const uploadedBy = await uploadAshbyResume(page, input.resumePath);
      if (uploadedBy) {
        if (!filledFields.includes('resumeUpload')) {
          filledFields.push('resumeUpload');
        }
        notes.push(`Resume uploaded via Ashby selector: ${uploadedBy}.`);
      } else if (input.resumePath) {
        notes.push('Ashby adapter could not find a resume upload field tied to the application form.');
      }

      const fillResult = await fillAtsApplicationStep({
        page,
        jobRecord,
        profile: input.profile,
        persistence: input.persistence,
        resumePath: undefined,
        filledFields,
        questionAnswers,
        notes
      });
      const reviewRequiredAnswers = fillResult.reviewRequiredAnswers;

      const missingRequired = await collectAshbyMissingRequiredFields(page);
      if (missingRequired.length > 0) {
        notes.push(`Ashby required field(s) still empty: ${missingRequired.join(' | ')}`);
      }

      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
      portalStepState = await classifyPortalStepState(page, detectedButtons, reachedApply);

      const shouldAutoSubmit =
        input.runConfig.mode !== 'review' &&
        !input.runConfig.dryRun &&
        input.runConfig.confirmNonDryRunSubmission &&
        reviewRequiredAnswers.length === 0 &&
        missingRequired.length === 0;

      if (!shouldAutoSubmit) {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        if (reviewRequiredAnswers.length > 0) {
          reasonCode = 'LOW_CONFIDENCE_ANSWERS';
        } else if (missingRequired.length > 0) {
          reasonCode = 'SUBMIT_VALIDATION_ERRORS';
        } else if (!reachedReviewStep) {
          reasonCode = 'FORM_NOT_VISIBLE';
        }
        if (detectedButtons.some((label) => /submit/i.test(label))) {
          notes.push('Ashby submit action detected and deferred to review/dry-run policy.');
        }
        return;
      }

      const preSubmitCaptcha = await detectAshbyCaptchaState(page);
      if (preSubmitCaptcha.selector && preSubmitCaptcha.tokenLength === 0 && preSubmitCaptcha.frameCount > 0) {
        notes.push('Ashby reCAPTCHA frame detected before submit; continuing and monitoring post-submit state.');
      }

      const submitResult = await clickAshbySubmitButton(page);
      submitAttempts.push(...submitResult.attempts);
      if (!submitResult.label) {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
        notes.push('Ashby adapter could not find a visible submit button.');
        return;
      }

      notes.push(`Ashby submit action clicked (${submitResult.label}) in autonomous mode.`);
      consentActions.push(...(await clearConsentOverlays(page, notes)));

      const monitored = await monitorAshbySubmissionState(page, notes);
      if (monitored === 'submitted') {
        state = 'submitted';
        reasonCode = undefined;
      } else if (monitored === 'captcha_pending') {
        state = 'waiting_review';
        reasonCode = 'CAPTCHA_DETECTED';
        notes.push('Ashby submission is waiting on CAPTCHA completion.');
      } else {
        const validationErrors = await collectValidationErrors(page);
        const missingAfterSubmit = await collectAshbyMissingRequiredFields(page);
        if (validationErrors.length > 0 || missingAfterSubmit.length > 0) {
          state = 'waiting_review';
          reasonCode = 'SUBMIT_VALIDATION_ERRORS';
          if (validationErrors.length > 0) {
            notes.push(`Ashby submit validation errors: ${validationErrors.join(' | ')}`);
          }
          if (missingAfterSubmit.length > 0) {
            notes.push(`Ashby required field(s) still missing after submit: ${missingAfterSubmit.join(' | ')}`);
          }
        } else {
          state = reachedReviewStep ? 'waiting_review' : 'in_progress';
          reasonCode = 'SUBMIT_CONFIRMATION_MISSING';
          notes.push('Ashby submit was clicked, but no confirmation marker was detected.');
        }
      }

      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
      portalStepState =
        state === 'submitted' ? 'submitted_candidate' : await classifyPortalStepState(page, detectedButtons, reachedApply);
    });
  } catch (error) {
    state = 'failed';
    reasonCode = 'AUTOMATION_ERROR';
    notes.push(error instanceof Error ? error.message : 'Unknown Ashby automation error.');
  } finally {
    setRunning(false);
  }

  return {
    success: reachedApply && state !== 'failed',
    jobId: input.job.id,
    jobUrl: input.job.url,
    runId: input.persistence.runId,
    applicationId: input.persistence.applicationId,
    pageTitle,
    reachedEasyApply: reachedApply,
    reachedReviewStep,
    portalStepState,
    authStageTransitions: [],
    state,
    reasonCode,
    resumeUsed: input.resumePath
      ? {
          id: input.resumeDescriptor?.id ?? 'resume',
          label: input.resumeDescriptor?.label ?? 'selected-resume',
          storedPath: input.resumePath,
          source: input.resumeDescriptor?.source ?? 'base'
        }
      : undefined,
    filledFields,
    questionAnswers,
    detectedButtons,
    submitAttempts,
    consentActions,
    notes
  };
}

export async function applyToLeverPortalJob(input: {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
}): Promise<LinkedInSimulationResult> {
  await launchBrowser({
    headless: input.headless,
    reuseSession: true,
    cdpEndpoint: input.cdpEndpoint
  });

  const notes: string[] = [];
  const filledFields: string[] = [];
  const questionAnswers: AnswerEntry[] = [];
  const submitAttempts: SubmitAttempt[] = [];
  const consentActions: string[] = [];
  let pageTitle = '';
  let reachedApply = false;
  let reachedReviewStep = false;
  let detectedButtons: string[] = [];
  let portalStepState: PortalStepState = 'pre_form';
  let state: LinkedInSimulationResult['state'] = 'in_progress';
  let reasonCode: string | undefined;
  const jobRecord: JobRecord = {
    id: input.job.id,
    url: input.job.url,
    platform: input.job.platform,
    title: input.job.title || 'lever job',
    company: input.job.company || 'Unknown',
    location: input.job.location ?? null,
    score: input.job.score ?? null,
    rawJson: null,
    createdAt: new Date().toISOString()
  };

  setRunning(true);
  try {
    await withPage('lever', async (page) => {
      const applyUrl = normalizeLeverApplyUrl(input.job.url);
      if (applyUrl !== input.job.url) {
        notes.push(`Lever adapter normalized apply URL to ${applyUrl}.`);
      }

      await page.goto(applyUrl, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      await page.waitForTimeout(700);
      pageTitle = await page.title();

      consentActions.push(...(await clearConsentOverlays(page, notes)));
      const cookieDismiss = await dismissLeverCookieBanner(page);
      if (cookieDismiss.length > 0) {
        consentActions.push(...cookieDismiss.map((label) => `lever_cookie:${label}`));
      }

      const formReady = await ensureLeverApplyForm(page, applyUrl, notes, input.job.url);
      if (!formReady) {
        state = 'skipped';
        reasonCode = 'APPLY_ENTRY_NOT_FOUND';
        detectedButtons = await detectButtons(page);
        portalStepState = await classifyPortalStepState(page, detectedButtons, false);
        return;
      }
      reachedApply = true;
      portalStepState = 'form';

      const captchaBeforeFill = await detectLeverCaptcha(page);
      if (captchaBeforeFill) {
        state = 'waiting_review';
        reasonCode = 'CAPTCHA_DETECTED';
        notes.push(`Lever CAPTCHA challenge detected before form fill (${captchaBeforeFill}).`);
        detectedButtons = await detectButtons(page);
        reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
        portalStepState = await classifyPortalStepState(page, detectedButtons, reachedApply);
        return;
      }

      await fillLeverStandardFields({
        page,
        profile: input.profile,
        filledFields,
        notes
      });

      const uploadedBy = await uploadLeverResume(page, input.resumePath);
      if (uploadedBy) {
        if (!filledFields.includes('resumeUpload')) {
          filledFields.push('resumeUpload');
        }
        notes.push(`Resume uploaded via Lever selector: ${uploadedBy}.`);
      } else if (input.resumePath) {
        notes.push('Lever adapter could not find a visible resume upload control.');
      }

      const leverAnswers = await answerLeverCustomQuestions({
        page,
        jobRecord,
        profile: input.profile,
        persistence: input.persistence,
        existingAnswers: questionAnswers
      });
      questionAnswers.push(...leverAnswers);
      if (leverAnswers.length > 0) {
        notes.push(`Answered ${leverAnswers.length} Lever screening question(s).`);
      }

      const reviewRequiredAnswers = questionAnswers.filter((entry) => entry.action === 'needs_review');
      if (reviewRequiredAnswers.length > 0) {
        notes.push(`${reviewRequiredAnswers.length} Lever answer(s) require review due to low confidence.`);
      }

      const lowSignalAnswers = questionAnswers.filter((entry) => isLowSignalQuestionLabel(entry.question));
      if (lowSignalAnswers.length > 0) {
        for (const entry of lowSignalAnswers) {
          entry.action = 'needs_review';
          entry.reason = `${entry.reason || 'Automated answer'} | Low-signal question label`;
        }
        notes.push(
          `Blocked autonomous submit due to ${lowSignalAnswers.length} low-signal Lever question label(s): ${lowSignalAnswers
            .map((entry) => cleanQuestionLabel(entry.question).slice(0, 60))
            .join(' | ')}`
        );
      }

      // Some required Lever fields are conditionally revealed by prior answers (e.g. EEO signature fields).
      await fillLeverStandardFields({
        page,
        profile: input.profile,
        filledFields,
        notes
      });

      const missingRequired = await collectLeverMissingRequiredFields(page);
      if (missingRequired.length > 0) {
        notes.push(`Required Lever field(s) still empty: ${missingRequired.join(' | ')}`);
      }

      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
      portalStepState = await classifyPortalStepState(page, detectedButtons, reachedApply);

      const shouldAutoSubmit =
        input.runConfig.mode !== 'review' &&
        !input.runConfig.dryRun &&
        input.runConfig.confirmNonDryRunSubmission &&
        reviewRequiredAnswers.length === 0 &&
        lowSignalAnswers.length === 0 &&
        missingRequired.length === 0;

      if (!shouldAutoSubmit) {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        if (lowSignalAnswers.length > 0) {
          reasonCode = 'LOW_SIGNAL_QUESTIONS';
        } else if (reviewRequiredAnswers.length > 0) {
          reasonCode = 'LOW_CONFIDENCE_ANSWERS';
        } else if (missingRequired.length > 0) {
          reasonCode = 'SUBMIT_VALIDATION_ERRORS';
        } else if (!reachedReviewStep) {
          reasonCode = 'FORM_NOT_VISIBLE';
        }
        if (detectedButtons.some((label) => /submit/i.test(label))) {
          notes.push('Lever submit action detected and deferred to review/dry-run policy.');
        }
        return;
      }

      const captchaPreSubmit = await detectLeverCaptcha(page);
      if (captchaPreSubmit) {
        state = 'waiting_review';
        reasonCode = 'CAPTCHA_DETECTED';
        notes.push(`Lever CAPTCHA challenge detected before submit (${captchaPreSubmit}).`);
        return;
      }

      const submitResult = await clickLeverSubmitButton(page);
      submitAttempts.push(...submitResult.attempts);
      if (!submitResult.label) {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
        notes.push('Lever adapter could not find a visible submit button.');
        return;
      }

      notes.push(`Lever submit action clicked (${submitResult.label}) in autonomous mode.`);
      await page.waitForTimeout(2000);
      consentActions.push(...(await clearConsentOverlays(page, notes)));

      const captchaAfterSubmit = await detectLeverCaptcha(page);
      if (captchaAfterSubmit) {
        state = 'waiting_review';
        reasonCode = 'CAPTCHA_DETECTED';
        notes.push(`Submit blocked by CAPTCHA challenge (${captchaAfterSubmit}).`);
        return;
      }

      const submitted = await detectLeverSubmission(page);
      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
      portalStepState = submitted
        ? 'submitted_candidate'
        : await classifyPortalStepState(page, detectedButtons, reachedApply);

      if (submitted) {
        state = 'submitted';
        reasonCode = undefined;
        notes.push('Lever confirmation content detected after submit.');
        return;
      }

      const validationErrors = await collectValidationErrors(page);
      const postSubmitMissing = await collectLeverMissingRequiredFields(page);
      if (validationErrors.length > 0 || postSubmitMissing.length > 0) {
        state = 'waiting_review';
        reasonCode = 'SUBMIT_VALIDATION_ERRORS';
        if (validationErrors.length > 0) {
          notes.push(`Submit returned validation errors: ${validationErrors.join(' | ')}`);
        }
        if (postSubmitMissing.length > 0) {
          notes.push(`Submit still has required missing fields: ${postSubmitMissing.join(' | ')}`);
        }
        return;
      }

      state = reachedReviewStep ? 'waiting_review' : 'in_progress';
      reasonCode = 'SUBMIT_CONFIRMATION_MISSING';
      notes.push('Submit clicked, but no Lever confirmation marker was detected.');
    });
  } catch (error) {
    state = 'failed';
    reasonCode = 'AUTOMATION_ERROR';
    notes.push(error instanceof Error ? error.message : 'Unknown Lever automation error.');
  } finally {
    setRunning(false);
  }

  return {
    success: reachedApply && state !== 'failed',
    jobId: input.job.id,
    jobUrl: input.job.url,
    runId: input.persistence.runId,
    applicationId: input.persistence.applicationId,
    pageTitle,
    reachedEasyApply: reachedApply,
    reachedReviewStep,
    portalStepState,
    authStageTransitions: [],
    state,
    reasonCode,
    resumeUsed: input.resumePath
      ? {
          id: input.resumeDescriptor?.id ?? 'resume',
          label: input.resumeDescriptor?.label ?? 'selected-resume',
          storedPath: input.resumePath,
          source: input.resumeDescriptor?.source ?? 'base'
        }
      : undefined,
    filledFields,
    questionAnswers,
    detectedButtons,
    submitAttempts,
    consentActions,
    notes
  };
}

export async function applyToAtsPortalJob(input: {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
  workdayLogin: WorkdayLoginOptions;
}): Promise<LinkedInSimulationResult> {
  await launchBrowser({
    headless: input.headless,
    reuseSession: true,
    cdpEndpoint: input.cdpEndpoint
  });

  const notes: string[] = [];
  const filledFields: string[] = [];
  const questionAnswers: AnswerEntry[] = [];
  let pageTitle = '';
  let reachedApply = false;
  let reachedReviewStep = false;
  let detectedButtons: string[] = [];
  let portalStepState: PortalStepState = 'pre_form';
  const submitAttempts: SubmitAttempt[] = [];
  const consentActions: string[] = [];
  const authStageTransitions: string[] = [];
  let state: LinkedInSimulationResult['state'] = 'in_progress';
  let reasonCode: string | undefined;
  const jobRecord: JobRecord = {
    id: input.job.id,
    url: input.job.url,
    platform: input.job.platform,
    title: input.job.title || `${input.job.platform} job`,
    company: input.job.company || 'Unknown',
    location: input.job.location ?? null,
    score: input.job.score ?? null,
    rawJson: null,
    createdAt: new Date().toISOString()
  };

  setRunning(true);
  try {
    await withPage(input.job.platform, async (page) => {
      await page.goto(input.job.url, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      pageTitle = await page.title();
      consentActions.push(...(await clearConsentOverlays(page, notes)));

      if (input.job.platform === 'workday') {
        const authResult = await maybeAutoLoginWorkday(
          page,
          input.workdayLogin,
          input.profile,
          notes,
          authStageTransitions
        );
        if (authResult.blocked) {
          state = 'skipped';
          reasonCode = authResult.reasonCode ?? 'WORKDAY_AUTH_FAILED';
          notes.push('Workday authentication checkpoint requires intervention before automation can continue.');
          return;
        }
        consentActions.push(...(await clearConsentOverlays(page, notes)));
      }

      reachedApply = await detectDirectApplicationContext(page, input.job.platform);
      if (reachedApply) {
        notes.push('Detected direct application page; skipping Apply entry click.');
      } else {
        reachedApply = await clickApplyEntry(page);
        if (!reachedApply) {
          reachedApply = await clickApplyFromListingPage(page, input.job.platform, input.job.url, notes);
        }
      }

      pageTitle = await page.title();
      if (!reachedApply) {
        state = 'skipped';
        reasonCode = 'APPLY_ENTRY_NOT_FOUND';
        notes.push('Apply entry point was not detected on this portal page.');
        return;
      }

      consentActions.push(...(await clearConsentOverlays(page, notes)));
      const formVisible = await ensureFormVisible(page, input.job.platform, notes);
      if (!formVisible) {
        notes.push('Form controls are not visible yet; portal may still require user interaction.');
      }

      await page.waitForTimeout(1000);
      let reviewRequiredAnswers: AnswerEntry[] = [];
      const maxStepIterations = input.job.platform === 'workday' ? 8 : 1;
      let stepAdvanced = false;
      for (let step = 0; step < maxStepIterations; step += 1) {
        const fillResult = await fillAtsApplicationStep({
          page,
          jobRecord,
          profile: input.profile,
          persistence: input.persistence,
          resumePath: input.resumePath,
          filledFields,
          questionAnswers,
          notes
        });
        reviewRequiredAnswers = fillResult.reviewRequiredAnswers;
        if (reviewRequiredAnswers.length > 0) {
          notes.push(
            `${reviewRequiredAnswers.length} ATS answer(s) are low-confidence and require review before submit.`
          );
        }

        detectedButtons = await detectButtons(page);
        reachedReviewStep = detectedButtons.some((label) =>
          /review|submit|next|continue|save and continue/i.test(label)
        );
        portalStepState = await classifyPortalStepState(page, detectedButtons, reachedApply);

        const shouldAutoSubmitForStep =
          input.runConfig.mode !== 'review' &&
          !input.runConfig.dryRun &&
          input.runConfig.confirmNonDryRunSubmission &&
          reviewRequiredAnswers.length === 0;

        const hasSubmit = detectedButtons.some((label) => isSubmitLikeLabel(label));
        const hasContinue = detectedButtons.some((label) => isContinueLikeLabel(label));
        if (
          input.job.platform === 'workday' &&
          shouldAutoSubmitForStep &&
          !hasSubmit &&
          hasContinue &&
          step < maxStepIterations - 1
        ) {
          const continueLabel = await clickContinueButton(page);
          if (continueLabel) {
            stepAdvanced = true;
            notes.push(`Advanced Workday application step via "${continueLabel}".`);
            consentActions.push(...(await clearConsentOverlays(page, notes)));
            await ensureFormVisible(page, input.job.platform, notes);
            continue;
          }
        }
        break;
      }

      if (stepAdvanced) {
        notes.push('Completed at least one Workday multi-step progression attempt.');
      }

      const shouldAutoSubmit =
        input.runConfig.mode !== 'review' &&
        !input.runConfig.dryRun &&
        input.runConfig.confirmNonDryRunSubmission &&
        reviewRequiredAnswers.length === 0;

      if (shouldAutoSubmit) {
        consentActions.push(...(await clearConsentOverlays(page, notes)));
        const submitResult = await clickSubmitButton(page);
        submitAttempts.push(...submitResult.attempts);
        const submitLabel = submitResult.label;
        if (submitLabel) {
          notes.push(`Submit action clicked (${submitLabel}) in non-dry-run autonomous mode.`);
          await page.waitForTimeout(1800);
          consentActions.push(...(await clearConsentOverlays(page, notes)));

          const postSubmitButtons = await detectButtons(page);
          const postSubmitStepState = await classifyPortalStepState(page, postSubmitButtons, reachedApply);
          const validationErrors = await collectValidationErrors(page);
          detectedButtons = postSubmitButtons;
          portalStepState = postSubmitStepState;

          if (postSubmitStepState === 'submitted_candidate' && validationErrors.length === 0) {
            state = 'submitted';
            reasonCode = undefined;
          } else if (validationErrors.length > 0) {
            notes.push(`Submit click returned validation errors: ${validationErrors.join(' | ')}`);

            const recovered = await recoverValidationErrors(page, input.profile, validationErrors);
            if (recovered.length > 0) {
              notes.push(`Validation-recovery autopopulated: ${recovered.join(' | ')}`);
              const clearedInvalid = await clearInvalidInputsForRefill(page, validationErrors);
              if (clearedInvalid.length > 0) {
                notes.push(`Cleared invalid fields for exact refill: ${clearedInvalid.join(' | ')}`);
              }
              const recoveryFill = await fillAtsApplicationStep({
                page,
                jobRecord,
                profile: input.profile,
                persistence: input.persistence,
                resumePath: input.resumePath,
                filledFields,
                questionAnswers,
                notes
              });
              if (recoveryFill.reviewRequiredAnswers.length > 0) {
                notes.push(
                  `${recoveryFill.reviewRequiredAnswers.length} ATS answer(s) remain low-confidence after validation recovery.`
                );
              }
              await page.waitForTimeout(1200);
              const retrySubmit = await clickSubmitButton(page);
              submitAttempts.push(...retrySubmit.attempts);
              if (retrySubmit.label) {
                notes.push(`Retry submit action clicked (${retrySubmit.label}) after validation recovery.`);
              }
              await page.waitForTimeout(1800);
              consentActions.push(...(await clearConsentOverlays(page, notes)));

              const retryButtons = await detectButtons(page);
              const retryStepState = await classifyPortalStepState(page, retryButtons, reachedApply);
              const retryValidationErrors = await collectValidationErrors(page);
              detectedButtons = retryButtons;
              portalStepState = retryStepState;

              if (retryStepState === 'submitted_candidate' && retryValidationErrors.length === 0) {
                state = 'submitted';
                reasonCode = undefined;
              } else {
                state = reachedReviewStep ? 'waiting_review' : 'in_progress';
                reasonCode = retryValidationErrors.length > 0 ? 'SUBMIT_VALIDATION_ERRORS' : 'SUBMIT_CONFIRMATION_MISSING';
                if (retryValidationErrors.length > 0) {
                  notes.push(
                    `Validation errors still present after recovery: ${retryValidationErrors.join(' | ')}`
                  );
                } else {
                  notes.push(
                    'Retry submit did not produce a confirmed submitted state or visible validation details.'
                  );
                }
              }
            } else {
              state = 'waiting_review';
              reasonCode = 'SUBMIT_VALIDATION_ERRORS';
              notes.push('Validation recovery did not identify actionable fields to update.');
            }
          } else {
            state = reachedReviewStep ? 'waiting_review' : 'in_progress';
            reasonCode = 'SUBMIT_CONFIRMATION_MISSING';
            notes.push(
              'Submit click did not produce a confirmed submitted state or validation details.'
            );
          }
        } else {
          const hasContinueAction = detectedButtons.some((label) => isContinueLikeLabel(label));
          const consentLikelyBlocking = await hasLikelyConsentGate(page);
          state = reachedReviewStep ? 'waiting_review' : 'in_progress';
          if (consentLikelyBlocking) {
            reasonCode = 'CONSENT_BLOCKED';
            notes.push('Autonomous submit blocked by an unresolved consent or privacy overlay.');
          } else if (hasContinueAction) {
            reasonCode = 'MULTISTEP_CONTINUE_REQUIRED';
            notes.push('Autonomous submit requires a Next/Continue step before final submit.');
          } else if (portalStepState === 'blocked') {
            reasonCode = 'FORM_NOT_VISIBLE';
            notes.push('Autonomous submit could not find actionable form controls on the current portal view.');
          } else {
            reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
            notes.push(
              'Autonomous submit was requested, but no submit button was found on the current step.'
            );
          }
        }
      } else {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        if (reviewRequiredAnswers.length > 0) {
          reasonCode = 'LOW_CONFIDENCE_ANSWERS';
        } else if (!reachedReviewStep && !formVisible) {
          reasonCode = 'FORM_NOT_VISIBLE';
        }
        if (detectedButtons.some((label) => /submit/i.test(label))) {
          notes.push('Submit action detected and deferred to review/dry-run policy.');
        } else if (detectedButtons.some((label) => /next|review|continue/i.test(label))) {
          notes.push('Reached a pre-submit step (Next/Review/Continue visible).');
        } else {
          notes.push('Could not confidently locate Next/Review/Submit actions.');
        }
      }
    });
  } catch (error) {
    state = 'failed';
    reasonCode = 'AUTOMATION_ERROR';
    notes.push(error instanceof Error ? error.message : 'Unknown automation error.');
  } finally {
    setRunning(false);
  }

  return {
    success: reachedApply && state !== 'failed',
    jobId: input.job.id,
    jobUrl: input.job.url,
    runId: input.persistence.runId,
    applicationId: input.persistence.applicationId,
    pageTitle,
    reachedEasyApply: reachedApply,
    reachedReviewStep,
    portalStepState,
    authStageTransitions,
    state,
    reasonCode,
    resumeUsed: input.resumePath
      ? {
          id: input.resumeDescriptor?.id ?? 'resume',
          label: input.resumeDescriptor?.label ?? 'selected-resume',
          storedPath: input.resumePath,
          source: input.resumeDescriptor?.source ?? 'base'
        }
      : undefined,
    filledFields,
    questionAnswers,
    detectedButtons,
    submitAttempts,
    consentActions,
    notes
  };
}

export async function applyToPortalJob(input: {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless?: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
  workdayLogin: WorkdayLoginOptions;
}): Promise<LinkedInSimulationResult> {
  if (input.job.platform === 'linkedin') {
    return applyToLinkedInPortalJob(
      input.job,
      input.profile,
      input.runConfig,
      input.resumePath,
      input.headless ?? false,
      input.cdpEndpoint,
      input.persistence,
      input.resumeDescriptor
    );
  }

  if (input.job.platform === 'lever') {
    return applyToLeverPortalJob({
      ...input,
      headless: input.headless ?? false
    });
  }

  if (input.job.platform === 'ashby') {
    return applyToAshbyPortalJob({
      ...input,
      headless: input.headless ?? false
    });
  }

  return applyToAtsPortalJob({
    ...input,
    headless: input.headless ?? false
  });
}
