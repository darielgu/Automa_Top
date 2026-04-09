import { _electron as electron } from 'playwright-core';

const TIMEOUT_MS = 120_000;
const LIVE_SUBMIT_ACK_TOKEN = 'I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS';

const qaHeadless = process.env.QA_HEADLESS === 'false' ? false : true;
const qaKeyword = (process.env.QA_KEYWORD || 'software engineer').trim();
const qaLocation = (process.env.QA_LOCATION || 'Remote').trim();
const atsPlatform = (process.env.QA_ATS_PLATFORM || 'greenhouse').trim();
const qaAtsCompany = (process.env.QA_ATS_COMPANY || '').trim().toLowerCase();
const qaLinkedinCompany = (process.env.QA_LINKEDIN_COMPANY || '').trim().toLowerCase();
const requireSubmitted = process.env.QA_REQUIRE_SUBMITTED === 'false' ? false : true;

function serializeError(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

function assertLiveSubmitAcknowledged() {
  const ack = process.env.LIVE_SUBMIT_ACK;
  if (ack === LIVE_SUBMIT_ACK_TOKEN) {
    return;
  }

  console.error('Live-submit proof aborted.');
  console.error(
    `Set LIVE_SUBMIT_ACK=${LIVE_SUBMIT_ACK_TOKEN} to authorize real non-dry-run submission attempts.`
  );
  process.exit(2);
}

async function runInApp(fn, arg) {
  const app = await electron.launch({ args: ['.'] });
  try {
    app.context().setDefaultTimeout(TIMEOUT_MS);
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.automaApi), null, { timeout: TIMEOUT_MS });
    return await page.evaluate(fn, arg);
  } finally {
    await app.close();
  }
}

async function main() {
  assertLiveSubmitAcknowledged();

  const originalReliability = await runInApp(async () => (await window.automaApi.settings.get()).reliability);
  await runInApp(
    async (config) => window.automaApi.reliability.updateConfig({ ...config, enabled: false }),
    originalReliability
  );

  try {
    const verification = await runInApp(
      async (input) => {
        const originalSettings = await window.automaApi.settings.get();
        try {
          await window.automaApi.settings.update({
            applyDefaults: {
              ...originalSettings.applyDefaults,
              allowAutonomousSubmissions: true
            }
          });

          const scan = await window.automaApi.discover.scanPortals({
            keywords: [input.keyword],
            location: input.location,
            platforms: ['linkedin', input.atsPlatform]
          });

          const linkedinJobs = scan.jobs
            .filter((job) => job.platform === 'linkedin')
            .sort(
              (a, b) => (typeof b.score === 'number' ? b.score : -1) - (typeof a.score === 'number' ? a.score : -1)
            );
          const atsJobs = scan.jobs
            .filter((job) => job.platform === input.atsPlatform)
            .sort(
              (a, b) => (typeof b.score === 'number' ? b.score : -1) - (typeof a.score === 'number' ? a.score : -1)
            );

          const linkedinJob =
            (input.linkedinCompany
              ? linkedinJobs.find((job) => job.company.toLowerCase().includes(input.linkedinCompany))
              : null) ?? linkedinJobs[0];
          const atsJob =
            (input.atsCompany
              ? atsJobs.find((job) => job.company.toLowerCase().includes(input.atsCompany))
              : null) ?? atsJobs[0];

          const targets = [
            linkedinJob
              ? { platform: 'linkedin', job: linkedinJob }
              : null,
            atsJob ? { platform: input.atsPlatform, job: atsJob } : null
          ].filter(Boolean);

          const outcomes = [];

          for (const target of targets) {
            const batch = await window.automaApi.automation.runLinkedInBatch({
              headless: input.headless,
              documentMode: 'base',
              jobIds: [target.job.id],
              platforms: [target.platform],
              retryLimit: 1,
              runConfig: {
                mode: 'autonomous',
                dryRun: false,
                maxApplications: 1,
                minScore: 0,
                useSavedWorkdayCredentials: false,
                confirmNonDryRunSubmission: true
              }
            });

            const first = batch.results[0] ?? null;
            const events = await window.automaApi.pipeline.listRunEvents({
              runId: batch.runId,
              limit: 40,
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

            outcomes.push({
              platform: target.platform,
              job: {
                id: target.job.id,
                url: target.job.url,
                title: target.job.title,
                company: target.job.company,
                score: target.job.score ?? null
              },
              batch: {
                runId: batch.runId,
                processed: batch.processed,
                submitted: batch.submitted,
                waitingReview: batch.waitingReview,
                skipped: batch.skipped,
                failed: batch.failed
              },
              result: first
                ? {
                    state: first.state,
                    reasonCode: first.reasonCode ?? null,
                    reachedEasyApply: first.reachedEasyApply,
                    reachedReviewStep: first.reachedReviewStep,
                    filledFields: first.filledFields,
                    detectedButtons: first.detectedButtons,
                    questionAnswerCount: first.questionAnswers.length,
                    notes: first.notes
                  }
                : null,
              eventTypes: events.map((event) => event.eventType),
              telemetry: {
                automationEventCaptured: Boolean(automationEvent),
                telemetryFilledFields,
                telemetryFieldSet
              }
            });
          }

          return {
            scanSummary: {
              scannedTargets: scan.scannedTargets,
              createdJobs: scan.createdJobs,
              linkedinDiscovered: scan.jobs.filter((job) => job.platform === 'linkedin').length,
              atsDiscovered: scan.jobs.filter((job) => job.platform === input.atsPlatform).length
            },
            outcomes
          };
        } finally {
          await window.automaApi.settings.update({
            applyDefaults: originalSettings.applyDefaults
          });
        }
      },
      {
        headless: qaHeadless,
        keyword: qaKeyword,
        location: qaLocation,
        atsPlatform,
        atsCompany: qaAtsCompany,
        linkedinCompany: qaLinkedinCompany
      }
    );

    console.log(
      `Live-submit proof inputs: keyword="${qaKeyword}" location="${qaLocation}" atsPlatform="${atsPlatform}" atsCompany="${qaAtsCompany || '*'}" linkedinCompany="${qaLinkedinCompany || '*'}" headless=${qaHeadless ? 'true' : 'false'}`
    );
    console.log(`Discovery summary: ${JSON.stringify(verification.scanSummary)}`);

    if (!verification.outcomes || verification.outcomes.length === 0) {
      console.error('FAIL live_submit_proof: No portal targets discovered for this search input.');
      process.exit(1);
    }

    for (const outcome of verification.outcomes) {
      console.log(`PORTAL ${outcome.platform}: ${JSON.stringify(outcome)}`);
    }

    const submitted = verification.outcomes.filter((outcome) => outcome.result?.state === 'submitted');
    if (submitted.length > 0) {
      console.log(`PASS live_submit_proof: ${submitted.length} portal(s) reached submitted state.`);
      return;
    }

    const message =
      'FAIL live_submit_proof: No portal reached submitted state. Review reasonCode/notes in portal output and rerun with a different keyword/location or active logged-in portal session.';

    if (requireSubmitted) {
      console.error(message);
      process.exit(1);
    }

    console.warn(`${message} QA_REQUIRE_SUBMITTED=false so process exits successfully.`);
  } finally {
    await runInApp(async (config) => window.automaApi.reliability.updateConfig(config), originalReliability);
  }
}

main().catch((error) => {
  console.error(`Live-submit proof runner crashed: ${serializeError(error)}`);
  process.exit(1);
});
