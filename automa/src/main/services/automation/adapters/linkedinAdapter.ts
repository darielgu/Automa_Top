import type { Locator, Page } from 'playwright-core';
import type {
  ApplyRunConfig,
  AutomationPlatform,
  FormQuestionType,
  JobContext,
  JobRecord,
  LinkedInSimulationResult,
  Profile
} from '../../../../shared/types';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';
import { answerFormQuestion } from '../../answers/formAnswerEngine';
import { logQuestionAnswer } from '../../pipelineService';
import { isSensitiveQuestion } from '../../policy/policyService';
import { launchBrowser, setRunning, withPage } from '../automationService';

type AnswerEntry = LinkedInSimulationResult['questionAnswers'][number];

interface AnswerPersistenceContext {
  runId?: string;
  applicationId?: string;
}

interface ResumeDescriptor {
  id: string;
  label: string;
  source?: 'base' | 'tailored';
}

interface RadioOptionCandidate {
  radio: Locator;
  inputId: string;
  optionLabel: string;
  optionValue: string;
}

interface RadioGroupDescriptor {
  label: string;
  options: string[];
  candidates: RadioOptionCandidate[];
}

type LinkedInApplyCtaType = NonNullable<LinkedInSimulationResult['applyCtaType']>;
type LinkedInExternalCaptureMethod = NonNullable<LinkedInSimulationResult['externalCaptureMethod']>;

interface ApplyEntryResult {
  reachedApplyFlow: boolean;
  applyCtaType: LinkedInApplyCtaType;
  externalCaptureMethod: LinkedInExternalCaptureMethod;
  externalApplyUrl?: string;
}

interface ApplyCandidate {
  selector: string;
  type: 'easy_apply' | 'onsite_apply' | 'offsite_apply';
}

type RuntimePage = Page & {
  evaluate: <T>(fn: () => T) => Promise<T>;
  waitForEvent: (event: string, options?: { timeout?: number }) => Promise<Page>;
};

function asRuntimePage(page: Page): RuntimePage {
  return page as unknown as RuntimePage;
}

async function fillFirstVisibleInput(
  scope: LocatorScope,
  selectors: string[],
  value: string
): Promise<boolean> {
  if (!value.trim()) {
    return false;
  }

  for (const selector of selectors) {
    const locator = scope.locator(selector).first();
    if ((await locator.count()) === 0) {
      continue;
    }
    if (!(await locator.isVisible())) {
      continue;
    }

    await locator.fill('');
    await locator.fill(value);
    return true;
  }

  return false;
}

function linkedInApplyCandidates(): ApplyCandidate[] {
  return [
    { selector: 'button:has-text("Easy Apply")', type: 'easy_apply' },
    { selector: '[aria-label*="Easy Apply"]', type: 'easy_apply' },
    {
      selector: 'button.jobs-apply-button[data-job-details-jobs-unified-top-card-apply-button-loader*="easy_apply"]',
      type: 'easy_apply'
    },
    { selector: 'a:has-text("Apply on company site")', type: 'offsite_apply' },
    { selector: 'a:has-text("Apply on company website")', type: 'offsite_apply' },
    { selector: 'button:has-text("Apply on company site")', type: 'offsite_apply' },
    { selector: 'button:has-text("Apply on company website")', type: 'offsite_apply' },
    { selector: '[data-tracking-control-name*="apply-link-offsite"]', type: 'offsite_apply' },
    { selector: 'a.jobs-apply-button', type: 'offsite_apply' },
    { selector: 'button.jobs-apply-button', type: 'offsite_apply' },
    { selector: '[data-tracking-control-name*="apply-link-onsite"]', type: 'onsite_apply' },
    { selector: 'button.apply-button', type: 'onsite_apply' },
    { selector: 'button#topbar-apply', type: 'onsite_apply' },
    { selector: 'button:has-text("Apply")', type: 'onsite_apply' },
    { selector: 'a:has-text("Apply")', type: 'onsite_apply' }
  ];
}

async function isAuthGatedLinkedInPage(page: Page): Promise<boolean> {
  const authWallSelectors = [
    'button.sign-up-modal__outlet',
    '[data-tracking-control-name*="contextual-sign-in-modal"]',
    'text=/continue to join or sign in/i',
    'text=/by clicking continue to join or sign in/i',
    'button:has-text("Sign in")',
    'button:has-text("Sign in with Email")',
    'text=/new to linkedin\\?/i'
  ];

  for (const selector of authWallSelectors) {
    const locator = page.locator(selector);
    const count = await locator.count();
    if (count === 0) {
      continue;
    }
    if (selector.startsWith('text=/')) {
      return true;
    }
    if (await locator.first().isVisible()) {
      return true;
    }
  }

  return false;
}

async function hasLinkedInLoginHints(page: Page): Promise<boolean> {
  const hints = page.locator(
    'text=/sign in|log in|join now|sign in with email|continue with google|security verification|captcha/i'
  );
  return (await hints.count()) > 0;
}

async function findVisibleApplyCandidate(
  page: Page,
  type: ApplyCandidate['type']
): Promise<ApplyCandidate | null> {
  const candidates = linkedInApplyCandidates().filter((candidate) => candidate.type === type);
  for (const candidate of candidates) {
    const locator = page.locator(candidate.selector).first();
    if ((await locator.count()) === 0) {
      continue;
    }
    if (!(await locator.isVisible())) {
      continue;
    }
    return candidate;
  }
  return null;
}

async function extractCandidateExternalUrl(
  page: Page,
  candidate: ApplyCandidate
): Promise<{ url?: string; method?: LinkedInExternalCaptureMethod }> {
  const locator = page.locator(candidate.selector).first();
  const currentUrl = page.url();
  const href = (await locator.getAttribute('href')) || '';
  const formAction = (await locator.getAttribute('formaction')) || '';
  const dataApplyUrl = (await locator.getAttribute('data-apply-url')) || '';
  const onClick = (await locator.getAttribute('onclick')) || '';
  const onClickMatch = onClick.match(/https?:\/\/[^'"`\s)]+/i);

  const direct = normalizeExternalUrl(href || formAction || dataApplyUrl, currentUrl);
  if (direct) {
    return { url: direct, method: 'attribute' };
  }
  if (onClickMatch?.[0]) {
    const url = normalizeExternalUrl(onClickMatch[0], currentUrl);
    if (url) {
      return { url, method: 'onclick' };
    }
  }

  return {};
}

async function installWindowOpenCapture(page: Page): Promise<void> {
  const runtimePage = asRuntimePage(page);
  await runtimePage.evaluate(() => {
    const scoped = window as Window & {
      __automaCapturedApplyUrl?: string;
      __automaOriginalWindowOpen?: typeof window.open;
    };
    scoped.__automaCapturedApplyUrl = '';
    if (!scoped.__automaOriginalWindowOpen) {
      scoped.__automaOriginalWindowOpen = window.open.bind(window);
    }
    window.open = ((...args: Parameters<typeof window.open>) => {
      const raw = args[0];
      if (typeof raw === 'string') {
        scoped.__automaCapturedApplyUrl = raw;
      }
      return scoped.__automaOriginalWindowOpen?.(...args) ?? null;
    }) as typeof window.open;
  });
}

async function readWindowOpenCapture(page: Page): Promise<string | null> {
  const runtimePage = asRuntimePage(page);
  const captured = await runtimePage.evaluate(() => {
    const scoped = window as Window & { __automaCapturedApplyUrl?: string };
    return scoped.__automaCapturedApplyUrl || null;
  });
  if (!captured) {
    return null;
  }
  return normalizeExternalUrl(captured, page.url());
}

async function clickAndCaptureApplyOutcome(
  page: Page,
  candidate: ApplyCandidate,
  notes: string[]
): Promise<{ externalApplyUrl?: string; captureMethod: LinkedInExternalCaptureMethod }> {
  const preClickCapture = await extractCandidateExternalUrl(page, candidate);
  if (preClickCapture.url) {
    notes.push(`Captured LinkedIn external apply URL from selector ${candidate.selector}.`);
    return {
      externalApplyUrl: preClickCapture.url,
      captureMethod: preClickCapture.method ?? 'attribute'
    };
  }

  const currentUrl = page.url();
  await installWindowOpenCapture(page);
  const popupPromise = asRuntimePage(page).waitForEvent('popup', { timeout: 4_000 }).catch(() => null);
  const locator = page.locator(candidate.selector).first();
  const clickSucceeded = await locator
    .click()
    .then(() => true)
    .catch(() => false);
  if (!clickSucceeded) {
    notes.push(`Could not click LinkedIn Apply selector ${candidate.selector}.`);
    return { captureMethod: 'none' };
  }
  await page.waitForTimeout(1_000);

  const popup = await popupPromise;
  if (popup) {
    await popup.waitForTimeout(1_200);
    const popupUrl = normalizeExternalUrl(popup.url(), currentUrl);
    await popup.close().catch(() => undefined);
    if (popupUrl) {
      notes.push(`Captured LinkedIn external apply URL from popup for selector ${candidate.selector}.`);
      return {
        externalApplyUrl: popupUrl,
        captureMethod: 'popup_url'
      };
    }
  }

  const windowOpenUrl = await readWindowOpenCapture(page);
  if (windowOpenUrl) {
    notes.push(`Captured LinkedIn external apply URL via window.open for selector ${candidate.selector}.`);
    return {
      externalApplyUrl: windowOpenUrl,
      captureMethod: 'window_open'
    };
  }

  const navigated = normalizeExternalUrl(page.url(), currentUrl);
  if (navigated && page.url() !== currentUrl) {
    notes.push(`Captured LinkedIn external apply URL by navigation for selector ${candidate.selector}.`);
    return {
      externalApplyUrl: navigated,
      captureMethod: 'navigation'
    };
  }

  return { captureMethod: 'none' };
}

async function openLinkedInApplyEntry(page: Page, notes: string[]): Promise<ApplyEntryResult> {
  if ((await isAuthGatedLinkedInPage(page)) || (await hasLinkedInLoginHints(page))) {
    return {
      reachedApplyFlow: false,
      applyCtaType: 'auth_gated',
      externalCaptureMethod: 'none'
    };
  }

  const easyApply = await findVisibleApplyCandidate(page, 'easy_apply');
  if (easyApply) {
    await page.locator(easyApply.selector).first().click();
    await page.waitForTimeout(900);
    if (await isAuthGatedLinkedInPage(page)) {
      return {
        reachedApplyFlow: false,
        applyCtaType: 'auth_gated',
        externalCaptureMethod: 'none'
      };
    }
    return {
      reachedApplyFlow: true,
      applyCtaType: 'easy_apply',
      externalCaptureMethod: 'none'
    };
  }

  const offsiteApply = await findVisibleApplyCandidate(page, 'offsite_apply');
  if (offsiteApply) {
    const captured = await clickAndCaptureApplyOutcome(page, offsiteApply, notes);
    if (captured.externalApplyUrl) {
      return {
        reachedApplyFlow: false,
        applyCtaType: 'offsite_apply',
        externalCaptureMethod: captured.captureMethod,
        externalApplyUrl: captured.externalApplyUrl
      };
    }
    if (await isAuthGatedLinkedInPage(page)) {
      return {
        reachedApplyFlow: false,
        applyCtaType: 'auth_gated',
        externalCaptureMethod: captured.captureMethod
      };
    }
  }

  const onsiteApply = await findVisibleApplyCandidate(page, 'onsite_apply');
  if (onsiteApply) {
    const captured = await clickAndCaptureApplyOutcome(page, onsiteApply, notes);
    if (captured.externalApplyUrl) {
      return {
        reachedApplyFlow: false,
        applyCtaType: 'offsite_apply',
        externalCaptureMethod: captured.captureMethod,
        externalApplyUrl: captured.externalApplyUrl
      };
    }
    if (await isAuthGatedLinkedInPage(page)) {
      return {
        reachedApplyFlow: false,
        applyCtaType: 'auth_gated',
        externalCaptureMethod: captured.captureMethod
      };
    }
    return {
      reachedApplyFlow: true,
      applyCtaType: 'onsite_apply',
      externalCaptureMethod: captured.captureMethod
    };
  }

  if (await hasLinkedInLoginHints(page)) {
    return {
      reachedApplyFlow: false,
      applyCtaType: 'auth_gated',
      externalCaptureMethod: 'none'
    };
  }

  return {
    reachedApplyFlow: false,
    applyCtaType: 'not_found',
    externalCaptureMethod: 'none'
  };
}

function inferPlatformFromExternalUrl(url: string): AutomationPlatform {
  const value = url.toLowerCase();
  if (value.includes('linkedin.com')) return 'linkedin';
  if (value.includes('greenhouse')) return 'greenhouse';
  if (value.includes('ashby')) return 'ashby';
  if (value.includes('lever.co')) return 'lever';
  if (value.includes('myworkdayjobs')) return 'workday';
  return 'other';
}

function normalizeExternalUrl(raw: string, baseUrl: string): string | null {
  const candidate = raw.trim();
  if (!candidate) {
    return null;
  }

  try {
    const absolute = new URL(candidate, baseUrl);
    if (absolute.hostname.includes('linkedin.com')) {
      const redirectParam = absolute.searchParams.get('url') || absolute.searchParams.get('target');
      if (redirectParam) {
        const redirected = new URL(decodeURIComponent(redirectParam));
        return redirected.href;
      }
      return null;
    }
    return absolute.href;
  } catch {
    return null;
  }
}

async function collectLinkedInSearchCandidateUrls(
  page: Page,
  maxCandidates = 10
): Promise<string[]> {
  const links = page.locator('a[href*="/jobs/view/"]');
  const out: string[] = [];
  const seen = new Set<string>();
  const count = Math.min(await links.count(), 80);
  const limit = Math.max(1, maxCandidates);

  for (let index = 0; index < count; index += 1) {
    const href = (await links.nth(index).getAttribute('href')) || '';
    if (!href) {
      continue;
    }

    let absolute = '';
    try {
      absolute = new URL(href, 'https://www.linkedin.com').href;
    } catch {
      continue;
    }

    const normalized = absolute.split('?')[0];
    if (!normalized.includes('/jobs/view/')) {
      continue;
    }
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= limit) {
      break;
    }
  }

  return out;
}

async function openApplyEntryFromSearchResults(
  page: Page,
  notes: string[],
  originalJobUrl: string
): Promise<ApplyEntryResult | null> {
  if (!/linkedin\.com\/jobs\/search/i.test(originalJobUrl)) {
    return null;
  }

  const candidates = await collectLinkedInSearchCandidateUrls(page, 12);
  if (candidates.length === 0) {
    notes.push('LinkedIn search page had no visible /jobs/view/ candidates.');
    return null;
  }

  notes.push(`LinkedIn search fallback found ${candidates.length} candidate job links for apply discovery.`);
  for (const candidate of candidates) {
    await page.goto(candidate, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    });
    await page.waitForTimeout(1_800);
    const entry = await openLinkedInApplyEntry(page, notes);
    if (entry.reachedApplyFlow || entry.externalApplyUrl || entry.applyCtaType === 'auth_gated') {
      notes.push(`Resolved apply entry from search result: ${candidate} (${entry.applyCtaType}).`);
      return entry;
    }
  }

  notes.push('LinkedIn search fallback exhausted candidates without a usable Apply entry.');
  return null;
}

const LINKEDIN_MODAL_SELECTORS = [
  '.jobs-easy-apply-modal',
  '[role="dialog"][aria-label*="job application" i]',
  '.artdeco-modal[role="dialog"]',
  '.jobs-easy-apply-content'
];

type LocatorScope = Page | Locator;

async function resolveLinkedInApplyScope(page: Page): Promise<LocatorScope> {
  for (const selector of LINKEDIN_MODAL_SELECTORS) {
    const modal = page.locator(selector).first();
    if ((await modal.count()) === 0 || !(await modal.isVisible())) {
      continue;
    }
    return modal;
  }
  return page;
}

async function detectButtons(page: Page, scope: LocatorScope): Promise<string[]> {
  const buttons = scope.locator('button, [role="button"], input[type="button"], input[type="submit"]');
  const count = Math.min(await buttons.count(), 40);
  const labels: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const item = buttons.nth(i);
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

  return [...new Set(labels)].slice(0, 12);
}

async function clickSubmitButton(page: Page, scope: LocatorScope): Promise<string | null> {
  const selectors = [
    'button:has-text("Submit application")',
    'button:has-text("Submit Application")',
    'button:has-text("Send application")',
    'button:has-text("Send Application")',
    'button:has-text("Review your application")',
    'button:has-text("Submit")',
    'button[aria-label*="Submit"]'
  ];

  for (const selector of selectors) {
    const button = scope.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      ((await button.getAttribute('aria-label')) || '').trim() ||
      selector;
    await button.click();
    await page.waitForTimeout(1400);
    return label;
  }

  return null;
}

async function clickNextOrReviewButton(page: Page, scope: LocatorScope): Promise<string | null> {
  const selectors = [
    'button:has-text("Next")',
    'button:has-text("Continue")',
    'button:has-text("Review")',
    'button:has-text("Review your application")',
    'button:has-text("Save and continue")',
    'button:has-text("Save & continue")',
    'button[aria-label*="next" i]',
    'button[aria-label*="continue" i]',
    'button[aria-label*="review" i]'
  ];

  for (const selector of selectors) {
    const button = scope.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      ((await button.getAttribute('aria-label')) || '').trim() ||
      selector;
    await button.click();
    await page.waitForTimeout(1200);
    return label;
  }
  return null;
}

function inferQuestionType(
  label: string,
  inputType: string | null,
  options?: string[],
  multiSelect = false
): FormQuestionType {
  const normalized = label.toLowerCase();

  if (multiSelect) {
    return 'multi_select';
  }

  if (options && options.length > 0) {
    if (options.every((option) => /yes|no|true|false/i.test(option))) {
      return 'boolean';
    }
    if (/select all|multiple/i.test(normalized)) {
      return 'multi_select';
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

function cleanQuestionLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function collapseRepeatedQuestion(label: string): string {
  const normalized = cleanQuestionLabel(label);
  if (!normalized) {
    return normalized;
  }
  const words = normalized.split(' ');
  if (words.length < 6 || words.length % 2 !== 0) {
    return normalized;
  }
  const half = words.length / 2;
  const first = words.slice(0, half).join(' ');
  const second = words.slice(half).join(' ');
  if (first.toLowerCase() === second.toLowerCase()) {
    return first;
  }
  return normalized;
}

function normalizeMatchText(raw: string): string {
  return collapseRepeatedQuestion(raw).toLowerCase();
}

function splitAnswerChoices(answer: string): string[] {
  return answer
    .split(/[;,/|]/g)
    .map((item) => normalizeMatchText(item))
    .filter(Boolean);
}

function scoreMatch(answerCandidate: string, optionCandidate: string): number {
  if (!answerCandidate || !optionCandidate) {
    return 0;
  }
  if (answerCandidate === optionCandidate) {
    return 100;
  }
  if (optionCandidate.includes(answerCandidate) || answerCandidate.includes(optionCandidate)) {
    return 80;
  }

  const answerTokens = answerCandidate.split(' ').filter(Boolean);
  const optionTokens = optionCandidate.split(' ').filter(Boolean);
  if (answerTokens.length === 0 || optionTokens.length === 0) {
    return 0;
  }

  let overlap = 0;
  for (const token of answerTokens) {
    if (optionTokens.includes(token)) {
      overlap += 1;
    }
  }
  if (overlap === 0) {
    return 0;
  }
  return Math.floor((overlap / Math.max(answerTokens.length, optionTokens.length)) * 60);
}

async function selectBestDropdownOption(input: {
  field: Locator;
  fieldLabel: string;
  decisionAnswer: string;
  notes: string[];
}): Promise<boolean> {
  const optionsLocator = input.field.locator('option');
  const optionCount = Math.min(await optionsLocator.count(), 40);
  if (optionCount === 0) {
    return false;
  }

  type OptionMeta = {
    index: number;
    text: string;
    value: string;
    normalizedText: string;
    normalizedValue: string;
    placeholderLike: boolean;
  };

  const allOptions: OptionMeta[] = [];
  for (let index = 0; index < optionCount; index += 1) {
    const option = optionsLocator.nth(index);
    const text = cleanQuestionLabel((await option.textContent()) || '');
    const value = cleanQuestionLabel((await option.getAttribute('value')) || '');
    const normalizedText = normalizeMatchText(text);
    const normalizedValue = normalizeMatchText(value);
    const placeholderLike =
      !normalizedText ||
      /select|choose|please|pick one|--/.test(normalizedText) ||
      normalizedValue === '';
    allOptions.push({
      index,
      text,
      value,
      normalizedText,
      normalizedValue,
      placeholderLike
    });
  }

  const selectable = allOptions.filter((option) => !option.placeholderLike);
  const candidates = selectable.length > 0 ? selectable : allOptions;
  if (candidates.length === 0) {
    return false;
  }

  const requested = splitAnswerChoices(input.decisionAnswer);
  if (requested.length === 0) {
    requested.push(normalizeMatchText(input.decisionAnswer));
  }

  let best = candidates[0];
  let bestScore = -1;
  for (const option of candidates) {
    const optionNeedles = [option.normalizedText, option.normalizedValue].filter(Boolean);
    let score = 0;
    for (const answer of requested) {
      for (const needle of optionNeedles) {
        score = Math.max(score, scoreMatch(answer, needle));
      }
    }
    if (score > bestScore) {
      bestScore = score;
      best = option;
    }
  }

  const attempts: Array<() => Promise<void>> = [];
  if (best.value) {
    attempts.push(() => input.field.selectOption({ value: best.value }));
  }
  if (best.text) {
    attempts.push(() => input.field.selectOption({ label: best.text }));
  }
  attempts.push(() => input.field.selectOption({ index: best.index }));

  for (const attempt of attempts) {
    try {
      await attempt();
      return true;
    } catch {
      continue;
    }
  }

  input.notes.push(
    `Dropdown answer could not be applied for "${input.fieldLabel}" (answer: "${input.decisionAnswer}").`
  );
  return false;
}

async function clickBestRadioOption(input: {
  scope: LocatorScope;
  groupName: string;
  decisionAnswer: string;
  questionLabel: string;
  notes: string[];
}): Promise<boolean> {
  const radios = input.scope.locator(`input[type="radio"][name="${input.groupName}"]`);
  const count = Math.min(await radios.count(), 20);
  if (count === 0) {
    return false;
  }

  const requested = splitAnswerChoices(input.decisionAnswer);
  if (requested.length === 0) {
    requested.push(normalizeMatchText(input.decisionAnswer));
  }

  let bestIndex = -1;
  let bestScore = -1;
  let fallbackIndex = -1;

  for (let index = 0; index < count; index += 1) {
    const radio = radios.nth(index);
    if (!(await radio.isVisible()) || !(await radio.isEnabled())) {
      continue;
    }
    if (fallbackIndex === -1) {
      fallbackIndex = index;
    }

    const value = cleanQuestionLabel((await radio.getAttribute('value')) || '');
    const aria = cleanQuestionLabel((await radio.getAttribute('aria-label')) || '');
    const id = (await radio.getAttribute('id')) || '';
    const labelText = id
      ? cleanQuestionLabel((await input.scope.locator(`label[for="${id}"]`).first().textContent()) || '')
      : '';
    const optionNeedles = [normalizeMatchText(value), normalizeMatchText(aria), normalizeMatchText(labelText)]
      .filter(Boolean);

    let score = 0;
    for (const answer of requested) {
      for (const needle of optionNeedles) {
        score = Math.max(score, scoreMatch(answer, needle));
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }

  const targetIndex = bestIndex >= 0 ? bestIndex : fallbackIndex;
  if (targetIndex < 0) {
    return false;
  }

  try {
    await radios.nth(targetIndex).click();
    return true;
  } catch {
    input.notes.push(
      `Radio answer could not be applied for "${input.questionLabel}" (answer: "${input.decisionAnswer}").`
    );
    return false;
  }
}

async function extractRadioMetadata(
  radio: Locator,
  scope: LocatorScope,
  fallbackName: string
): Promise<{ groupName: string; questionLabel: string; optionLabel: string; optionValue: string }> {
  const readText = async (locator: Locator): Promise<string> => {
    if ((await locator.count()) === 0) {
      return '';
    }
    const first = locator.first();
    const text = await first.textContent().catch(() => '');
    return cleanQuestionLabel(text || '');
  };

  const groupName = cleanQuestionLabel((await radio.getAttribute('name')) || fallbackName) || fallbackName;
  const id = cleanQuestionLabel((await radio.getAttribute('id')) || '');
  const optionValue = cleanQuestionLabel(
    (await radio.getAttribute('value')) || (await radio.getAttribute('aria-label')) || ''
  );

  const fieldsetLegend = await readText(radio.locator('xpath=ancestor::fieldset[1]//legend[1]'));
  const sectionLabel = await readText(
    radio.locator(
      'xpath=ancestor::*[@data-test-form-element or contains(@class,"jobs-easy-apply-form-element")][1]//*[self::label or self::h2 or self::h3 or self::legend][1]'
    )
  );
  const ariaGroupLabel = cleanQuestionLabel((await radio.getAttribute('aria-label')) || '');

  const optionFromAncestorLabel = await readText(radio.locator('xpath=ancestor::label[1]'));
  const optionFromSiblingLabel =
    (await readText(radio.locator('xpath=following-sibling::label[1]'))) ||
    (await readText(radio.locator('xpath=preceding-sibling::label[1]')));

  let optionFromForLabel = '';
  if (id) {
    const escapedId = id.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
    optionFromForLabel = await readText(scope.locator(`label[for="${escapedId}"]`));
  }

  const optionLabel = optionFromAncestorLabel || optionFromSiblingLabel || optionFromForLabel || optionValue;
  const questionCandidates = [fieldsetLegend, sectionLabel, ariaGroupLabel, groupName];
  const questionLabel =
    questionCandidates.find(
      (candidate) =>
        Boolean(candidate) &&
        !/^(yes|no|true|false)$/i.test(candidate) &&
        candidate.toLowerCase() !== optionLabel.toLowerCase()
    ) || groupName;

  return {
    groupName: collapseRepeatedQuestion(groupName) || fallbackName,
    questionLabel: collapseRepeatedQuestion(questionLabel),
    optionLabel: collapseRepeatedQuestion(optionLabel),
    optionValue: cleanQuestionLabel(optionValue)
  };
}

function shouldSkipContactField(label: string): boolean {
  return /first name|last name|email|phone|city|location/i.test(label);
}

function isLowSignalRadioLabel(label: string): boolean {
  const normalized = normalizeMatchText(label);
  return (
    /^radio(?:[_\s-])?\d+$/.test(normalized) ||
    normalized.includes('urn li jobs applyform') ||
    normalized.includes('text entity list form component') ||
    normalized.includes('easyapplyformelement')
  );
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

async function answerTextInputs(
  scope: LocatorScope,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const textInputs = scope.locator('input[type="text"], input[type="number"], textarea');
  const count = Math.min(await textInputs.count(), 20);
  for (let i = 0; i < count; i += 1) {
    const field = textInputs.nth(i);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }

    const existingValue = await field.inputValue();
    if (existingValue.trim()) {
      continue;
    }

    const label = cleanQuestionLabel(
      (await field.getAttribute('aria-label')) ||
        (await field.getAttribute('placeholder')) ||
        (await field.getAttribute('name')) ||
        (await field.getAttribute('id')) ||
        ''
    );

    if (!label || shouldSkipContactField(label)) {
      continue;
    }

    const inputType = await field.getAttribute('type');
    const questionType = inferQuestionType(label, inputType);
    const decision = await answerFormQuestion(
      {
        label,
        type: questionType
      },
      jobRecord,
      profile
    );

    await field.fill('');
    await field.fill(decision.answer);
    await persistQuestionAnswer(persistence, jobRecord.id, label, decision);
    entries.push({
      question: label,
      answer: decision.answer,
      type: decision.type,
      source: decision.source,
      confidence: decision.confidence,
      reason: decision.reason,
      action: decision.action,
      fieldClassifier: decision.fieldClassifier,
      selectionMethod: decision.selectionMethod,
      matchConfidence: decision.matchConfidence
    });
  }

  return entries;
}

async function answerSelectInputs(
  scope: LocatorScope,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  notes: string[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const selects = scope.locator('select');
  const count = Math.min(await selects.count(), 10);
  for (let i = 0; i < count; i += 1) {
    const field = selects.nth(i);
    if (!(await field.isVisible()) || !(await field.isEnabled())) {
      continue;
    }

    const label = cleanQuestionLabel(
      (await field.getAttribute('aria-label')) ||
        (await field.getAttribute('name')) ||
        (await field.getAttribute('id')) ||
        `select_${i}`
    );

    if (shouldSkipContactField(label)) {
      continue;
    }

    const optionsLocator = field.locator('option');
    const optionsCount = Math.min(await optionsLocator.count(), 20);
    const options: string[] = [];
    for (let j = 0; j < optionsCount; j += 1) {
      const optionText = ((await optionsLocator.nth(j).textContent()) || '').trim();
      if (optionText && !/select|choose/i.test(optionText)) {
        options.push(optionText);
      }
    }

    if (options.length === 0) {
      continue;
    }

    const isMulti = (await field.getAttribute('multiple')) !== null;
    const questionType = inferQuestionType(label, null, options, isMulti);

    const decision = await answerFormQuestion(
      {
        label,
        type: questionType,
        options
      },
      jobRecord,
      profile
    );

    await selectBestDropdownOption({
      field,
      fieldLabel: label,
      decisionAnswer: decision.answer,
      notes
    });

    await persistQuestionAnswer(persistence, jobRecord.id, label, decision, options);
    entries.push({
      question: label,
      answer: decision.answer,
      type: decision.type,
      source: decision.source,
      confidence: decision.confidence,
      reason: decision.reason,
      action: decision.action,
      fieldClassifier: decision.fieldClassifier,
      selectionMethod: decision.selectionMethod,
      matchConfidence: decision.matchConfidence
    });
  }

  return entries;
}

async function answerYesNoRadios(
  scope: LocatorScope,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext,
  notes: string[]
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const radios = scope.locator('input[type="radio"]');
  const radioCount = Math.min(await radios.count(), 40);
  const groups = new Map<string, RadioGroupDescriptor>();

  for (let i = 0; i < radioCount; i += 1) {
    const radio = radios.nth(i);
    if (!(await radio.isVisible()) || !(await radio.isEnabled())) {
      continue;
    }

    const fallbackName = (await radio.getAttribute('name')) || `radio_${i}`;
    const metadata = await extractRadioMetadata(radio, scope, fallbackName);
    const groupKey = metadata.groupName || fallbackName;
    const label = metadata.questionLabel || metadata.groupName || `radio_${i}`;
    if (shouldSkipContactField(label)) {
      continue;
    }

    if (!groups.has(groupKey)) {
      groups.set(groupKey, {
        label,
        options: [],
        candidates: []
      });
    }
    const group = groups.get(groupKey);
    if (!group) {
      continue;
    }
    if (label.length > group.label.length && !/^(yes|no|true|false)$/i.test(label)) {
      group.label = label;
    }

    const optionLabel = metadata.optionLabel || metadata.optionValue;
    const inputId = cleanQuestionLabel((await radio.getAttribute('id')) || '');
    if (optionLabel) {
      group.options.push(optionLabel);
    }
    group.candidates.push({
      radio,
      inputId,
      optionLabel,
      optionValue: metadata.optionValue
    });
  }

  for (const group of groups.values()) {
    if (isLowSignalRadioLabel(group.label)) {
      continue;
    }
    const uniqueOptions = [...new Set(group.options)];
    if (group.candidates.length === 0) {
      continue;
    }
    const optionsForDecision = uniqueOptions.length > 0 ? uniqueOptions : ['Yes', 'No'];

    const decision = await answerFormQuestion(
      {
        label: group.label,
        type: 'boolean',
        options: optionsForDecision
      },
      jobRecord,
      profile
    );

    const normalizedDecision = normalizeMatchText(decision.answer);
    let bestCandidate = group.candidates[0];
    let bestScore = -1;

    for (const candidate of group.candidates) {
      const optionNeedles = [
        normalizeMatchText(candidate.optionLabel),
        normalizeMatchText(candidate.optionValue)
      ].filter(Boolean);
      let score = 0;
      for (const needle of optionNeedles) {
        score = Math.max(score, scoreMatch(normalizedDecision, needle));
      }

      if (/yes|true/.test(normalizedDecision) && optionNeedles.some((needle) => /yes|true/.test(needle))) {
        score = Math.max(score, 95);
      }
      if (/no|false/.test(normalizedDecision) && optionNeedles.some((needle) => /no|false/.test(needle))) {
        score = Math.max(score, 95);
      }

      if (score > bestScore) {
        bestScore = score;
        bestCandidate = candidate;
      }
    }

    let clicked = await bestCandidate.radio
      .click()
      .then(() => true)
      .catch(() => false);
    if (!clicked && bestCandidate.inputId) {
      const escapedId = bestCandidate.inputId.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
      const byForLabel = scope.locator(`label[for="${escapedId}"]`).first();
      if ((await byForLabel.count()) > 0) {
        clicked = await byForLabel
          .click()
          .then(() => true)
          .catch(() => false);
      }
    }
    if (!clicked) {
      const ancestorLabel = bestCandidate.radio.locator('xpath=ancestor::label[1]').first();
      if ((await ancestorLabel.count()) > 0) {
        clicked = await ancestorLabel
          .click()
          .then(() => true)
          .catch(() => false);
      }
    }

    if (clicked) {
      await persistQuestionAnswer(persistence, jobRecord.id, group.label, decision, optionsForDecision);
      entries.push({
        question: group.label,
        answer: decision.answer,
        type: decision.type,
        source: decision.source,
        confidence: decision.confidence,
        reason: decision.reason,
        action: decision.action,
        fieldClassifier: decision.fieldClassifier,
        selectionMethod: decision.selectionMethod,
        matchConfidence: decision.matchConfidence
      });
    } else {
      notes.push(
        `Could not click radio option for "${group.label}" (answer: "${decision.answer}").`
      );
    }
  }

  return entries;
}

export async function applyToLinkedInPortalJob(
  job: JobContext,
  profile: Profile,
  runConfig: ApplyRunConfig,
  resumePath?: string,
  headless = false,
  cdpEndpoint?: string,
  persistence: AnswerPersistenceContext = {},
  resumeDescriptor?: ResumeDescriptor
): Promise<LinkedInSimulationResult> {
  await launchBrowser({
    headless,
    reuseSession: true,
    cdpEndpoint
  });

  const notes: string[] = [];
  const filledFields: string[] = [];
  let pageTitle = '';
  let reachedEasyApply = false;
  let reachedReviewStep = false;
  let detectedButtons: string[] = [];
  const questionAnswers: AnswerEntry[] = [];
  let state: LinkedInSimulationResult['state'] = 'in_progress';
  let reasonCode: string | undefined;
  let externalApplyUrl: string | undefined;
  let handoffPlatform: AutomationPlatform | undefined;
  let applyCtaType: LinkedInApplyCtaType = 'not_found';
  let externalCaptureMethod: LinkedInExternalCaptureMethod = 'none';

  const jobRecord: JobRecord = {
    id: job.id,
    url: job.url,
    platform: job.platform,
    title: job.title || 'LinkedIn job',
    company: job.company || 'Unknown',
    location: job.location ?? null,
    score: job.score ?? null,
    rawJson: null,
    createdAt: new Date().toISOString()
  };

  setRunning(true);
  try {
    await withPage(job.platform, async (page) => {
      await page.goto(job.url, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      await page.waitForTimeout(2_200);
      pageTitle = await page.title();

      let applyEntry = await openLinkedInApplyEntry(page, notes);
      if (!applyEntry.reachedApplyFlow && !applyEntry.externalApplyUrl && applyEntry.applyCtaType !== 'auth_gated') {
        const fromSearch = await openApplyEntryFromSearchResults(page, notes, job.url);
        if (fromSearch) {
          applyEntry = fromSearch;
        }
      }
      reachedEasyApply = applyEntry.reachedApplyFlow;
      applyCtaType = applyEntry.applyCtaType;
      externalCaptureMethod = applyEntry.externalCaptureMethod;
      externalApplyUrl = applyEntry.externalApplyUrl;

      pageTitle = await page.title();
      if (!reachedEasyApply) {
        if (applyCtaType === 'auth_gated') {
          state = 'skipped';
          reasonCode = 'LINKEDIN_AUTH_REQUIRED';
          notes.push('LinkedIn requires authentication before Apply can be opened in this session.');
        } else if (externalApplyUrl) {
          handoffPlatform = inferPlatformFromExternalUrl(externalApplyUrl);
          state = 'in_progress';
          reasonCode = 'LINKEDIN_EXTERNAL_APPLY_CAPTURED';
          notes.push(
            `LinkedIn external apply captured (${handoffPlatform}) via ${externalCaptureMethod} and ready for ATS handoff.`
          );
        } else {
          state = 'skipped';
          reasonCode = 'LINKEDIN_APPLY_CTA_NOT_FOUND';
          notes.push('LinkedIn Apply button could not be resolved on this page.');
        }
        return;
      }

      await page.waitForTimeout(1200);

      const fullName = profile.personal.fullName.trim();
      const firstName = fullName.split(/\s+/).slice(0, 1).join(' ');
      const lastName = fullName.split(/\s+/).slice(1).join(' ');
      const maxStepIterations = 6;
      let reviewRequiredAnswers: AnswerEntry[] = [];
      let stepAdvanced = false;
      let resumeUploaded = false;
      let modalScopeDetected = false;
      let submitTriggered = false;

      for (let step = 0; step < maxStepIterations; step += 1) {
        const scope = await resolveLinkedInApplyScope(page);
        if (scope !== page) {
          modalScopeDetected = true;
        }

        if (
          await fillFirstVisibleInput(
            scope,
            ['input[name*=firstName i]', 'input[id*=firstName i]', 'input[aria-label*="first name" i]'],
            firstName
          )
        ) {
          if (!filledFields.includes('firstName')) {
            filledFields.push('firstName');
          }
        }

        if (
          await fillFirstVisibleInput(
            scope,
            ['input[name*=lastName i]', 'input[id*=lastName i]', 'input[aria-label*="last name" i]'],
            lastName
          )
        ) {
          if (!filledFields.includes('lastName')) {
            filledFields.push('lastName');
          }
        }

        if (
          await fillFirstVisibleInput(
            scope,
            ['input[name*=email i]', 'input[id*=email i]', 'input[aria-label*="email" i]'],
            profile.personal.email
          )
        ) {
          if (!filledFields.includes('email')) {
            filledFields.push('email');
          }
        }

        if (
          await fillFirstVisibleInput(
            scope,
            ['input[name*=phone i]', 'input[id*=phone i]', 'input[aria-label*="phone" i]'],
            profile.personal.phone
          )
        ) {
          if (!filledFields.includes('phone')) {
            filledFields.push('phone');
          }
        }

        if (
          await fillFirstVisibleInput(
            scope,
            ['input[name*=city i]', 'input[id*=city i]', 'input[aria-label*="city" i]'],
            profile.personal.location
          )
        ) {
          if (!filledFields.includes('location')) {
            filledFields.push('location');
          }
        }

        if (resumePath && !resumeUploaded) {
          const fileInput = scope.locator('input[type="file"]').first();
          if ((await fileInput.count()) > 0 && (await fileInput.isVisible())) {
            await fileInput.setInputFiles(resumePath);
            resumeUploaded = true;
            if (!filledFields.includes('resumeUpload')) {
              filledFields.push('resumeUpload');
            }
            notes.push('Resume uploaded to first detected file input.');
          } else if (step === 0) {
            notes.push('No file input detected in first Easy Apply step.');
          }
        } else if (!resumePath && step === 0) {
          notes.push('No resume file was selected; skipped upload.');
        }

        const answeredText = await answerTextInputs(scope, jobRecord, profile, persistence);
        const answeredSelect = await answerSelectInputs(scope, jobRecord, profile, persistence, notes);
        const answeredRadio = await answerYesNoRadios(scope, jobRecord, profile, persistence, notes);
        questionAnswers.push(...answeredText, ...answeredSelect, ...answeredRadio);

        detectedButtons = await detectButtons(page, scope);
        const hasSubmitButton = detectedButtons.some((label) => /submit|send application/i.test(label));
        const hasAdvanceButton = detectedButtons.some((label) => /next|continue|review|save/i.test(label));
        reachedReviewStep = reachedReviewStep || detectedButtons.some((label) => /review|submit/i.test(label));

        reviewRequiredAnswers = questionAnswers.filter((entry) => entry.action === 'needs_review');
        const shouldAutoSubmit =
          runConfig.mode !== 'review' &&
          !runConfig.dryRun &&
          runConfig.confirmNonDryRunSubmission &&
          reviewRequiredAnswers.length === 0;

        if (shouldAutoSubmit && hasSubmitButton) {
          const submitLabel = await clickSubmitButton(page, scope);
          if (submitLabel) {
            state = 'submitted';
            reasonCode = undefined;
            submitTriggered = true;
            notes.push(`Submit action clicked (${submitLabel}) in non-dry-run autonomous mode.`);
            break;
          }
        }

        if (hasAdvanceButton && step < maxStepIterations - 1) {
          const nextLabel = await clickNextOrReviewButton(page, scope);
          if (nextLabel) {
            stepAdvanced = true;
            notes.push(`Advanced Easy Apply step via "${nextLabel}".`);
            continue;
          }
        }
      }

      if (questionAnswers.length > 0) {
        notes.push(`Answered ${questionAnswers.length} screening questions.`);
      }

      if (reviewRequiredAnswers.length > 0) {
        notes.push(
          `${reviewRequiredAnswers.length} answer(s) are low-confidence and require review before submit.`
        );
      }

      const sensitive = questionAnswers.filter((entry) => isSensitiveQuestion(entry.question));
      if (sensitive.length > 0) {
        notes.push(`Sensitive questions detected: ${sensitive.length}.`);
      }

      if (stepAdvanced) {
        notes.push('Completed at least one Easy Apply step transition.');
      }
      if (!modalScopeDetected) {
        notes.push('Easy Apply modal scope was not detected; fallback selectors were used.');
      }

      if (submitTriggered) {
        return;
      }

      state = reachedReviewStep ? 'waiting_review' : 'in_progress';
      if (reviewRequiredAnswers.length > 0) {
        reasonCode = 'LOW_CONFIDENCE_ANSWERS';
      } else if (
        runConfig.mode !== 'review' &&
        !runConfig.dryRun &&
        runConfig.confirmNonDryRunSubmission
      ) {
        reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
        notes.push('Autonomous submit was requested, but no submit button was found on the current step.');
      }

      if (detectedButtons.some((label) => /submit/i.test(label))) {
        notes.push('Submit action detected and deferred to review/dry-run policy.');
      } else if (detectedButtons.some((label) => /next|review|continue/i.test(label))) {
        notes.push('Reached a pre-submit step (Next/Review/Continue visible).');
      } else {
        notes.push('Could not confidently locate Next/Review/Submit buttons in the Easy Apply flow.');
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
    success: reachedEasyApply && state !== 'failed',
    jobId: job.id,
    jobUrl: job.url,
    runId: persistence.runId,
    applicationId: persistence.applicationId,
    pageTitle,
    reachedEasyApply,
    reachedReviewStep,
    applyCtaType,
    externalCaptureMethod,
    externalApplyUrl,
    handoffPlatform,
    state,
    reasonCode,
    resumeUsed: resumePath
      ? {
          id: resumeDescriptor?.id ?? profile.documents.baseResumes[0]?.id ?? 'resume',
          label: resumeDescriptor?.label ?? profile.documents.baseResumes[0]?.label ?? 'selected-resume',
          storedPath: resumePath,
          source: resumeDescriptor?.source ?? 'base'
        }
      : undefined,
    filledFields,
    questionAnswers,
    detectedButtons,
    notes
  };
}

export const linkedinAdapter: PortalAutomationAdapter = {
  platform: 'linkedin',
  apply: async (context: AutomationApplyContext) =>
    applyToLinkedInPortalJob(
      context.job,
      context.profile,
      context.runConfig,
      context.resumePath,
      context.headless,
      context.cdpEndpoint,
      context.persistence,
      context.resumeDescriptor
    )
};
