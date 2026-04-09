import { _electron as electron } from 'playwright-core';

const LIVE_SUBMIT_ACK_TOKEN = 'I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS';

const targets = [
  { platform: 'greenhouse', url: 'https://job-boards.greenhouse.io/verkada/jobs/5099529007' },
  { platform: 'ashby', url: 'https://jobs.ashbyhq.com/notion/5b15697c-fa91-4511-9482-c98a6ff29f90/application' },
  { platform: 'lever', url: 'https://jobs.lever.co/palantir/ac0dc094-2480-43c2-8495-26ade227ff4f/apply' },
  { platform: 'workday', url: 'https://cerence.wd5.myworkdayjobs.com/Cerence/job/Remote---USA/AI-Intern_R0005919' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4398089710/' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4361128167/' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4389295242/' }
];

function assertLiveSubmitAcknowledged() {
  if (process.env.LIVE_SUBMIT_ACK === LIVE_SUBMIT_ACK_TOKEN) {
    return;
  }

  console.error('Live matrix submit aborted.');
  console.error(
    `Set LIVE_SUBMIT_ACK=${LIVE_SUBMIT_ACK_TOKEN} to authorize real non-dry-run submission attempts.`
  );
  process.exit(2);
}

assertLiveSubmitAcknowledged();

const app = await electron.launch({ args: ['.'] });
try {
  const page = await app.firstWindow();
  await page.waitForFunction(() => Boolean(window.automaApi), null, { timeout: 120000 });

  const report = await page.evaluate(async ({ inputTargets }) => {
    const out = [];
    const originalSettings = await window.automaApi.settings.get();

    try {
      await window.automaApi.settings.update({
        applyDefaults: {
          ...originalSettings.applyDefaults,
          allowAutonomousSubmissions: true
        }
      });

      await window.automaApi.automation.initSession({
        headless: false,
        autoDetectCdp: true,
        requireCdp: false,
        launchBrowserIfMissing: true
      });

      for (const target of inputTargets) {
        try {
          const job = await window.automaApi.pipeline.createJob({
            url: target.url,
            title: `LIVE ${target.platform} ${new Date().toISOString()}`,
            company: 'LIVE QA',
            platform: target.platform,
            location: 'Remote',
            score: 8.5
          });

          const batch = await window.automaApi.automation.runLinkedInBatch({
            headless: false,
            documentMode: 'base',
            jobIds: [job.id],
            platforms: [target.platform],
            retryLimit: 1,
            runConfig: {
              mode: 'autonomous',
              dryRun: false,
              maxApplications: 1,
              minScore: 0,
              useSavedWorkdayCredentials: true,
              confirmNonDryRunSubmission: true
            }
          });

          const result = batch.results[0] ?? null;
          const events = await window.automaApi.pipeline.listRunEvents({
            runId: batch.runId,
            limit: 80,
            timeRangeDays: 'all'
          });
          const automationEvent = events.find((event) => event.eventType === 'automation_result');
          const telemetryFilledFields =
            automationEvent &&
            automationEvent.details &&
            Array.isArray(automationEvent.details.filledFields)
              ? automationEvent.details.filledFields.map((item) => String(item))
              : [];
          const telemetryFieldSet =
            automationEvent &&
            automationEvent.details &&
            automationEvent.details.filledFieldSet &&
            typeof automationEvent.details.filledFieldSet === 'object'
              ? automationEvent.details.filledFieldSet
              : null;
          const questionAnswerCount =
            automationEvent &&
            automationEvent.details &&
            typeof automationEvent.details.questionAnswerCount === 'number'
              ? automationEvent.details.questionAnswerCount
              : result?.questionAnswers?.length ?? 0;

          out.push({
            platform: target.platform,
            url: target.url,
            runId: batch.runId,
            processed: batch.processed,
            submitted: batch.submitted,
            waitingReview: batch.waitingReview,
            skipped: batch.skipped,
            failed: batch.failed,
            state: result?.state ?? null,
            reasonCode: result?.reasonCode ?? null,
            reachedEasyApply: result?.reachedEasyApply ?? false,
            reachedReviewStep: result?.reachedReviewStep ?? false,
            filledFields: result?.filledFields ?? [],
            detectedButtons: result?.detectedButtons ?? [],
            questionAnswerCount,
            telemetryFilledFields,
            telemetryFieldSet,
            eventTypes: events.map((event) => event.eventType),
            notes: result?.notes ?? []
          });
        } catch (error) {
          out.push({
            platform: target.platform,
            url: target.url,
            runId: null,
            processed: 0,
            submitted: 0,
            waitingReview: 0,
            skipped: 0,
            failed: 1,
            state: 'failed',
            reasonCode: 'MATRIX_RUN_ERROR',
            reachedEasyApply: false,
            reachedReviewStep: false,
            filledFields: [],
            detectedButtons: [],
            questionAnswerCount: 0,
            telemetryFilledFields: [],
            telemetryFieldSet: null,
            eventTypes: [],
            notes: [error instanceof Error ? error.message : String(error)]
          });
        }
      }

      return out;
    } finally {
      await window.automaApi.settings.update({
        applyDefaults: originalSettings.applyDefaults
      });
    }
  }, { inputTargets: targets });

  console.log(JSON.stringify(report, null, 2));
} finally {
  await app.close();
}
