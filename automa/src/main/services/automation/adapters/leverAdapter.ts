import type { JobRecord, LinkedInSimulationResult } from '../../../../shared/types';
import type { Page } from 'playwright-core';
import { launchBrowser, setRunning, withPage } from '../automationService';
import {
  answerLeverCustomQuestions,
  classifyPortalStepState,
  clearConsentOverlays,
  clickLeverSubmitButton,
  collectLeverMissingRequiredFields,
  collectValidationErrors,
  detectButtons,
  detectLeverCaptcha,
  detectLeverSubmission,
  dismissLeverCookieBanner,
  ensureLeverApplyForm,
  fillLeverStandardFields,
  normalizeLeverApplyUrl,
  type AnswerEntry,
  type PortalStepState,
  type SubmitAttempt,
  uploadLeverResume
} from './legacyPortalAdapters';
import type { AutomationApplyContext, PortalAutomationAdapter } from './shared/adapterContract';

function normalizeLabel(value: string): string {
  return value.replace(/\s+/g, ' ').trim().toLowerCase();
}

function isLowSignalQuestionLabel(label: string): boolean {
  const normalized = normalizeLabel(label);
  if (!normalized || normalized.length < 2) {
    return true;
  }

  if (/^(yes|no|true|false|n\/a|na|none|other|unknown)$/i.test(normalized)) {
    return true;
  }

  if (/^(yes|no)[,\s]/i.test(normalized)) {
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

type LeverSubmissionMonitorState = 'submitted' | 'captcha_pending' | 'timeout';

interface LeverSubmissionNetworkEvent {
  method: string;
  status: number;
  url: string;
  isLikelySubmit: boolean;
}

interface LeverSubmissionSurfaceSignals {
  url: string;
  successText: string;
  hasSubmitButton: boolean;
  hasApplicationForm: boolean;
  hasValidationCopy: boolean;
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

function isLikelyLeverSubmitEndpoint(url: string): boolean {
  return /lever\.co/i.test(url) && /(\/apply|\/application|\/submit|\/candidate|\/posting|\/postings|\/api)/i.test(url);
}

function startLeverSubmissionNetworkMonitor(page: Page): {
  events: LeverSubmissionNetworkEvent[];
  stop: () => void;
} {
  const events: LeverSubmissionNetworkEvent[] = [];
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
    if (!/lever\.co/i.test(url)) {
      return;
    }
    events.push({
      method,
      status: response.status(),
      url,
      isLikelySubmit: isLikelyLeverSubmitEndpoint(url)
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

async function collectLeverSubmissionSurfaceSignals(page: Page): Promise<LeverSubmissionSurfaceSignals> {
  return page.evaluate(() => {
    const normalize = (value: string): string => value.replace(/\s+/g, ' ').trim();
    const text = normalize((document.body?.innerText || '').slice(0, 14000));
    const successMatch =
      text.match(
        /(application submitted|thank you for applying|your application has been submitted|we have received your application|thanks for applying|submission received|application received)/i
      )?.[0] || '';
    const hasSubmitButton = Array.from(document.querySelectorAll('button, input[type="submit"]')).some((node) => {
      if (!(node instanceof HTMLElement) || node.getClientRects().length === 0) {
        return false;
      }
      const label = normalize(node.textContent || (node as HTMLInputElement).value || node.getAttribute('aria-label') || '').toLowerCase();
      return /submit your application|submit application|submit|send application/.test(label);
    });
    const hasApplicationForm = Boolean(
      document.querySelector('form#application-form, form[action*="/apply"], #btn-submit, [data-qa="btn-submit"]')
    );
    const hasValidationCopy =
      /required|invalid|missing|please|must|cannot be blank|no location found|try entering a different location/i.test(
        text
      );
    return {
      url: window.location.href,
      successText: successMatch,
      hasSubmitButton,
      hasApplicationForm,
      hasValidationCopy
    };
  });
}

async function monitorLeverSubmissionState(page: Page, timeoutMs = 9000): Promise<LeverSubmissionMonitorState> {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    if (await detectLeverSubmission(page)) {
      return 'submitted';
    }
    const captcha = await detectLeverCaptcha(page);
    if (captcha) {
      return 'captcha_pending';
    }
    await page.waitForTimeout(400);
  }
  return 'timeout';
}

async function buildLeverSubmissionVerification(input: {
  page: Page;
  networkEvents: LeverSubmissionNetworkEvent[];
  monitorState?: LeverSubmissionMonitorState;
  finalState: LinkedInSimulationResult['state'];
  reasonCode?: string;
}): Promise<LinkedInSimulationResult['submissionVerification']> {
  const evidence: string[] = [];
  const validationErrors = await collectValidationErrors(input.page).catch(() => []);
  const missingRequired = await collectLeverMissingRequiredFields(input.page).catch(() => []);
  const surface = await collectLeverSubmissionSurfaceSignals(input.page).catch(() => ({
    url: input.page.url(),
    successText: '',
    hasSubmitButton: false,
    hasApplicationForm: false,
    hasValidationCopy: false
  }));

  let confidence = 0;
  if (surface.successText) {
    evidence.push(`success_text:${surface.successText}`);
    confidence += 0.56;
  }
  if (/confirmation|submitted|thank-you|thanks/i.test(surface.url)) {
    evidence.push(`submitted_url:${shortenUrl(surface.url)}`);
    confidence += 0.34;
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
  if (validationErrors.length > 0 || missingRequired.length > 0 || surface.hasValidationCopy) {
    status = 'blocked_validation';
    confidence = Math.max(confidence, 0.86);
    if (validationErrors.length > 0) {
      evidence.push(`validation_errors:${validationErrors.length}`);
    }
    if (missingRequired.length > 0) {
      evidence.push(`missing_required:${missingRequired.length}`);
    }
  } else if (input.monitorState === 'captcha_pending') {
    status = 'blocked_captcha';
    confidence = Math.max(confidence, 0.78);
    evidence.push('captcha_pending');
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

export async function applyToLeverPortalJob(input: AutomationApplyContext): Promise<LinkedInSimulationResult> {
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
  let submissionVerification: LinkedInSimulationResult['submissionVerification'];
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
        notes.push('Waited for Lever resume processing signals after upload.');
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
            .map((entry) => entry.question.trim().slice(0, 60))
            .join(' | ')}`
        );
      }

      // Some required Lever fields (e.g. EEO signature name/date) appear only after prior answers.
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

      const leverSubmissionMonitor = startLeverSubmissionNetworkMonitor(page);
      let monitorState: LeverSubmissionMonitorState | undefined;
      const captureSubmissionVerification = async (): Promise<void> => {
        submissionVerification = await buildLeverSubmissionVerification({
          page,
          monitorState,
          networkEvents: leverSubmissionMonitor.events,
          finalState: state,
          reasonCode
        });
      };
      try {
        const submitResult = await clickLeverSubmitButton(page);
        submitAttempts.push(...submitResult.attempts);
        if (!submitResult.label) {
          state = reachedReviewStep ? 'waiting_review' : 'in_progress';
          reasonCode = 'SUBMIT_BUTTON_NOT_FOUND';
          notes.push('Lever adapter could not find a visible submit button.');
          await captureSubmissionVerification();
          return;
        }

        notes.push(`Lever submit action clicked (${submitResult.label}) in autonomous mode.`);
        await page.waitForTimeout(1200);
        consentActions.push(...(await clearConsentOverlays(page, notes)));

        monitorState = await monitorLeverSubmissionState(page, 9000);
        if (monitorState === 'timeout') {
          notes.push('Lever submission monitor timed out waiting for explicit confirmation signals.');
        }

        const captchaAfterSubmit = await detectLeverCaptcha(page);
        if (captchaAfterSubmit || monitorState === 'captcha_pending') {
          state = 'waiting_review';
          reasonCode = 'CAPTCHA_DETECTED';
          notes.push(
            captchaAfterSubmit
              ? `Submit blocked by CAPTCHA challenge (${captchaAfterSubmit}).`
              : 'Submit may be blocked by CAPTCHA challenge.'
          );
          await captureSubmissionVerification();
          return;
        }

        const submitted = monitorState === 'submitted' || (await detectLeverSubmission(page));
        detectedButtons = await detectButtons(page);
        reachedReviewStep = detectedButtons.some((label) => /submit|review|continue/i.test(label));
        portalStepState = submitted
          ? 'submitted_candidate'
          : await classifyPortalStepState(page, detectedButtons, reachedApply);

        if (submitted) {
          state = 'submitted';
          reasonCode = undefined;
          notes.push('Lever confirmation content detected after submit.');
          await captureSubmissionVerification();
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
          await captureSubmissionVerification();
          return;
        }

        state = reachedReviewStep ? 'waiting_review' : 'in_progress';
        reasonCode = 'SUBMIT_CONFIRMATION_MISSING';
        notes.push('Submit clicked, but no Lever confirmation marker was detected.');
        await captureSubmissionVerification();
      } finally {
        leverSubmissionMonitor.stop();
      }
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
    submissionVerification,
    consentActions,
    notes
  };
}

export const leverAdapter: PortalAutomationAdapter = {
  platform: 'lever',
  apply: async (context: AutomationApplyContext) =>
    applyToLeverPortalJob({
      ...context,
      job: {
        ...context.job,
        platform: 'lever'
      }
    })
};
