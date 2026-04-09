import type { Page } from 'playwright-core';
import type {
  ApplyRunConfig,
  JobContext,
  LinkedInSimulationResult,
  Profile
} from '../../../shared/types';
import { setRunning, launchBrowser, withPage } from './automationService';
import { applyToJob } from './linkedinAutomation';

interface ResumeDescriptor {
  id: string;
  label: string;
  source?: 'base' | 'tailored';
}

interface AnswerPersistenceContext {
  runId?: string;
  applicationId?: string;
}

interface WorkdayLoginOptions {
  allowed: boolean;
  email?: string;
  password?: string;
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

async function detectButtons(page: Page): Promise<string[]> {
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

async function clickSubmitButton(page: Page): Promise<string | null> {
  const selectors = [
    'button:has-text("Submit application")',
    'button:has-text("Submit Application")',
    'button:has-text("Send application")',
    'button:has-text("Submit")',
    'button[aria-label*="Submit"]',
    'input[type="submit"][value*="Submit"]'
  ];

  for (const selector of selectors) {
    const button = page.locator(selector).first();
    if ((await button.count()) === 0 || !(await button.isVisible()) || !(await button.isEnabled())) {
      continue;
    }
    const label =
      ((await button.textContent()) || '').trim() ||
      ((await button.getAttribute('value')) || '').trim() ||
      selector;
    await button.click();
    await page.waitForTimeout(1400);
    return label;
  }

  return null;
}

async function clickApplyEntry(page: Page): Promise<boolean> {
  const selectors = [
    'button:has-text("Apply now")',
    'button:has-text("Apply")',
    'button:has-text("Start application")',
    'a:has-text("Apply")',
    'input[type="submit"][value*="Apply"]'
  ];

  for (const selector of selectors) {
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

function atsJobSelectorsForPlatform(platform: JobContext['platform']): string[] {
  if (platform === 'greenhouse') {
    return ['a[href*="/jobs/"]'];
  }
  if (platform === 'lever') {
    return ['a[href*="jobs.lever.co"]', 'a[href*="/lever.co/"]'];
  }
  if (platform === 'ashby') {
    return ['a[href*="/jobs/"]'];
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

async function maybeAutoLoginWorkday(
  page: Page,
  options: WorkdayLoginOptions,
  notes: string[]
): Promise<void> {
  if (!options.allowed) {
    notes.push('Workday auto-login disabled by policy; manual login required.');
    return;
  }

  const emailFilled = await fillFirstVisibleInput(
    page,
    [
      'input[name*="username" i]',
      'input[id*="username" i]',
      'input[name*="email" i]',
      'input[id*="email" i]'
    ],
    options.email ?? ''
  );

  const passwordFilled = await fillFirstVisibleInput(
    page,
    ['input[type="password"]', 'input[name*="password" i]', 'input[id*="password" i]'],
    options.password ?? ''
  );

  if (!emailFilled || !passwordFilled) {
    notes.push('Workday login form not found; manual login may still be required.');
    return;
  }

  const submitButton = page
    .locator('button[type="submit"], input[type="submit"], button:has-text("Sign In")')
    .first();
  if ((await submitButton.count()) > 0 && (await submitButton.isVisible())) {
    await submitButton.click();
    await page.waitForTimeout(1000);
    notes.push('Attempted Workday auto-login with saved credentials.');
  } else {
    notes.push('Workday credentials filled, but no submit button found.');
  }
}

async function applyToAtsPortalJob(input: {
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
  let pageTitle = '';
  let reachedApply = false;
  let reachedReviewStep = false;
  let detectedButtons: string[] = [];
  let state: LinkedInSimulationResult['state'] = 'in_progress';
  let reasonCode: string | undefined;

  setRunning(true);
  try {
    await withPage(input.job.platform, async (page) => {
      await page.goto(input.job.url, {
        waitUntil: 'domcontentloaded',
        timeout: 30_000
      });
      pageTitle = await page.title();

      if (input.job.platform === 'workday') {
        await maybeAutoLoginWorkday(page, input.workdayLogin, notes);
      }

      reachedApply = await clickApplyEntry(page);
      if (!reachedApply) {
        reachedApply = await clickApplyFromListingPage(page, input.job.platform, input.job.url, notes);
      }

      pageTitle = await page.title();
      if (!reachedApply) {
        state = 'skipped';
        reasonCode = 'APPLY_ENTRY_NOT_FOUND';
        notes.push('Apply entry point was not detected on this portal page.');
        return;
      }

      await page.waitForTimeout(1000);

      const fullName = input.profile.personal.fullName;
      const first = firstName(fullName);
      const last = lastName(fullName);

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=firstName i]', 'input[id*=firstName i]', 'input[aria-label*="first name" i]'],
          first
        )
      ) {
        filledFields.push('firstName');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=lastName i]', 'input[id*=lastName i]', 'input[aria-label*="last name" i]'],
          last
        )
      ) {
        filledFields.push('lastName');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=email i]', 'input[id*=email i]', 'input[aria-label*="email" i]'],
          input.profile.personal.email
        )
      ) {
        filledFields.push('email');
      }

      if (
        await fillFirstVisibleInput(
          page,
          ['input[name*=phone i]', 'input[id*=phone i]', 'input[aria-label*="phone" i]'],
          input.profile.personal.phone
        )
      ) {
        filledFields.push('phone');
      }

      const uploaded = await maybeUploadResume(page, input.resumePath);
      if (uploaded) {
        filledFields.push('resumeUpload');
        notes.push('Resume uploaded to first detected file input.');
      } else if (input.resumePath) {
        notes.push('No file input detected for resume upload.');
      } else {
        notes.push('No resume selected for upload.');
      }

      detectedButtons = await detectButtons(page);
      reachedReviewStep = detectedButtons.some((label) => /review|submit|next|continue/i.test(label));
      const shouldAutoSubmit =
        input.runConfig.mode !== 'review' &&
        !input.runConfig.dryRun &&
        input.runConfig.confirmNonDryRunSubmission;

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
    questionAnswers: [],
    detectedButtons,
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
    return applyToJob(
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

  return applyToAtsPortalJob({
    ...input,
    headless: input.headless ?? false
  });
}
