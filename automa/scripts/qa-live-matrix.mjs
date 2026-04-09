import { mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { _electron as electron } from 'playwright-core';

const TIMEOUT_MS = 120_000;
const LIVE_SUBMIT_ACK_TOKEN = 'I_UNDERSTAND_AND_AUTHORIZE_REAL_SUBMISSIONS';

const QA_PORTALS = ['linkedin', 'greenhouse', 'lever', 'ashby', 'workday'];
const QA_PLATFORM_COMPANY_HINTS = {
  linkedin: (process.env.QA_LINKEDIN_COMPANY || '').trim().toLowerCase(),
  greenhouse: (process.env.QA_GREENHOUSE_COMPANY || '').trim().toLowerCase(),
  lever: (process.env.QA_LEVER_COMPANY || '').trim().toLowerCase(),
  ashby: (process.env.QA_ASHBY_COMPANY || '').trim().toLowerCase(),
  workday: (process.env.QA_WORKDAY_COMPANY || '').trim().toLowerCase()
};

const qaHeadless = process.env.QA_HEADLESS === 'false' ? false : true;
const qaKeyword = (process.env.QA_KEYWORD || 'software engineer').trim();
const qaLocation = (process.env.QA_LOCATION || 'Remote').trim();
const requireAllSubmitted = process.env.QA_REQUIRE_ALL_SUBMITTED === 'true';

function assertLiveSubmitAcknowledged() {
  if (process.env.LIVE_SUBMIT_ACK === LIVE_SUBMIT_ACK_TOKEN) {
    return;
  }

  console.error('Live matrix aborted.');
  console.error(
    `Set LIVE_SUBMIT_ACK=${LIVE_SUBMIT_ACK_TOKEN} to authorize real non-dry-run submission attempts.`
  );
  process.exit(2);
}

function sanitizeStamp(value) {
  return value.replace(/[:.]/g, '-');
}

function containsAuthSignal(value) {
  return /login|log in|sign in|auth|2fa|captcha|manual login|credentials/i.test(value || '');
}

function classifyFailureReason(input) {
  if (
    !input.selectedJob &&
    input.scanSummary &&
    typeof input.scanSummary.discoveredJobs === 'number' &&
    input.scanSummary.discoveredJobs === 0
  ) {
    return 'discovery_failure';
  }

  if (!input.selectedJob && input.errorMessage) {
    return containsAuthSignal(input.errorMessage) ? 'auth_failure' : 'automation_failure';
  }

  if (!input.selectedJob) {
    return 'discovery_failure';
  }

  const result = input.result;
  if (!result) {
    return containsAuthSignal(input.errorMessage) ? 'auth_failure' : 'automation_failure';
  }

  const reasonCode = result.reasonCode || '';
  const notes = Array.isArray(result.notes) ? result.notes.join(' ') : '';
  const combined = `${reasonCode} ${notes}`;
  if (containsAuthSignal(combined)) {
    return 'auth_failure';
  }

  if (result.state === 'failed') {
    return 'automation_failure';
  }

  return 'submission_not_reached';
}

function classifyFailureDetail(input) {
  if (!input.selectedJob) {
    return 'No target job discovered for portal.';
  }

  if (!input.result) {
    return input.errorMessage || 'Automation returned no result payload.';
  }

  return input.result.reasonCode || input.result.state || 'UNKNOWN_FAILURE';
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

async function runPortalVerification(input) {
  return runInApp(
    async (params) => {
      const originalSettings = await window.automaApi.settings.get();
      try {
        await window.automaApi.settings.update({
          applyDefaults: {
            ...originalSettings.applyDefaults,
            allowAutonomousSubmissions: true
          }
        });

        const scan = await window.automaApi.discover.scanPortals({
          keywords: [params.keyword],
          location: params.location,
          platforms: [params.platform]
        });

        const jobs = scan.jobs
          .filter((job) => job.platform === params.platform)
          .sort(
            (a, b) =>
              (typeof b.score === 'number' ? b.score : -1) - (typeof a.score === 'number' ? a.score : -1)
          );

        const selectedJob =
          (params.companyHint
            ? jobs.find((job) => job.company.toLowerCase().includes(params.companyHint))
            : null) ?? jobs[0] ?? null;

        if (!selectedJob) {
          return {
            platform: params.platform,
            selectedJob: null,
            batch: null,
            result: null,
            telemetry: {
              automationEventCaptured: false,
              telemetryFilledFields: [],
              telemetryFieldSet: null,
              questionAnswerCount: null
            },
            eventTypes: [],
            scanSummary: {
              scannedTargets: scan.scannedTargets,
              createdJobs: scan.createdJobs,
              discoveredJobs: jobs.length
            },
            errorMessage: null
          };
        }

        const batch = await window.automaApi.automation.runLinkedInBatch({
          headless: params.headless,
          documentMode: 'base',
          jobIds: [selectedJob.id],
          platforms: [params.platform],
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
            : first
              ? first.questionAnswers.length
              : null;

        return {
          platform: params.platform,
          selectedJob: {
            id: selectedJob.id,
            url: selectedJob.url,
            title: selectedJob.title,
            company: selectedJob.company,
            score: selectedJob.score ?? null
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
                notes: first.notes
              }
            : null,
          telemetry: {
            automationEventCaptured: Boolean(automationEvent),
            telemetryFilledFields,
            telemetryFieldSet,
            questionAnswerCount
          },
          eventTypes: events.map((event) => event.eventType),
          scanSummary: {
            scannedTargets: scan.scannedTargets,
            createdJobs: scan.createdJobs,
            discoveredJobs: jobs.length
          },
          errorMessage: null
        };
      } catch (error) {
        return {
          platform: params.platform,
          selectedJob: null,
          batch: null,
          result: null,
          telemetry: {
            automationEventCaptured: false,
            telemetryFilledFields: [],
            telemetryFieldSet: null,
            questionAnswerCount: null
          },
          eventTypes: [],
          scanSummary: null,
          errorMessage: error instanceof Error ? error.message : String(error)
        };
      } finally {
        await window.automaApi.settings.update({
          applyDefaults: originalSettings.applyDefaults
        });
      }
    },
    input
  );
}

async function main() {
  assertLiveSubmitAcknowledged();

  const startedAt = new Date();
  const stamp = sanitizeStamp(startedAt.toISOString());
  const artifactDir = resolve(process.cwd(), '.qa', 'live-matrix', stamp);
  await mkdir(artifactDir, { recursive: true });

  const summaryRows = [];
  const originalReliability = await runInApp(async () => (await window.automaApi.settings.get()).reliability);
  await runInApp(
    async (config) => window.automaApi.reliability.updateConfig({ ...config, enabled: false }),
    originalReliability
  );

  try {
    console.log(
      `Live matrix inputs: keyword="${qaKeyword}" location="${qaLocation}" headless=${qaHeadless ? 'true' : 'false'} requireAllSubmitted=${requireAllSubmitted ? 'true' : 'false'}`
    );
    console.log(`Artifacts directory: ${artifactDir}`);

    for (const portal of QA_PORTALS) {
      const companyHint = QA_PLATFORM_COMPANY_HINTS[portal];
      const portalResult = await runPortalVerification({
        platform: portal,
        keyword: qaKeyword,
        location: qaLocation,
        headless: qaHeadless,
        companyHint
      });

      const pass = portalResult.result?.state === 'submitted';
      const failureGroup = pass ? null : classifyFailureReason(portalResult);
      const failureDetail = pass ? null : classifyFailureDetail(portalResult);

      const portalArtifact = {
        portal,
        pass,
        failureGroup,
        failureDetail,
        companyHint: companyHint || null,
        ...portalResult
      };

      const portalJsonPath = join(artifactDir, `portal-${portal}.json`);
      const portalLogPath = join(artifactDir, `portal-${portal}.log`);
      await writeFile(portalJsonPath, JSON.stringify(portalArtifact, null, 2), 'utf8');
      await writeFile(
        portalLogPath,
        [
          `portal=${portal}`,
          `pass=${pass ? 'true' : 'false'}`,
          `failureGroup=${failureGroup ?? 'none'}`,
          `failureDetail=${failureDetail ?? 'none'}`,
          `payload=${JSON.stringify(portalArtifact)}`
        ].join('\n'),
        'utf8'
      );

      summaryRows.push({
        portal,
        pass,
        failureGroup,
        failureDetail,
        selectedJob: portalResult.selectedJob,
        runId: portalResult.batch?.runId ?? null,
        applicationState: portalResult.result?.state ?? null,
        reasonCode: portalResult.result?.reasonCode ?? null,
        telemetry: portalResult.telemetry,
        artifacts: {
          json: portalJsonPath,
          log: portalLogPath
        }
      });

      console.log(
        `${pass ? 'PASS' : 'FAIL'} ${portal}: state=${portalResult.result?.state ?? 'none'} reason=${portalResult.result?.reasonCode ?? 'none'} group=${failureGroup ?? 'none'}`
      );
    }

    const endedAt = new Date();
    const overallPassed = summaryRows.every((row) => row.pass);

    const summary = {
      runId: `live-matrix-${stamp}`,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      overallPassed,
      inputs: {
        keyword: qaKeyword,
        location: qaLocation,
        headless: qaHeadless,
        requireAllSubmitted
      },
      portals: summaryRows
    };

    const summaryPath = join(artifactDir, 'matrix-summary.json');
    await writeFile(summaryPath, JSON.stringify(summary, null, 2), 'utf8');

    console.log(`Summary written: ${summaryPath}`);
    if (overallPassed) {
      console.log('PASS live_matrix: all portals reached submitted state.');
      return;
    }

    const failed = summaryRows.filter((row) => !row.pass);
    console.error(
      `FAIL live_matrix: ${failed.length}/${summaryRows.length} portal(s) did not reach submitted state.`
    );

    if (requireAllSubmitted) {
      process.exit(1);
    }
  } finally {
    await runInApp(async (config) => window.automaApi.reliability.updateConfig(config), originalReliability);
  }
}

main().catch((error) => {
  console.error(`Live matrix runner crashed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
