import type { Locator, Page } from 'playwright-core';
import type { JobRecord, LinkedInSimulationResult, Profile } from '../../../../shared/types';
import { launchBrowser, setRunning, withPage } from '../automationService';
import { answerFormQuestion } from '../../answers/formAnswerEngine';
import { logQuestionAnswer } from '../../pipelineService';
import {
  classifyPortalStepState,
  clearConsentOverlays,
  clickApplyEntry,
  clickAshbySubmitButton,
  collectAshbyMissingRequiredFields,
  collectValidationErrors,
  detectAshbyCaptchaState,
  detectButtons,
  fillAshbyStandardFields,
  fillAtsApplicationStep,
  hasAshbyApplicationForm,
  monitorAshbySubmissionState,
  normalizeAshbyApplyUrl,
  resolveAshbyApplyPosting,
  uploadAshbyResume
} from './legacyPortalAdapters';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';

type AnswerEntry = LinkedInSimulationResult['questionAnswers'][number];
type PortalStepState = NonNullable<LinkedInSimulationResult['portalStepState']>;
type SubmitAttempt = NonNullable<LinkedInSimulationResult['submitAttempts']>[number];
type AshbySubmissionMonitorState = 'submitted' | 'captcha_pending' | 'timeout';

interface AshbySubmissionNetworkEvent {
  method: string;
  status: number;
  url: string;
  isLikelySubmit: boolean;
}

interface AshbySubmissionSurfaceSignals {
  url: string;
  successText: string;
  hasSubmitButton: boolean;
  hasApplicationForm: boolean;
  hasValidationCopy: boolean;
}

const ASHBY_CORE_FIELD_SELECTORS = {
  fullName: [
    '#_systemfield_name',
    'input[name="_systemfield_name"]',
    'input[id$="__systemfield_name"]',
    'input[aria-label*="full name" i]',
    'input[aria-label*="name" i]'
  ],
  firstName: [
    'input[name*="first" i]',
    'input[id*="first" i]',
    'input[aria-label*="first name" i]'
  ],
  lastName: [
    'input[name*="last" i]',
    'input[id*="last" i]',
    'input[aria-label*="last name" i]'
  ],
  phone: [
    '#_systemfield_phone',
    'input[name="_systemfield_phone"]',
    'input[id$="__systemfield_phone"]',
    'input[type="tel"]',
    'input[aria-label*="phone" i]'
  ],
  linkedin: [
    '#_systemfield_linkedin',
    'input[name="_systemfield_linkedin"]',
    'input[id$="__systemfield_linkedin"]',
    'input[aria-label*="linkedin" i]',
    'input[name*="linkedin" i]',
    'input[id*="linkedin" i]'
  ],
  resume: [
    '#_systemfield_resume',
    'input[id$="__systemfield_resume"]',
    'input[name*="_systemfield_resume"]',
    'input[type="file"][aria-label*="resume" i]',
    'input[type="file"][name*="resume" i]',
    'input[type="file"][id*="resume" i]'
  ]
} as const;

function cleanQuestionLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function normalizeFieldText(value: string): string {
  return cleanQuestionLabel(value).toLowerCase();
}

function canonicalFieldKey(value: string): string {
  return normalizeFieldText(value).replace(/[^a-z0-9]/g, '');
}

function clampConfidence(value: number): number {
  if (Number.isNaN(value)) {
    return 0;
  }
  return Math.max(0, Math.min(1, value));
}

function shortenUrl(value: string): string {
  if (!value) {
    return '';
  }
  if (value.length <= 180) {
    return value;
  }
  return `${value.slice(0, 177)}...`;
}

function isLikelyAshbySubmitEndpoint(url: string): boolean {
  return /ashbyhq\.com/i.test(url) && /(application|submit|candidate|graphql|jobboardapi|form)/i.test(url);
}

function startAshbySubmissionNetworkMonitor(page: Page): {
  events: AshbySubmissionNetworkEvent[];
  stop: () => void;
} {
  const events: AshbySubmissionNetworkEvent[] = [];
  const emitter = page as unknown as {
    on: (event: 'response', listener: (response: unknown) => void) => void;
    off: (event: 'response', listener: (response: unknown) => void) => void;
  };
  const onResponse = (response: {
    status: () => number;
    url: () => string;
    request: () => { method: () => string };
  }): void => {
    const request = response.request();
    const method = (request.method() || '').toUpperCase();
    if (!['POST', 'PUT', 'PATCH'].includes(method)) {
      return;
    }
    const url = response.url();
    if (!/ashbyhq\.com/i.test(url)) {
      return;
    }
    events.push({
      method,
      status: response.status(),
      url,
      isLikelySubmit: isLikelyAshbySubmitEndpoint(url)
    });
    if (events.length > 30) {
      events.splice(0, events.length - 30);
    }
  };
  emitter.on('response', onResponse as unknown as (response: unknown) => void);
  return {
    events,
    stop: () => emitter.off('response', onResponse as unknown as (response: unknown) => void)
  };
}

async function collectAshbySubmissionSurfaceSignals(page: Page): Promise<AshbySubmissionSurfaceSignals> {
  return page.evaluate(() => {
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
    const text = normalize((document.body?.innerText || '').slice(0, 14000));
    const successMatch =
      text.match(
        /(application submitted|thank you for applying|your application has been submitted|we have received your application|thanks for applying|application received)/i
      )?.[0] || '';
    const hasSubmitButton = Array.from(document.querySelectorAll('button, input[type="submit"]')).some((node) => {
      if (!(node instanceof HTMLElement) || node.getClientRects().length === 0) {
        return false;
      }
      const label = normalize(node.textContent || (node as HTMLInputElement).value || node.getAttribute('aria-label') || '').toLowerCase();
      return /submit application|submit|send application/.test(label);
    });
    const hasApplicationForm = Boolean(
      document.querySelector('#_systemfield_resume, input[name=\"_systemfield_resume\"], .ashby-application-form-submit-button, [data-ashby-application-form]')
    );
    const hasValidationCopy = /your form needs corrections|missing entry for required field|required field/i.test(text);
    return {
      url: window.location.href,
      successText: successMatch,
      hasSubmitButton,
      hasApplicationForm,
      hasValidationCopy
    };
  });
}

function splitName(fullName: string): { first: string; last: string } {
  const parts = fullName.trim().split(/\s+/).filter(Boolean);
  return {
    first: parts[0] || '',
    last: parts.slice(1).join(' ')
  };
}

function buildAshbyPhoneCandidates(phone: string): string[] {
  const raw = phone.trim();
  const digits = raw.replace(/[^\d]/g, '');
  const candidates: string[] = [];
  const push = (value: string): void => {
    const next = value.trim();
    if (!next || candidates.includes(next)) {
      return;
    }
    candidates.push(next);
  };
  if (digits.length >= 10) {
    if (digits.length === 10) {
      push(`+1${digits}`);
      push(`1${digits}`);
      push(digits);
    } else {
      push(`+${digits}`);
      push(digits);
    }
  }
  push(raw);
  return candidates;
}

type AshbyCoreFieldKey = 'full_name' | 'phone' | 'resume' | 'linkedin';

function normalizeUrlValue(value: string): string {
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
  return trimmed;
}

function classifyAshbyCoreMissingField(rawLabel: string): AshbyCoreFieldKey | null {
  const label = normalizeFieldText(rawLabel);
  if (!label) {
    return null;
  }
  if (/\blinked\s*in\b|\blinkedin\b/.test(label)) {
    return 'linkedin';
  }
  if (/\bresume\b|\bcv\b|\bcurriculum vitae\b/.test(label)) {
    return 'resume';
  }
  if (/\bphone\b|\bmobile\b|\bcell\b/.test(label)) {
    return 'phone';
  }
  if (/\bfull\s*name\b|\blegal\s*name\b|^name$/.test(label)) {
    return 'full_name';
  }
  return null;
}

function extractMissingLabelsFromValidationErrors(validationErrors: string[]): string[] {
  const labels: string[] = [];
  for (const rawError of validationErrors) {
    const text = cleanQuestionLabel(rawError);
    if (!text) {
      continue;
    }
    const direct = text.match(/missing entry for required field:\s*(.+)$/i);
    if (direct?.[1]) {
      labels.push(cleanQuestionLabel(direct[1]));
      continue;
    }
    const trailing = text.match(/required field:\s*(.+)$/i);
    if (trailing?.[1]) {
      labels.push(cleanQuestionLabel(trailing[1]));
    }
  }
  return labels;
}

function uniqueLabels(values: string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const value of values) {
    const normalized = normalizeFieldText(value);
    if (!normalized || seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    out.push(cleanQuestionLabel(value));
  }
  return out;
}

function extractAshbyCoreMissingFields(labels: string[]): AshbyCoreFieldKey[] {
  const keys: AshbyCoreFieldKey[] = [];
  for (const label of labels) {
    const key = classifyAshbyCoreMissingField(label);
    if (key && !keys.includes(key)) {
      keys.push(key);
    }
  }
  return keys;
}

function inferAuthorizationFromProfile(profile: Profile): { authorized: string; sponsorship: string } {
  const text = (profile.preferences.workAuthorization || '').toLowerCase();
  if (!text) {
    return { authorized: 'Yes', sponsorship: 'No' };
  }

  const authorizedNo = /not authorized|unauthorized/.test(text);
  const sponsorshipYes = /require sponsorship|need sponsorship|requires sponsorship/.test(text);
  const sponsorshipNo = /no sponsorship|does not require sponsorship|without sponsorship/.test(text);

  return {
    authorized: authorizedNo ? 'No' : 'Yes',
    sponsorship: sponsorshipYes ? 'Yes' : sponsorshipNo ? 'No' : 'No'
  };
}

function derivePronounsFromProfile(profile: Profile): string {
  const gender = (profile.demographics.gender || '').trim().toLowerCase();
  if (/female|woman|she/.test(gender)) {
    return 'She/Her';
  }
  if (/male|man|he/.test(gender)) {
    return 'He/Him';
  }
  if (/non[-\s]?binary|they|them/.test(gender)) {
    return 'They/Them';
  }
  return 'Prefer not to say';
}

function deriveInternshipCountFromProfile(profile: Profile): string {
  const text = `${profile.professional.currentTitle || ''} ${profile.professional.summary || ''}`.toLowerCase();
  const explicit = text.match(/\b([0-9]{1,2})\+?\s*(?:prior\s+)?internships?\b/);
  if (explicit?.[1]) {
    return explicit[1];
  }
  if (/\bintern(ship)?\b/.test(text)) {
    return '1';
  }
  return '0';
}

function deriveDegreeTypeFromProfile(profile: Profile): string {
  const degree = (profile.education[0]?.degree || '').trim();
  const normalized = degree.toLowerCase();
  if (/phd|doctor/.test(normalized)) {
    return 'PhD';
  }
  if (/master|m\.s|msc|mba/.test(normalized)) {
    return "Master's";
  }
  if (/bachelor|b\.s|bsc|ba\b/.test(normalized)) {
    return "Bachelor's";
  }
  if (/associate/.test(normalized)) {
    return 'Associate';
  }
  if (/high school|secondary/.test(normalized)) {
    return 'High School';
  }
  return degree || "Bachelor's";
}

function deriveRoleInterestFromProfile(profile: Profile): string {
  const preferred = (profile.preferences.targetRoles || []).map((item) => item.trim()).filter(Boolean);
  if (preferred.length > 0) {
    return preferred[0];
  }
  return (profile.professional.currentTitle || 'Software Engineering').trim();
}

function deriveAnswerForMissingLabel(label: string, profile: Profile): string {
  const normalized = normalizeFieldText(label);
  const auth = inferAuthorizationFromProfile(profile);

  if (/\bfull\s*name\b|\blegal\s*name\b|^name$/.test(normalized)) {
    return profile.personal.fullName.trim();
  }
  if (/\blinked\s*in\b|\blinkedin\b/.test(normalized)) {
    return normalizeUrlValue((profile.personal.linkedinUrl || profile.personal.githubUrl || '').trim());
  }
  if (/pronouns?|team to use when addressing/.test(normalized)) {
    return derivePronounsFromProfile(profile);
  }
  if (/require .*sponsorship|sponsorship .*employment|visa status|h1b|opt/.test(normalized)) {
    return auth.sponsorship;
  }
  if (/authorized to work|eligible to work|lawfully in the united states/.test(normalized)) {
    return auth.authorized;
  }
  if (/how many prior internships have you had|prior internships/.test(normalized)) {
    return deriveInternshipCountFromProfile(profile);
  }
  if (/what type of role are you interested in|type of role .*interested/.test(normalized)) {
    return deriveRoleInterestFromProfile(profile);
  }
  if (/degree type/.test(normalized)) {
    return deriveDegreeTypeFromProfile(profile);
  }
  return '';
}

async function fillAshbyFieldByMissingLabel(input: {
  page: Page;
  missingLabel: string;
  answer: string;
}): Promise<{ filled: boolean; method: string; selected?: string }> {
  return input.page
    .evaluate(
      ({ missingLabel, answer }) => {
        const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim().toLowerCase();
        const labelKey = normalize(missingLabel);
        const answerText = (answer || '').trim();
        if (!labelKey || !answerText) {
          return { filled: false, method: 'missing_input' };
        }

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

        const textOf = (element: Element | null): string => normalize(element?.textContent || '');
        const scoreMatch = (candidate: string, target: string): number => {
          if (!candidate || !target) return 0;
          if (candidate === target) return 1;
          if (candidate.includes(target) || target.includes(candidate)) return 0.9;
          const candidateTokens = new Set(candidate.split(/\s+/).filter((token) => token.length > 1));
          const targetTokens = target.split(/\s+/).filter((token) => token.length > 1);
          if (candidateTokens.size === 0 || targetTokens.length === 0) return 0;
          const overlap = targetTokens.filter((token) => candidateTokens.has(token)).length;
          return overlap / Math.max(candidateTokens.size, targetTokens.length);
        };

        const setValue = (node: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, value: string): void => {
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

        const labelNodes = Array.from(
          document.querySelectorAll('label, legend, h2, h3, h4, [role="heading"], [data-testid*="question" i], [class*="question"]')
        ).filter((node) => isVisible(node));

        let bestLabel: Element | null = null;
        let bestLabelScore = 0;
        for (const node of labelNodes) {
          const score = scoreMatch(textOf(node), labelKey);
          if (score > bestLabelScore) {
            bestLabel = node;
            bestLabelScore = score;
          }
        }

        if (!bestLabel || bestLabelScore < 0.45) {
          return { filled: false, method: 'label_not_found' };
        }

        const container =
          bestLabel.closest(
            'fieldset, [role="group"], [role="radiogroup"], [class*="application-form-field"], [class*="question"], [class*="entry"], [class*="field"]'
          ) ||
          bestLabel.parentElement;
        if (!container) {
          return { filled: false, method: 'container_not_found' };
        }

        const selectFields = Array.from(container.querySelectorAll('select')).filter((node) => isVisible(node));
        for (const select of selectFields) {
          const options = Array.from(select.options).filter((option) => option.value || option.textContent);
          let bestOption: HTMLOptionElement | null = null;
          let bestScore = 0;
          for (const option of options) {
            const optionLabel = normalize(option.textContent || option.value || '');
            const score = scoreMatch(optionLabel, normalize(answerText));
            if (score > bestScore) {
              bestScore = score;
              bestOption = option;
            }
          }
          if (bestOption && bestScore >= 0.35) {
            select.value = bestOption.value;
            select.dispatchEvent(new Event('input', { bubbles: true }));
            select.dispatchEvent(new Event('change', { bubbles: true }));
            return { filled: true, method: 'select_option', selected: (bestOption.textContent || '').trim() };
          }
        }

        const optionButtons = Array.from(container.querySelectorAll('button, [role="button"], [role="option"]')).filter(
          (node) => isVisible(node)
        ) as HTMLElement[];
        if (optionButtons.length > 0) {
          let bestButton: HTMLElement | null = null;
          let bestScore = 0;
          for (const button of optionButtons) {
            const text = normalize(button.textContent || button.getAttribute('aria-label') || '');
            if (!text || /submit|review|continue|next|back|upload|browse|cancel/.test(text)) {
              continue;
            }
            const score = scoreMatch(text, normalize(answerText));
            if (score > bestScore) {
              bestScore = score;
              bestButton = button;
            }
          }
          if (bestButton && bestScore >= 0.35) {
            bestButton.click();
            return { filled: true, method: 'button_option', selected: (bestButton.textContent || '').trim() };
          }
        }

        const radioInputs = Array.from(container.querySelectorAll('input[type="radio"], input[type="checkbox"]')).filter(
          (node) => isVisible(node)
        ) as HTMLInputElement[];
        if (radioInputs.length > 0) {
          let bestInput: HTMLInputElement | null = null;
          let bestScore = 0;
          for (const node of radioInputs) {
            const id = node.getAttribute('id') || '';
            const byFor = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
            const wrapped = node.closest('label');
            const optionLabel = normalize(
              (byFor?.textContent || wrapped?.textContent || node.value || node.getAttribute('aria-label') || '')
            );
            const score = scoreMatch(optionLabel, normalize(answerText));
            if (score > bestScore) {
              bestScore = score;
              bestInput = node;
            }
          }
          if (bestInput && bestScore >= 0.35) {
            bestInput.click();
            return { filled: true, method: 'radio_option', selected: bestInput.value };
          }
        }

        const textInputs = Array.from(container.querySelectorAll('input, textarea')).filter((node) => {
          if (!(node instanceof HTMLInputElement || node instanceof HTMLTextAreaElement)) {
            return false;
          }
          if (!isVisible(node)) {
            return false;
          }
          if (node instanceof HTMLInputElement && ['hidden', 'file', 'radio', 'checkbox', 'button', 'submit'].includes(node.type)) {
            return false;
          }
          return true;
        }) as Array<HTMLInputElement | HTMLTextAreaElement>;

        if (textInputs.length > 0) {
          const primary = textInputs[0];
          setValue(primary, answerText);

          const looksLikeCombobox =
            primary.getAttribute('role') === 'combobox' ||
            primary.getAttribute('aria-autocomplete') !== null ||
            /select__input|react-select|combobox/i.test(primary.className || '');

          if (looksLikeCombobox) {
            const optionNodes = Array.from(
              document.querySelectorAll('[role="option"], [class*="select__option"], li[role="option"]')
            ).filter((node) => isVisible(node));
            let bestOptionNode: HTMLElement | null = null;
            let bestScore = 0;
            for (const option of optionNodes) {
              const score = scoreMatch(textOf(option), normalize(answerText));
              if (score > bestScore) {
                bestScore = score;
                bestOptionNode = option as HTMLElement;
              }
            }
            if (bestOptionNode && bestScore >= 0.35) {
              bestOptionNode.click();
              return { filled: true, method: 'combobox_option', selected: (bestOptionNode.textContent || '').trim() };
            }
          }

          return { filled: true, method: 'text_input', selected: answerText };
        }

        return { filled: false, method: 'no_control' };
      },
      {
        missingLabel: input.missingLabel,
        answer: input.answer
      }
    )
    .catch(() => ({ filled: false, method: 'evaluate_error' }));
}

async function fillAshbyMissingRequiredFieldsFromProfile(input: {
  page: Page;
  profile: Profile;
  missingLabels: string[];
  notes: string[];
}): Promise<string[]> {
  const unresolved: string[] = [];
  for (const label of input.missingLabels) {
    const answer = deriveAnswerForMissingLabel(label, input.profile);
    if (!answer) {
      unresolved.push(label);
      continue;
    }
    const result = await fillAshbyFieldByMissingLabel({
      page: input.page,
      missingLabel: label,
      answer
    });
    if (result.filled) {
      input.notes.push(
        `Ashby profile-fill resolved "${label}" using method ${result.method}${result.selected ? ` => ${result.selected}` : ''}.`
      );
    } else {
      unresolved.push(label);
    }
  }
  return unresolved;
}

async function setInputValueBySelectors(page: Page, selectors: readonly string[], value: string): Promise<boolean> {
  const next = value.trim();
  if (!next) {
    return false;
  }
  for (const selector of selectors) {
    const nodes = page.locator(selector);
    const count = Math.min(await nodes.count(), 4);
    for (let idx = 0; idx < count; idx += 1) {
      const node = nodes.nth(idx);
      if (!(await node.isVisible().catch(() => false)) || !(await node.isEnabled().catch(() => false))) {
        continue;
      }
      const typed = await node
        .click()
        .then(async () => {
          await node.fill('').catch(() => undefined);
          const keyboard = (page as unknown as { keyboard?: { type: (text: string, options?: { delay?: number }) => Promise<void> } }).keyboard;
          if (keyboard?.type) {
            await keyboard.type(next, { delay: 12 }).catch(() => undefined);
          } else {
            await node.fill(next).catch(() => undefined);
          }
          const current = await node.inputValue().catch(() => '');
          if (current.trim().length > 0) {
            return true;
          }
          await node.fill(next).catch(() => undefined);
          return (await node.inputValue().catch(() => '')).trim().length > 0;
        })
        .catch(() => false);
      if (typed) {
        return true;
      }
      const ok = await node
        .evaluate((element, answer) => {
          const field = element as HTMLInputElement | HTMLTextAreaElement;
          const proto =
            field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) {
            setter.call(field, answer);
          } else {
            field.value = answer;
          }
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
          field.dispatchEvent(new Event('blur', { bubbles: true }));
          return ((field.value || '').trim().length ?? 0) > 0;
        }, next)
        .catch(() => false);
      if (ok) {
        return true;
      }
    }
  }
  return false;
}

async function setInputValueBySelectorsAllowHidden(
  page: Page,
  selectors: readonly string[],
  value: string
): Promise<boolean> {
  const next = value.trim();
  if (!next) {
    return false;
  }
  for (const selector of selectors) {
    const nodes = page.locator(selector);
    const count = Math.min(await nodes.count(), 6);
    for (let idx = 0; idx < count; idx += 1) {
      const node = nodes.nth(idx);
      const ok = await node
        .evaluate((element, answer) => {
          const field = element as HTMLInputElement | HTMLTextAreaElement;
          const proto =
            field instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
          const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
          if (setter) {
            setter.call(field, answer);
          } else {
            field.value = answer;
          }
          field.dispatchEvent(new Event('input', { bubbles: true }));
          field.dispatchEvent(new Event('change', { bubbles: true }));
          field.dispatchEvent(new Event('blur', { bubbles: true }));
          return ((field.value || '').trim().length ?? 0) > 0;
        }, next)
        .catch(() => false);
      if (ok) {
        return true;
      }
    }
  }
  return false;
}

async function fillRequiredInputByLabel(page: Page, labelPattern: RegExp, value: string): Promise<boolean> {
  const next = value.trim();
  if (!next) {
    return false;
  }
  return page
    .evaluate(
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
        const controls = Array.from(
          document.querySelectorAll('input[required], textarea[required], input[aria-required="true"], textarea[aria-required="true"]')
        ).filter((node) => {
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
          return ((node as HTMLInputElement | HTMLTextAreaElement).value || '').trim().length > 0;
        }
        return false;
      },
      {
        pattern: labelPattern.source,
        flags: labelPattern.flags,
        answer: next
      }
    )
    .catch(() => false);
}

async function isInputPopulatedBySelectors(page: Page, selectors: readonly string[]): Promise<boolean> {
  for (const selector of selectors) {
    const nodes = page.locator(selector);
    const count = Math.min(await nodes.count(), 4);
    for (let idx = 0; idx < count; idx += 1) {
      const node = nodes.nth(idx);
      const hasValue = await node
        .evaluate((element) => {
          const field = element as HTMLInputElement | HTMLTextAreaElement;
          return ((field.value || '').trim().length ?? 0) > 0;
        })
        .catch(() => false);
      if (hasValue) {
        return true;
      }
    }
  }
  return false;
}

async function uploadResumeBySelectors(
  page: Page,
  selectors: readonly string[],
  resumePath?: string
): Promise<boolean> {
  if (!resumePath) {
    return false;
  }
  for (const selector of selectors) {
    const input = page.locator(selector).first();
    if ((await input.count()) === 0) {
      continue;
    }
    const ok = await input
      .setInputFiles(resumePath)
      .then(() => true)
      .catch(() => false);
    if (ok) {
      return true;
    }
  }
  return false;
}

async function isResumeAttached(page: Page, selectors: readonly string[]): Promise<boolean> {
  for (const selector of selectors) {
    const nodes = page.locator(selector);
    const count = Math.min(await nodes.count(), 3);
    for (let idx = 0; idx < count; idx += 1) {
      const node = nodes.nth(idx);
      const attached = await node
        .evaluate((element) => {
          const input = element as HTMLInputElement;
          return input.files ? input.files.length > 0 : false;
        })
        .catch(() => false);
      if (attached) {
        return true;
      }
    }
  }
  return false;
}

async function ensureAshbyCoreRequiredFields(input: {
  page: Page;
  profile: Profile;
  resumePath?: string;
  notes: string[];
  filledFields: string[];
}): Promise<void> {
  const markFilled = (key: string): void => {
    if (!input.filledFields.includes(key)) {
      input.filledFields.push(key);
    }
  };

  const fullName = input.profile.personal.fullName.trim();
  const parsedName = splitName(fullName);
  const phone = input.profile.personal.phone.trim();
  const linkedin = (input.profile.personal.linkedinUrl || '').trim();

  if (fullName) {
    const retried =
      (await fillRequiredInputByLabel(input.page, /full name|^name$/i, fullName)) ||
      (await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.fullName, fullName));
    await setInputValueBySelectorsAllowHidden(
      input.page,
      [
        ...ASHBY_CORE_FIELD_SELECTORS.fullName,
        'input[type="hidden"][name*="name" i]',
        'input[type="hidden"][id*="name" i]'
      ],
      fullName
    );
    if (retried) {
      input.notes.push('Ashby retry fill populated Full Name field.');
    }
    if (
      !(await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.fullName)) &&
      parsedName.first &&
      parsedName.last
    ) {
      const splitFilled =
        (await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.firstName, parsedName.first)) &&
        (await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.lastName, parsedName.last));
      if (splitFilled) {
        input.notes.push('Ashby retry fill populated split First/Last Name fields.');
      }
      await setInputValueBySelectorsAllowHidden(
        input.page,
        [
          ...ASHBY_CORE_FIELD_SELECTORS.firstName,
          'input[type="hidden"][name*="first" i]',
          'input[type="hidden"][id*="first" i]'
        ],
        parsedName.first
      );
      await setInputValueBySelectorsAllowHidden(
        input.page,
        [
          ...ASHBY_CORE_FIELD_SELECTORS.lastName,
          'input[type="hidden"][name*="last" i]',
          'input[type="hidden"][id*="last" i]'
        ],
        parsedName.last
      );
    }
  }
  if (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.fullName)) {
    markFilled('firstName');
    markFilled('lastName');
  } else if (
    (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.firstName)) &&
    (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.lastName))
  ) {
    markFilled('firstName');
    markFilled('lastName');
  }

  if (phone) {
    let retried = false;
    for (const candidate of buildAshbyPhoneCandidates(phone)) {
      retried =
        (await fillRequiredInputByLabel(input.page, /^phone|mobile|cell/i, candidate)) ||
        (await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.phone, candidate));
      if (retried) {
        input.notes.push(`Ashby retry fill populated Phone field using candidate format: ${candidate}`);
        break;
      }
    }
    await setInputValueBySelectorsAllowHidden(
      input.page,
      [
        ...ASHBY_CORE_FIELD_SELECTORS.phone,
        'input[type="hidden"][name*="phone" i]',
        'input[type="hidden"][id*="phone" i]'
      ],
      buildAshbyPhoneCandidates(phone)[0] || phone
    );
  }
  if (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.phone)) {
    markFilled('phone');
  }

  if (linkedin) {
    const retried =
      (await fillRequiredInputByLabel(input.page, /linkedin/i, linkedin)) ||
      (await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.linkedin, linkedin));
    await setInputValueBySelectorsAllowHidden(
      input.page,
      [
        ...ASHBY_CORE_FIELD_SELECTORS.linkedin,
        'input[type="url"]',
        'input[type="url"][name]',
        'input[type="url"][id]',
        'input[type="hidden"][name*="linkedin" i]',
        'input[type="hidden"][id*="linkedin" i]'
      ],
      linkedin
    );
    if (retried) {
      input.notes.push('Ashby retry fill populated LinkedIn field.');
    }
  }
  if (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.linkedin)) {
    markFilled('linkedinUrl');
  }

  if (!(await isResumeAttached(input.page, ASHBY_CORE_FIELD_SELECTORS.resume)) && input.resumePath) {
    if (await uploadResumeBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.resume, input.resumePath)) {
      input.notes.push('Ashby retry upload attached Resume file.');
    }
  }
  if (
    !(await isResumeAttached(input.page, ASHBY_CORE_FIELD_SELECTORS.resume)) &&
    input.resumePath &&
    /\.txt$/i.test(input.resumePath)
  ) {
    input.notes.push('Ashby resume appears to be .txt; some postings require PDF/DOC/DOCX and may reject this upload.');
  }
  if (await isResumeAttached(input.page, ASHBY_CORE_FIELD_SELECTORS.resume)) {
    markFilled('resumeUpload');
  }
}

async function safeCollectAshbyMissingRequiredFields(page: Page, notes: string[]): Promise<string[]> {
  try {
    return await collectAshbyMissingRequiredFields(page);
  } catch (error) {
    notes.push(`Ashby required-field probe skipped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

async function safeCollectValidationErrors(page: Page, notes: string[]): Promise<string[]> {
  try {
    return await collectValidationErrors(page);
  } catch (error) {
    notes.push(`Ashby validation probe skipped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

async function safeClearConsentOverlays(page: Page, notes: string[]): Promise<string[]> {
  try {
    return await clearConsentOverlays(page, notes);
  } catch (error) {
    notes.push(`Ashby consent-overlay probe skipped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

async function safeDetectButtons(page: Page, notes: string[]): Promise<string[]> {
  try {
    return await detectButtons(page);
  } catch (error) {
    notes.push(`Ashby button detection skipped: ${error instanceof Error ? error.message : String(error)}`);
    return [];
  }
}

interface AshbyValidationSnapshot {
  validationErrors: string[];
  missingRequired: string[];
  missingLabels: string[];
  coreMissingFields: AshbyCoreFieldKey[];
}

async function collectAshbyValidationSnapshot(page: Page, notes: string[]): Promise<AshbyValidationSnapshot> {
  const validationErrors = await safeCollectValidationErrors(page, notes);
  const missingRequired = await safeCollectAshbyMissingRequiredFields(page, notes);
  const parsedFromErrors = extractMissingLabelsFromValidationErrors(validationErrors);
  const missingLabels = uniqueLabels([...missingRequired, ...parsedFromErrors]);
  const coreMissingFields = extractAshbyCoreMissingFields(missingLabels);
  return {
    validationErrors,
    missingRequired,
    missingLabels,
    coreMissingFields
  };
}

async function buildAshbySubmissionVerification(input: {
  page: Page;
  notes: string[];
  monitorState?: AshbySubmissionMonitorState;
  networkEvents: AshbySubmissionNetworkEvent[];
  finalState: LinkedInSimulationResult['state'];
  reasonCode?: string;
}): Promise<LinkedInSimulationResult['submissionVerification']> {
  const evidence: string[] = [];
  const snapshot = await collectAshbyValidationSnapshot(input.page, input.notes);
  const surface = await collectAshbySubmissionSurfaceSignals(input.page).catch(() => ({
    url: '',
    successText: '',
    hasSubmitButton: false,
    hasApplicationForm: false,
    hasValidationCopy: false
  }));
  const captcha = await detectAshbyCaptchaState(input.page).catch(() => ({
    selector: null,
    tokenLength: 0,
    frameCount: 0
  }));

  let confidence = 0;
  if (surface.successText) {
    evidence.push(`success_text:${surface.successText}`);
    confidence += 0.56;
  }
  if (/\/application\/submitted|\/submitted(?:$|[/?#])|thank-you|confirmation/i.test(surface.url)) {
    evidence.push(`submitted_url:${shortenUrl(surface.url)}`);
    confidence += 0.44;
  }
  if (input.monitorState === 'submitted') {
    evidence.push('monitor_state:submitted');
    confidence += 0.25;
  }
  if (!surface.hasSubmitButton && !surface.hasApplicationForm) {
    evidence.push('form_submit_controls_absent');
    confidence += 0.14;
  }

  const submitLikeEvents = input.networkEvents.filter((event) => event.isLikelySubmit);
  if (submitLikeEvents.some((event) => event.status >= 200 && event.status < 300)) {
    evidence.push('network_submit_2xx');
    confidence += 0.24;
  }
  if (submitLikeEvents.some((event) => event.status >= 300 && event.status < 400)) {
    evidence.push('network_submit_3xx');
    confidence += 0.12;
  }
  if (submitLikeEvents.some((event) => event.status >= 400)) {
    evidence.push('network_submit_error_status');
  }

  confidence = clampConfidence(confidence);

  let status: NonNullable<LinkedInSimulationResult['submissionVerification']>['status'] = 'unknown';
  if (surface.hasValidationCopy) {
    evidence.push('validation_copy_visible');
  }

  if (snapshot.validationErrors.length > 0 || snapshot.missingLabels.length > 0) {
    status = 'blocked_validation';
    confidence = Math.max(confidence, 0.86);
    if (snapshot.validationErrors.length > 0) {
      evidence.push(`validation_errors:${snapshot.validationErrors.length}`);
    }
    if (snapshot.missingLabels.length > 0) {
      evidence.push(`missing_required:${snapshot.missingLabels.length}`);
    }
  } else if (input.monitorState === 'captcha_pending' || (captcha.frameCount > 0 && captcha.tokenLength > 0)) {
    status = 'blocked_captcha';
    confidence = Math.max(confidence, 0.78);
    evidence.push(`captcha_frames:${captcha.frameCount}`);
    if (captcha.tokenLength > 0) {
      evidence.push(`captcha_token_present:${captcha.tokenLength}`);
    }
  } else if (confidence >= 0.8) {
    status = 'confirmed_submitted';
  } else if (confidence >= 0.55 || input.finalState === 'submitted' || input.monitorState === 'submitted') {
    status = 'likely_submitted';
    confidence = Math.max(confidence, 0.6);
  } else if (input.reasonCode === 'SUBMIT_CONFIRMATION_MISSING' || input.monitorState === 'timeout') {
    status = 'not_submitted';
    confidence = Math.max(confidence, 0.52);
  } else {
    status = 'unknown';
  }

  return {
    status,
    confidence: clampConfidence(confidence),
    finalUrl: surface.url || input.page.url(),
    monitorState: input.monitorState,
    evidence,
    networkEvents: input.networkEvents.slice(-12).map((event) => ({
      method: event.method,
      status: event.status,
      url: shortenUrl(event.url),
      isLikelySubmit: event.isLikelySubmit
    }))
  };
}

async function refillAshbyCoreMissingFields(input: {
  page: Page;
  profile: Profile;
  resumePath?: string;
  notes: string[];
  filledFields: string[];
  fields: AshbyCoreFieldKey[];
}): Promise<AshbyCoreFieldKey[]> {
  const unresolved: AshbyCoreFieldKey[] = [];
  const fullName = input.profile.personal.fullName.trim();
  const split = splitName(fullName);
  const phone = input.profile.personal.phone.trim();
  const linkedin = normalizeUrlValue((input.profile.personal.linkedinUrl || '').trim());

  const markFilled = (key: string): void => {
    if (!input.filledFields.includes(key)) {
      input.filledFields.push(key);
    }
  };

  for (const field of input.fields) {
    if (field === 'full_name') {
      let ok = false;
      if (fullName) {
        const byLabel = await fillRequiredInputByLabel(input.page, /full name|legal name|^name$/i, fullName);
        const bySelector = await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.fullName, fullName);
        const hiddenFull = await setInputValueBySelectorsAllowHidden(
          input.page,
          [
            ...ASHBY_CORE_FIELD_SELECTORS.fullName,
            'input[type="hidden"][name*="name" i]',
            'input[type="hidden"][id*="name" i]',
            'input[name*="systemfield_name" i]',
            'input[id*="systemfield_name" i]'
          ],
          fullName
        );
        const firstFilled = split.first
          ? await setInputValueBySelectorsAllowHidden(
              input.page,
              [
                ...ASHBY_CORE_FIELD_SELECTORS.firstName,
                'input[type="hidden"][name*="first" i]',
                'input[type="hidden"][id*="first" i]'
              ],
              split.first
            )
          : false;
        const lastFilled = split.last
          ? await setInputValueBySelectorsAllowHidden(
              input.page,
              [
                ...ASHBY_CORE_FIELD_SELECTORS.lastName,
                'input[type="hidden"][name*="last" i]',
                'input[type="hidden"][id*="last" i]'
              ],
              split.last
            )
          : false;
        ok =
          byLabel ||
          bySelector ||
          hiddenFull ||
          (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.fullName)) ||
          (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.firstName)) ||
          (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.lastName)) ||
          (firstFilled && lastFilled);
      }
      if (ok) {
        markFilled('firstName');
        markFilled('lastName');
      } else {
        unresolved.push(field);
      }
      continue;
    }

    if (field === 'phone') {
      let ok = false;
      if (phone) {
        const candidates = buildAshbyPhoneCandidates(phone);
        for (const candidate of candidates) {
          const byLabel = await fillRequiredInputByLabel(input.page, /^phone|mobile|cell/i, candidate);
          const bySelector = await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.phone, candidate);
          const byHidden = await setInputValueBySelectorsAllowHidden(
            input.page,
            [
              ...ASHBY_CORE_FIELD_SELECTORS.phone,
              'input[type="hidden"][name*="phone" i]',
              'input[type="hidden"][id*="phone" i]',
              'input[name*="systemfield_phone" i]',
              'input[id*="systemfield_phone" i]'
            ],
            candidate
          );
          if (
            byLabel ||
            bySelector ||
            byHidden ||
            (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.phone))
          ) {
            ok = true;
            input.notes.push(`Ashby targeted refill populated Phone using ${candidate}.`);
            break;
          }
        }
      }
      if (ok) {
        markFilled('phone');
      } else {
        unresolved.push(field);
      }
      continue;
    }

    if (field === 'linkedin') {
      const value = linkedin || normalizeUrlValue((input.profile.personal.githubUrl || '').trim());
      let ok = false;
      if (value) {
        const byLabel = await fillRequiredInputByLabel(input.page, /linkedin|linked in/i, value);
        const bySelector = await setInputValueBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.linkedin, value);
        const byHidden = await setInputValueBySelectorsAllowHidden(
          input.page,
          [
            ...ASHBY_CORE_FIELD_SELECTORS.linkedin,
            'input[type="url"][name*="linkedin" i]',
            'input[type="url"][id*="linkedin" i]',
            'input[type="hidden"][name*="linkedin" i]',
            'input[type="hidden"][id*="linkedin" i]',
            'input[name*="systemfield_linkedin" i]',
            'input[id*="systemfield_linkedin" i]'
          ],
          value
        );
        ok =
          byLabel ||
          bySelector ||
          byHidden ||
          (await isInputPopulatedBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.linkedin));
      }
      if (ok) {
        markFilled('linkedinUrl');
      } else {
        unresolved.push(field);
      }
      continue;
    }

    if (field === 'resume') {
      let ok = false;
      if (!(await isResumeAttached(input.page, ASHBY_CORE_FIELD_SELECTORS.resume)) && input.resumePath) {
        ok = await uploadResumeBySelectors(input.page, ASHBY_CORE_FIELD_SELECTORS.resume, input.resumePath);
      }
      ok = ok || (await isResumeAttached(input.page, ASHBY_CORE_FIELD_SELECTORS.resume));
      if (ok) {
        markFilled('resumeUpload');
      } else {
        unresolved.push(field);
      }
    }
  }

  return unresolved;
}

function shouldSkipContactField(label: string): boolean {
  return /first name|last name|email|phone|resume|cv|upload/i.test(label);
}

function isLowSignalQuestionLabel(label: string): boolean {
  const normalized = normalizeFieldText(label);
  if (!normalized || normalized.length < 3) {
    return true;
  }
  return /^(yes|no|true|false|n\/a|na|none|other|unknown)$/i.test(normalized);
}

function chooseDemographicFallback(options: string[]): string {
  const preferred = options.find((option) =>
    /prefer not|decline|do not wish|not disclose|not specified|unknown|self-identify|self identify/i.test(option)
  );
  return preferred || options[0] || '';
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
  if (answerTokens.size > 0 && optionTokens.length > 0) {
    const overlap = optionTokens.filter((token) => answerTokens.has(token)).length;
    const ratio = overlap / Math.max(answerTokens.size, optionTokens.length);
    if (ratio > 0) {
      return {
        score: Math.min(0.82, 0.45 + ratio * 0.4),
        method: 'token_overlap'
      };
    }
  }
  return { score: 0, method: 'no_match' };
}

function resolveOptionsFromAnswer(answer: string, options: string[]): {
  pick: string;
  method: string;
  confidence: number;
} {
  const chunks = answer
    .split(/[;,]/g)
    .map((item) => item.trim())
    .filter(Boolean);
  const queries = chunks.length > 0 ? chunks : [answer];

  let best = { pick: options[0] || '', score: 0, method: 'best_effort_first' };
  for (const query of queries) {
    for (const option of options) {
      const scored = scoreOptionMatch(query, option);
      if (scored.score > best.score) {
        best = {
          pick: option,
          score: scored.score,
          method: scored.method
        };
      }
    }
  }

  if (best.score < 0.45 && options.length > 0) {
    const normalizedAnswer = normalizeFieldText(answer);
    const hasYesNoOptions = options.some((option) => /\byes\b/i.test(option)) && options.some((option) => /\bno\b/i.test(option));
    if (hasYesNoOptions) {
      if (/\bno\b|not|never|without|won't|do not|don't/.test(normalizedAnswer)) {
        const noOption = options.find((option) => /\bno\b|do not|don't|not/.test(normalizeFieldText(option)));
        if (noOption) {
          return {
            pick: noOption,
            method: 'best_effort_yes_no_no',
            confidence: 0.52
          };
        }
      }
      if (/\byes\b|can|will|able|authorized|eligible/.test(normalizedAnswer)) {
        const yesOption = options.find((option) => /\byes\b|can|will|authorized|eligible/.test(normalizeFieldText(option)));
        if (yesOption) {
          return {
            pick: yesOption,
            method: 'best_effort_yes_no_yes',
            confidence: 0.52
          };
        }
      }
    }
    return {
      pick: best.pick,
      method: 'best_effort_low_confidence',
      confidence: Math.max(0.35, best.score)
    };
  }

  return {
    pick: best.pick,
    method: best.method,
    confidence: best.score
  };
}

function classifyAshbyField(
  label: string,
  options: string[]
): 'demographic' | 'authorization' | 'sponsorship' | 'relocation' | 'generic' {
  const normalized = normalizeFieldText(label);
  if (/gender|hispanic|latino|veteran|disability|race|ethnicity/.test(normalized)) {
    return 'demographic';
  }
  if (/legally authorized|authorized to work|eligible to work/.test(normalized)) {
    return 'authorization';
  }
  if (/require sponsorship|need sponsorship|visa sponsorship/.test(normalized)) {
    return 'sponsorship';
  }
  if (/relocat|relocation|willing to move|open to move|move for|move to/.test(normalized)) {
    return 'relocation';
  }
  if (options.length > 0 && options.every((option) => /male|female|race|ethnicity|veteran|disability/i.test(option))) {
    return 'demographic';
  }
  return 'generic';
}

function inferAshbyQuestionType(
  label: string,
  options: string[],
  classifier: 'demographic' | 'authorization' | 'sponsorship' | 'relocation' | 'generic'
): 'boolean' | 'single_select' {
  if (classifier === 'authorization' || classifier === 'sponsorship' || classifier === 'relocation') {
    return 'boolean';
  }
  if (classifier === 'demographic') {
    return 'single_select';
  }
  if (/authorized|sponsorship|eligible|citizen|visa/.test(normalizeFieldText(label))) {
    return 'boolean';
  }
  return 'single_select';
}

async function isLocatorPressed(locator: Locator): Promise<boolean> {
  const ariaPressed = ((await locator.getAttribute('aria-pressed').catch(() => null)) || '').toLowerCase();
  const ariaChecked = ((await locator.getAttribute('aria-checked').catch(() => null)) || '').toLowerCase();
  const dataSelected = ((await locator.getAttribute('data-selected').catch(() => null)) || '').toLowerCase();
  return ariaPressed === 'true' || ariaChecked === 'true' || dataSelected === 'true';
}

async function persistAshbyQuestionAnswer(input: {
  persistence: AutomationApplyContext['persistence'];
  jobId: string;
  questionLabel: string;
  decision: Awaited<ReturnType<typeof answerFormQuestion>>;
  options: string[];
}): Promise<void> {
  if (!input.persistence.applicationId) {
    return;
  }
  await logQuestionAnswer({
    applicationId: input.persistence.applicationId,
    runId: input.persistence.runId,
    jobId: input.jobId,
    rawLabel: input.questionLabel,
    normalizedLabel: input.decision.questionKey,
    fieldType: input.decision.type,
    options: input.options,
    answerText: input.decision.answer,
    source: input.decision.source,
    rawLlmOutput: input.decision.rawLlmOutput,
    confidence: input.decision.confidence,
    action: input.decision.action,
    reason: input.decision.reason,
    fieldClassifier: input.decision.fieldClassifier,
    selectionMethod: input.decision.selectionMethod,
    matchConfidence: input.decision.matchConfidence
  });
}

async function readAshbyQuestionLabel(container: Locator): Promise<string> {
  const candidateSelectors = [
    'legend',
    'label',
    'h2',
    'h3',
    'h4',
    '[data-testid*="prompt" i]',
    '[data-testid*="question" i]',
    '[class*="prompt"]',
    '[class*="question"]'
  ];
  for (const selector of candidateSelectors) {
    const node = container.locator(selector).first();
    if ((await node.count()) === 0 || !(await node.isVisible().catch(() => false))) {
      continue;
    }
    const text = cleanQuestionLabel((await node.textContent().catch(() => '')) || '');
    if (text && !isLowSignalQuestionLabel(text)) {
      return text;
    }
  }
  return '';
}

async function answerAshbyButtonChoiceQuestions(input: {
  page: Page;
  jobRecord: JobRecord;
  profile: Profile;
  persistence: AutomationApplyContext['persistence'];
  existingAnswers: AnswerEntry[];
}): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];
  const seenQuestionKeys = new Set(
    input.existingAnswers.map((entry) => canonicalFieldKey(entry.question || '')).filter(Boolean)
  );
  const seenGroupKeys = new Set<string>();
  const containers = input.page.locator(
    [
      'fieldset',
      '[role="radiogroup"]',
      '[data-testid*="question" i]',
      '[class*="question"]',
      '[class*="application-form-field"]'
    ].join(', ')
  );
  const containerCount = Math.min(await containers.count(), 120);

  for (let index = 0; index < containerCount; index += 1) {
    const container = containers.nth(index);
    if (!(await container.isVisible().catch(() => false))) {
      continue;
    }

    const label = await readAshbyQuestionLabel(container);
    if (!label || shouldSkipContactField(label)) {
      continue;
    }
    const questionKey = canonicalFieldKey(label);
    if (!questionKey || seenQuestionKeys.has(questionKey)) {
      continue;
    }

    const buttons = container.locator('button, [role="button"]');
    const buttonCount = Math.min(await buttons.count(), 16);
    if (buttonCount < 2) {
      continue;
    }

    const optionModels: Array<{ text: string; index: number; selected: boolean }> = [];
    for (let buttonIndex = 0; buttonIndex < buttonCount; buttonIndex += 1) {
      const button = buttons.nth(buttonIndex);
      if (
        !(await button.isVisible().catch(() => false)) ||
        !(await button.isEnabled().catch(() => false))
      ) {
        continue;
      }
      const text = cleanQuestionLabel(
        ((await button.textContent().catch(() => '')) || (await button.getAttribute('aria-label').catch(() => '')) || '')
      );
      if (
        !text ||
        text.length > 90 ||
        /submit|review|continue|next|back|apply|upload|browse|choose file|resume|cv|remove|delete|cancel/i.test(text)
      ) {
        continue;
      }
      optionModels.push({
        text,
        index: buttonIndex,
        selected: await isLocatorPressed(button)
      });
    }

    const options = [...new Set(optionModels.map((item) => item.text))];
    if (options.length < 2 || options.length > 8) {
      continue;
    }
    const groupKey = `${questionKey}:${options.map((option) => canonicalFieldKey(option)).join('|')}`;
    if (seenGroupKeys.has(groupKey)) {
      continue;
    }
    seenGroupKeys.add(groupKey);

    const classifier = classifyAshbyField(label, options);
    const questionType = inferAshbyQuestionType(label, options, classifier);
    const longAnswers = [...input.existingAnswers, ...entries]
      .filter((entry) => entry.type === 'free_text_long')
      .map((entry) => entry.answer);
    const decision = await answerFormQuestion(
      {
        label,
        type: questionType,
        options,
        fieldClassifier: classifier !== 'generic' ? classifier : undefined,
        existingLongAnswers: longAnswers,
        preferRagLlm: true
      },
      input.jobRecord,
      input.profile
    );

    const resolved = resolveOptionsFromAnswer(decision.answer, options);
    let chosen = resolved.pick;
    let selectionMethod = resolved.method;
    let matchConfidence = resolved.confidence;
    if (classifier === 'demographic' && matchConfidence < 0.45) {
      const fallback = chooseDemographicFallback(options);
      if (fallback) {
        chosen = fallback;
        selectionMethod = 'demographic_fallback';
        matchConfidence = 0.86;
      }
    }

    const explicitModel = optionModels.find(
      (item) => normalizeFieldText(item.text) === normalizeFieldText(decision.answer)
    );
    const resolvedModel = chosen
      ? optionModels.find((item) => normalizeFieldText(item.text) === normalizeFieldText(chosen))
      : undefined;
    const chosenModel = explicitModel ?? resolvedModel ?? optionModels[0];
    if (!chosenModel) {
      continue;
    }
    if (!chosenModel.selected) {
      await buttons.nth(chosenModel.index).click().catch(() => undefined);
      await input.page.waitForTimeout(120);
    }

    const finalDecision = {
      ...decision,
      answer: chosenModel.text,
      action: 'filled' as const,
      confidence:
        classifier === 'demographic'
          ? Math.max(decision.confidence ?? 0.6, 0.86)
          : decision.confidence,
      fieldClassifier: classifier !== 'generic' ? classifier : decision.fieldClassifier,
      selectionMethod: selectionMethod || decision.selectionMethod,
      matchConfidence: Math.max(decision.matchConfidence ?? 0, matchConfidence)
    };

    await persistAshbyQuestionAnswer({
      persistence: input.persistence,
      jobId: input.jobRecord.id,
      questionLabel: label,
      decision: finalDecision,
      options
    });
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
    seenQuestionKeys.add(questionKey);
  }

  return entries;
}

export async function applyToAshbyPortalJob(input: AutomationApplyContext): Promise<LinkedInSimulationResult> {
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
  let submissionVerification: LinkedInSimulationResult['submissionVerification'];
  let monitorState: AshbySubmissionMonitorState | undefined;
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

      consentActions.push(...(await safeClearConsentOverlays(page, notes)));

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
          consentActions.push(...(await safeClearConsentOverlays(page, notes)));
          notes.push(`Ashby adapter opened ${resolved.source} posting "${resolved.title}".`);
        }
        formReady = await hasAshbyApplicationForm(page);
      }

      if (!formReady && (await clickApplyEntry(page))) {
        consentActions.push(...(await safeClearConsentOverlays(page, notes)));
        formReady = await hasAshbyApplicationForm(page);
      }

      if (!formReady) {
        state = 'skipped';
        reasonCode = 'APPLY_ENTRY_NOT_FOUND';
        notes.push('Ashby adapter could not locate an application form on the current page.');
        detectedButtons = await safeDetectButtons(page, notes);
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
      await ensureAshbyCoreRequiredFields({
        page,
        profile: input.profile,
        resumePath: input.resumePath,
        notes,
        filledFields
      });
      const answeredAshbyButtons = await answerAshbyButtonChoiceQuestions({
        page,
        jobRecord,
        profile: input.profile,
        persistence: input.persistence,
        existingAnswers: questionAnswers
      });
      if (answeredAshbyButtons.length > 0) {
        questionAnswers.push(...answeredAshbyButtons);
        notes.push(`Answered ${answeredAshbyButtons.length} Ashby button-choice question(s).`);
      }
      const reviewRequiredAnswers = [
        ...fillResult.reviewRequiredAnswers,
        ...answeredAshbyButtons.filter((entry) => entry.action === 'needs_review')
      ];

      let validationSnapshot = await collectAshbyValidationSnapshot(page, notes);
      if (validationSnapshot.coreMissingFields.length > 0) {
        await ensureAshbyCoreRequiredFields({
          page,
          profile: input.profile,
          resumePath: input.resumePath,
          notes,
          filledFields
        });
        const unresolved = await refillAshbyCoreMissingFields({
          page,
          profile: input.profile,
          resumePath: input.resumePath,
          notes,
          filledFields,
          fields: validationSnapshot.coreMissingFields
        });
        if (unresolved.length > 0) {
          notes.push(`Ashby targeted refill unresolved core fields: ${unresolved.join(', ')}`);
        }
        validationSnapshot = await collectAshbyValidationSnapshot(page, notes);
      }
      if (validationSnapshot.missingLabels.length > 0) {
        const unresolvedProfileFill = await fillAshbyMissingRequiredFieldsFromProfile({
          page,
          profile: input.profile,
          missingLabels: validationSnapshot.missingLabels,
          notes
        });
        if (unresolvedProfileFill.length > 0) {
          notes.push(`Ashby profile-fill unresolved required labels: ${unresolvedProfileFill.join(' | ')}`);
        }
        validationSnapshot = await collectAshbyValidationSnapshot(page, notes);
      }
      if (validationSnapshot.validationErrors.length > 0) {
        notes.push(`Ashby validation errors before submit: ${validationSnapshot.validationErrors.join(' | ')}`);
      }
      if (validationSnapshot.missingLabels.length > 0) {
        notes.push(`Ashby required field(s) still empty: ${validationSnapshot.missingLabels.join(' | ')}`);
      }

      detectedButtons = await safeDetectButtons(page, notes);
      reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
      portalStepState = await classifyPortalStepState(page, detectedButtons, reachedApply);

      const shouldAutoSubmit =
        input.runConfig.mode !== 'review' &&
        !input.runConfig.dryRun &&
        input.runConfig.confirmNonDryRunSubmission &&
        reviewRequiredAnswers.length === 0 &&
        validationSnapshot.missingLabels.length === 0 &&
        validationSnapshot.validationErrors.length === 0;

      if (!shouldAutoSubmit) {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        if (reviewRequiredAnswers.length > 0) {
          reasonCode = 'LOW_CONFIDENCE_ANSWERS';
        } else if (validationSnapshot.validationErrors.length > 0 || validationSnapshot.missingLabels.length > 0) {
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

      const submissionNetworkMonitor = startAshbySubmissionNetworkMonitor(page);
      try {
        const submitResult = await clickAshbySubmitButton(page);
        submitAttempts.push(...submitResult.attempts);
        if (!submitResult.label) {
          state = reachedReviewStep ? 'waiting_review' : 'in_progress';
          reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
          notes.push('Ashby adapter could not find a visible submit button.');
          return;
        }

        notes.push(`Ashby submit action clicked (${submitResult.label}) in autonomous mode.`);
        consentActions.push(...(await safeClearConsentOverlays(page, notes)));

        let monitored: AshbySubmissionMonitorState = 'timeout';
        try {
          monitored = await monitorAshbySubmissionState(page, notes);
          monitorState = monitored;
        } catch (error) {
          notes.push(`Ashby submission monitor degraded: ${error instanceof Error ? error.message : String(error)}`);
        }
        if (monitored === 'submitted') {
          state = 'submitted';
          reasonCode = undefined;
        } else {
          let postSubmitSnapshot = await collectAshbyValidationSnapshot(page, notes);

          if (postSubmitSnapshot.coreMissingFields.length > 0) {
            notes.push(
              `Ashby submit response reported missing core fields: ${postSubmitSnapshot.missingLabels.join(' | ')}. Retrying targeted refill before final classification.`
            );
            await ensureAshbyCoreRequiredFields({
              page,
              profile: input.profile,
              resumePath: input.resumePath,
              notes,
              filledFields
            });
            const unresolved = await refillAshbyCoreMissingFields({
              page,
              profile: input.profile,
              resumePath: input.resumePath,
              notes,
              filledFields,
              fields: postSubmitSnapshot.coreMissingFields
            });
            if (unresolved.length > 0) {
              notes.push(`Ashby targeted refill unresolved fields after submit: ${unresolved.join(', ')}`);
            }

            const retrySubmit = await clickAshbySubmitButton(page);
            submitAttempts.push(...retrySubmit.attempts);
            if (retrySubmit.label) {
              notes.push(`Ashby retry submit clicked (${retrySubmit.label}) after targeted refill.`);
              consentActions.push(...(await safeClearConsentOverlays(page, notes)));
              try {
                monitored = await monitorAshbySubmissionState(page, notes);
                monitorState = monitored;
              } catch (error) {
                notes.push(
                  `Ashby retry submission monitor degraded: ${error instanceof Error ? error.message : String(error)}`
                );
              }
              if (monitored === 'submitted') {
                state = 'submitted';
                reasonCode = undefined;
              }
            } else {
              notes.push('Ashby retry submit button not found after targeted refill.');
            }

            if (state !== 'submitted') {
              postSubmitSnapshot = await collectAshbyValidationSnapshot(page, notes);
            }
          }
          if (state !== 'submitted' && postSubmitSnapshot.missingLabels.length > 0) {
            const unresolvedProfileFill = await fillAshbyMissingRequiredFieldsFromProfile({
              page,
              profile: input.profile,
              missingLabels: postSubmitSnapshot.missingLabels,
              notes
            });
            if (unresolvedProfileFill.length > 0) {
              notes.push(`Ashby post-submit profile-fill unresolved labels: ${unresolvedProfileFill.join(' | ')}`);
            }

            const retrySubmit = await clickAshbySubmitButton(page);
            submitAttempts.push(...retrySubmit.attempts);
            if (retrySubmit.label) {
              notes.push(`Ashby retry submit clicked (${retrySubmit.label}) after profile-field correction.`);
              consentActions.push(...(await safeClearConsentOverlays(page, notes)));
              try {
                monitored = await monitorAshbySubmissionState(page, notes);
                monitorState = monitored;
              } catch (error) {
                notes.push(
                  `Ashby post-profile retry monitor degraded: ${error instanceof Error ? error.message : String(error)}`
                );
              }
              if (monitored === 'submitted') {
                state = 'submitted';
                reasonCode = undefined;
              } else {
                postSubmitSnapshot = await collectAshbyValidationSnapshot(page, notes);
              }
            } else {
              notes.push('Ashby retry submit button not found after profile-field correction.');
              postSubmitSnapshot = await collectAshbyValidationSnapshot(page, notes);
            }
          }

          if (state !== 'submitted' && (postSubmitSnapshot.validationErrors.length > 0 || postSubmitSnapshot.missingLabels.length > 0)) {
            state = 'waiting_review';
            reasonCode = 'SUBMIT_VALIDATION_ERRORS';
            if (postSubmitSnapshot.validationErrors.length > 0) {
              notes.push(`Ashby submit validation errors: ${postSubmitSnapshot.validationErrors.join(' | ')}`);
            }
            if (postSubmitSnapshot.missingLabels.length > 0) {
              notes.push(`Ashby required field(s) still missing after submit: ${postSubmitSnapshot.missingLabels.join(' | ')}`);
            }
          } else if (state !== 'submitted' && monitored === 'captcha_pending') {
            state = 'waiting_review';
            reasonCode = 'CAPTCHA_DETECTED';
            notes.push('Ashby submission is waiting on CAPTCHA completion.');
          } else if (state !== 'submitted') {
            state = reachedReviewStep ? 'waiting_review' : 'in_progress';
            reasonCode = 'SUBMIT_CONFIRMATION_MISSING';
            notes.push('Ashby submit was clicked, but no confirmation marker was detected.');
          }
        }
      } finally {
        submissionNetworkMonitor.stop();
        submissionVerification = await buildAshbySubmissionVerification({
          page,
          notes,
          monitorState,
          networkEvents: submissionNetworkMonitor.events,
          finalState: state,
          reasonCode
        });
        notes.push(
          `Ashby submission verification: ${submissionVerification?.status || 'unknown'} (confidence ${
            submissionVerification?.confidence?.toFixed(2) || '0.00'
          }).`
        );
        if (
          state !== 'submitted' &&
          submissionVerification &&
          submissionVerification.status === 'confirmed_submitted'
        ) {
          state = 'submitted';
          reasonCode = undefined;
          notes.push('Upgraded Ashby result to submitted based on high-confidence verification signals.');
        }
      }

      detectedButtons = await safeDetectButtons(page, notes);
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
    submissionVerification,
    consentActions,
    notes
  };
}

export const ashbyAdapter: PortalAutomationAdapter = {
  platform: 'ashby',
  apply: async (context: AutomationApplyContext) =>
    applyToAshbyPortalJob({
      ...context,
      job: {
        ...context.job,
        platform: 'ashby'
      }
    })
};
