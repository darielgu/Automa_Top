import type { Page } from 'playwright-core';
import type {
  ApplyRunConfig,
  FormQuestionType,
  JobContext,
  JobRecord,
  LinkedInSimulationResult,
  Profile
} from '../../../shared/types';
import { answerFormQuestion } from '../answers/formAnswerEngine';
import { logQuestionAnswer } from '../pipelineService';
import { isSensitiveQuestion } from '../policy/policyService';
import { launchBrowser, setRunning, withPage } from './automationService';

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

async function clickEasyApply(page: Page): Promise<boolean> {
  const candidates = [
    'button:has-text("Easy Apply")',
    '[aria-label*="Easy Apply"]',
    'button.jobs-apply-button'
  ];

  for (const selector of candidates) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0) {
      continue;
    }
    if (!(await button.isVisible())) {
      continue;
    }
    await button.click();
    await page.waitForTimeout(900);
    return true;
  }

  return false;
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

async function clickEasyApplyFromSearchResults(
  page: Page,
  notes: string[],
  originalJobUrl: string
): Promise<boolean> {
  if (!/linkedin\.com\/jobs\/search/i.test(originalJobUrl)) {
    return false;
  }

  const candidates = await collectLinkedInSearchCandidateUrls(page, 12);
  if (candidates.length === 0) {
    notes.push('LinkedIn search page had no visible /jobs/view/ candidates.');
    return false;
  }

  notes.push(`LinkedIn search fallback found ${candidates.length} candidate job links.`);
  for (const candidate of candidates) {
    await page.goto(candidate, {
      waitUntil: 'domcontentloaded',
      timeout: 30_000
    });
    await page.waitForTimeout(900);
    if (await clickEasyApply(page)) {
      notes.push(`Opened Easy Apply from search result: ${candidate}`);
      return true;
    }
  }

  notes.push('LinkedIn search fallback exhausted candidates without Easy Apply.');
  return false;
}

async function detectButtons(page: Page): Promise<string[]> {
  const buttons = page.locator('button');
  const count = Math.min(await buttons.count(), 40);
  const labels: string[] = [];

  for (let i = 0; i < count; i += 1) {
    const item = buttons.nth(i);
    if (!(await item.isVisible())) {
      continue;
    }
    const label = (await item.innerText()).trim();
    if (label) {
      labels.push(label);
    }
  }

  return [...new Set(labels)].slice(0, 12);
}

async function clickSubmitButton(page: Page): Promise<string | null> {
  const selectors = [
    'button:has-text("Submit application")',
    'button:has-text("Submit Application")',
    'button:has-text("Send application")',
    'button:has-text("Submit")',
    'button[aria-label*="Submit"]'
  ];

  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label = ((await button.innerText()) || '').trim() || selector;
    await button.click();
    await page.waitForTimeout(1400);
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

  if (/cover letter|why .* fit|motivation|additional information/.test(normalized)) {
    return 'free_text_long';
  }

  return 'free_text_short';
}

function cleanQuestionLabel(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim();
}

function shouldSkipContactField(label: string): boolean {
  return /first name|last name|email|phone|city|location/i.test(label);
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
    rawLlmOutput: decision.rawLlmOutput
  });
}

async function answerTextInputs(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const textInputs = page.locator('input[type="text"], input[type="number"], textarea');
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
      source: decision.source
    });
  }

  return entries;
}

async function answerSelectInputs(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const selects = page.locator('select');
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

    const selection = decision.answer.split(',').map((item) => item.trim()).filter(Boolean);
    await field
      .selectOption({ label: selection[0] || decision.answer })
      .catch(async () => {
        await field.selectOption({ value: selection[0] || decision.answer }).catch(async () => {
          await field.selectOption({ index: 1 });
        });
      });

    await persistQuestionAnswer(persistence, jobRecord.id, label, decision, options);
    entries.push({
      question: label,
      answer: decision.answer,
      type: decision.type,
      source: decision.source
    });
  }

  return entries;
}

async function answerYesNoRadios(
  page: Page,
  jobRecord: JobRecord,
  profile: Profile,
  persistence: AnswerPersistenceContext
): Promise<AnswerEntry[]> {
  const entries: AnswerEntry[] = [];

  const radios = page.locator('input[type="radio"]');
  const radioCount = Math.min(await radios.count(), 30);
  const groups = new Map<string, { label: string; options: string[] }>();

  for (let i = 0; i < radioCount; i += 1) {
    const radio = radios.nth(i);
    if (!(await radio.isVisible()) || !(await radio.isEnabled())) {
      continue;
    }

    const name = (await radio.getAttribute('name')) || `radio_${i}`;
    const label = cleanQuestionLabel((await radio.getAttribute('aria-label')) || name);
    if (shouldSkipContactField(label)) {
      continue;
    }

    const option = cleanQuestionLabel((await radio.getAttribute('value')) || '');
    if (!groups.has(name)) {
      groups.set(name, { label, options: [] });
    }
    if (option) {
      groups.get(name)?.options.push(option);
    }
  }

  for (const [name, group] of groups.entries()) {
    const uniqueOptions = [...new Set(group.options)];
    if (uniqueOptions.length === 0) {
      continue;
    }

    const decision = await answerFormQuestion(
      {
        label: group.label,
        type: 'boolean',
        options: uniqueOptions
      },
      jobRecord,
      profile
    );

    const target = page
      .locator(`input[type="radio"][name="${name}"][value="${decision.answer}"]`)
      .first();
    if ((await target.count()) > 0 && (await target.isVisible())) {
      await target.click();
      await persistQuestionAnswer(persistence, jobRecord.id, group.label, decision, uniqueOptions);
      entries.push({
        question: group.label,
        answer: decision.answer,
        type: decision.type,
        source: decision.source
      });
      continue;
    }

    const fallback = page.locator(`input[type="radio"][name="${name}"]`).first();
    if ((await fallback.count()) > 0 && (await fallback.isVisible())) {
      await fallback.click();
      await persistQuestionAnswer(persistence, jobRecord.id, group.label, decision, uniqueOptions);
      entries.push({
        question: group.label,
        answer: decision.answer,
        type: decision.type,
        source: decision.source
      });
    }
  }

  return entries;
}

export async function applyToJob(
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
      pageTitle = await page.title();

      reachedEasyApply = await clickEasyApply(page);
      if (!reachedEasyApply) {
        reachedEasyApply = await clickEasyApplyFromSearchResults(page, notes, job.url);
      }

      pageTitle = await page.title();
      if (!reachedEasyApply) {
        state = 'skipped';
        reasonCode = 'EASY_APPLY_NOT_FOUND';
        notes.push('Easy Apply button was not found. Make sure URL is an Easy Apply job page.');
        return;
      }

      await page.waitForTimeout(1200);

      const fullName = profile.personal.fullName.trim();
      const firstName = fullName.split(/\s+/).slice(0, 1).join(' ');
      const lastName = fullName.split(/\s+/).slice(1).join(' ');

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=firstName i]', 'input[id*=firstName i]', 'input[aria-label*="first name" i]'],
          firstName
        )
      ) {
        filledFields.push('firstName');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=lastName i]', 'input[id*=lastName i]', 'input[aria-label*="last name" i]'],
          lastName
        )
      ) {
        filledFields.push('lastName');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=email i]', 'input[id*=email i]', 'input[aria-label*="email" i]'],
          profile.personal.email
        )
      ) {
        filledFields.push('email');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=phone i]', 'input[id*=phone i]', 'input[aria-label*="phone" i]'],
          profile.personal.phone
        )
      ) {
        filledFields.push('phone');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=city i]', 'input[id*=city i]', 'input[aria-label*="city" i]'],
          profile.personal.location
        )
      ) {
        filledFields.push('location');
      }

      if (resumePath) {
        const fileInput = page.locator('input[type="file"]').first();
        if ((await fileInput.count()) > 0) {
          await fileInput.setInputFiles(resumePath);
          filledFields.push('resumeUpload');
          notes.push('Resume uploaded to first detected file input.');
        } else {
          notes.push('No file input detected in first Easy Apply step.');
        }
      } else {
        notes.push('No resume file was selected; skipped upload.');
      }

      const answeredText = await answerTextInputs(page, jobRecord, profile, persistence);
      const answeredSelect = await answerSelectInputs(page, jobRecord, profile, persistence);
      const answeredRadio = await answerYesNoRadios(page, jobRecord, profile, persistence);
      questionAnswers.push(...answeredText, ...answeredSelect, ...answeredRadio);
      if (questionAnswers.length > 0) {
        notes.push(`Answered ${questionAnswers.length} screening questions.`);
      }

      const sensitive = questionAnswers.filter((entry) => isSensitiveQuestion(entry.question));
      if (sensitive.length > 0) {
        notes.push(`Sensitive questions detected: ${sensitive.length}.`);
      }

      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /review|next|submit/i.test(label));
      const shouldAutoSubmit =
        runConfig.mode !== 'review' &&
        !runConfig.dryRun &&
        runConfig.confirmNonDryRunSubmission;

      if (shouldAutoSubmit) {
        const submitLabel = await clickSubmitButton(page);
        if (submitLabel) {
          state = 'submitted';
          notes.push(`Submit action clicked (${submitLabel}) in non-dry-run autonomous mode.`);
        } else {
          state = reachedReviewStep ? 'waiting_review' : 'in_progress';
          reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
          notes.push(
            'Autonomous submit was requested, but no submit button was found on the current step.'
          );
        }
      } else {
        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        if (detectedButtons.some((label) => /submit/i.test(label))) {
          notes.push('Submit action detected and deferred to review/dry-run policy.');
        } else if (detectedButtons.some((label) => /next|review/i.test(label))) {
          notes.push('Reached a pre-submit step (Next/Review visible).');
        } else {
          notes.push('Could not confidently locate Next/Review/Submit buttons.');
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
    success: reachedEasyApply && state !== 'failed',
    jobId: job.id,
    jobUrl: job.url,
    runId: persistence.runId,
    applicationId: persistence.applicationId,
    pageTitle,
    reachedEasyApply,
    reachedReviewStep,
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
