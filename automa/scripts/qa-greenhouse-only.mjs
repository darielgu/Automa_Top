import { _electron as electron } from 'playwright-core';

const LIVE_SUBMIT_ACK_TOKEN = 'I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS';
const DEFAULT_GREENHOUSE_URL = 'https://job-boards.greenhouse.io/verkada/jobs/5099529007';
const TIMEOUT_MS = 120_000;

const greenhouseUrl = (process.env.QA_GREENHOUSE_URL || DEFAULT_GREENHOUSE_URL).trim();
const qaHeadless = process.env.QA_HEADLESS === 'true';
const qaDryRun = process.env.QA_DRY_RUN === 'true';
const qaMode = (process.env.QA_MODE || (qaDryRun ? 'review' : 'autonomous')).trim();
const qaConfirmNonDryRun = process.env.QA_CONFIRM_NON_DRY_RUN === 'false' ? false : true;
const keepOpenSeconds = Number(process.env.QA_KEEP_OPEN_SECONDS || 0);

function assertLiveSubmitAcknowledged() {
  if (qaDryRun) {
    return;
  }

  if (process.env.LIVE_SUBMIT_ACK === LIVE_SUBMIT_ACK_TOKEN) {
    return;
  }

  console.error('Greenhouse live run aborted.');
  console.error(
    `Set LIVE_SUBMIT_ACK=${LIVE_SUBMIT_ACK_TOKEN} to authorize real non-dry-run submission attempts.`
  );
  process.exit(2);
}

function summarizeError(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function main() {
  assertLiveSubmitAcknowledged();

  const app = await electron.launch({ args: ['.'] });
  try {
    app.context().setDefaultTimeout(TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.automaApi), null, { timeout: TIMEOUT_MS });

    const payload = await page.evaluate(
      async ({ url, headless, dryRun, mode, confirmNonDryRunSubmission }) => {
        const originalSettings = await window.automaApi.settings.get();
        try {
          await window.automaApi.settings.update({
            applyDefaults: {
              ...originalSettings.applyDefaults,
              allowAutonomousSubmissions: true,
              maxApplicationsPerDay: Math.max(originalSettings.applyDefaults.maxApplicationsPerDay, 999)
            }
          });

          await window.automaApi.automation.initSession({
            headless,
            autoDetectCdp: true,
            requireCdp: false,
            launchBrowserIfMissing: true
          });

          const job = await window.automaApi.pipeline.createJob({
            url,
            title: `QA Greenhouse ${new Date().toISOString()}`,
            company: 'QA Greenhouse',
            platform: 'greenhouse',
            location: 'Remote',
            score: 8.5
          });

          const batch = await window.automaApi.automation.runLinkedInBatch({
            headless,
            documentMode: 'base',
            jobIds: [job.id],
            platforms: ['greenhouse'],
            retryLimit: 1,
            runConfig: {
              mode,
              dryRun,
              maxApplications: 1,
              minScore: 0,
              useSavedWorkdayCredentials: false,
              confirmNonDryRunSubmission
            }
          });

          const result = batch.results[0] ?? null;
          const events = await window.automaApi.pipeline.listRunEvents({
            runId: batch.runId,
            limit: 80,
            timeRangeDays: 'all'
          });
          const automationEvent = events.find((event) => event.eventType === 'automation_result');
          const policyEvent = events.find((event) => event.eventType === 'policy_check');

          return {
            input: {
              url,
              headless,
              mode,
              dryRun,
              confirmNonDryRunSubmission
            },
            batch: {
              runId: batch.runId,
              processed: batch.processed,
              submitted: batch.submitted,
              waitingReview: batch.waitingReview,
              skipped: batch.skipped,
              failed: batch.failed
            },
            result: result
              ? {
                  state: result.state,
                  reasonCode: result.reasonCode ?? null,
                  reachedEasyApply: result.reachedEasyApply,
                  reachedReviewStep: result.reachedReviewStep,
                  filledFields: result.filledFields,
                  detectedButtons: result.detectedButtons,
                  questionAnswerCount: result.questionAnswers.length,
                  notes: result.notes
                }
              : null,
            automationEventDetails: automationEvent?.details ?? null,
            policyEventDetails: policyEvent?.details ?? null,
            eventTypes: events.map((event) => event.eventType)
          };
        } finally {
          await window.automaApi.settings.update({
            applyDefaults: originalSettings.applyDefaults
          });
        }
      },
      {
        url: greenhouseUrl,
        headless: qaHeadless,
        dryRun: qaDryRun,
        mode: qaMode,
        confirmNonDryRunSubmission: qaConfirmNonDryRun
      }
    );

    console.log(JSON.stringify(payload, null, 2));

    if (keepOpenSeconds > 0) {
      await new Promise((resolve) => setTimeout(resolve, keepOpenSeconds * 1000));
    }
  } catch (error) {
    console.error(`Greenhouse runner failed: ${summarizeError(error)}`);
    process.exitCode = 1;
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(`Greenhouse runner crashed: ${summarizeError(error)}`);
  process.exit(1);
});
