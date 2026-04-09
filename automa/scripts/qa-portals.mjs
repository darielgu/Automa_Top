import { PrismaClient } from '@prisma/client';
import { _electron as electron } from 'playwright-core';

const prisma = new PrismaClient();
const TIMEOUT_MS = 120_000;

const linkedinUrl =
  process.env.LINKEDIN_JOB_URL || 'https://www.linkedin.com/jobs/search/?keywords=software%20engineer';
const atsUrl = process.env.ATS_JOB_URL || 'https://boards.greenhouse.io/openai';
const qaHeadless = process.env.QA_HEADLESS === 'false' ? false : true;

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
  const originalReliability = await runInApp(async () => (await window.automaApi.settings.get()).reliability);
  await runInApp(
    async (config) => window.automaApi.reliability.updateConfig({ ...config, enabled: false }),
    originalReliability
  );

  const stamp = Date.now();

  try {
    const portalPass = await runInApp(
      async (input) => {
      const steps = [];
      const originalSettings = await window.automaApi.settings.get();

      try {
        await window.automaApi.settings.update({
          applyDefaults: {
            ...originalSettings.applyDefaults,
            allowAutonomousSubmissions: true
          }
        });

        const linkedinReview = await window.automaApi.automation.simulateLinkedIn({
          jobUrl: input.linkedinUrl,
          headless: input.headless,
          documentMode: 'base',
          runConfig: {
            mode: 'review',
            dryRun: true,
            maxApplications: 1,
            minScore: 0,
            useSavedWorkdayCredentials: false,
            confirmNonDryRunSubmission: false
          }
        });
        steps.push({
          step: 'linkedin_review_dryrun',
          ok: true,
          state: linkedinReview.state,
          reasonCode: linkedinReview.reasonCode ?? null
        });

        const atsJob = await window.automaApi.pipeline.createJob({
          url: `${input.atsUrl}${input.atsUrl.includes('?') ? '&' : '?'}qa=${input.stamp}`,
          title: 'QA ATS Job',
          company: 'QA ATS',
          platform: 'greenhouse',
          location: 'Remote',
          score: 7.9
        });

        const atsReviewBatch = await window.automaApi.automation.runLinkedInBatch({
          headless: input.headless,
          documentMode: 'base',
          jobIds: [atsJob.id],
          platforms: ['greenhouse'],
          retryLimit: 1,
          runConfig: {
            mode: 'review',
            dryRun: true,
            maxApplications: 1,
            minScore: 0,
            useSavedWorkdayCredentials: false,
            confirmNonDryRunSubmission: false
          }
        });
        steps.push({
          step: 'ats_review_dryrun',
          ok: true,
          state: atsReviewBatch.results[0]?.state ?? null,
          reasonCode: atsReviewBatch.results[0]?.reasonCode ?? null
        });

        const blockedBatch = await window.automaApi.automation.runLinkedInBatch({
          headless: input.headless,
          documentMode: 'base',
          jobIds: [atsJob.id],
          platforms: ['greenhouse'],
          retryLimit: 1,
          runConfig: {
            mode: 'autonomous',
            dryRun: false,
            maxApplications: 1,
            minScore: 0,
            useSavedWorkdayCredentials: false,
            confirmNonDryRunSubmission: false
          }
        });
        steps.push({
          step: 'autonomous_without_confirmation',
          ok: blockedBatch.results[0]?.reasonCode === 'NON_DRY_RUN_CONFIRMATION_REQUIRED',
          state: blockedBatch.results[0]?.state ?? null,
          reasonCode: blockedBatch.results[0]?.reasonCode ?? null
        });

        const allowedBatch = await window.automaApi.automation.runLinkedInBatch({
          headless: input.headless,
          documentMode: 'base',
          jobIds: [atsJob.id],
          platforms: ['greenhouse'],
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
        steps.push({
          step: 'autonomous_with_confirmation',
          ok: true,
          state: allowedBatch.results[0]?.state ?? null,
          reasonCode: allowedBatch.results[0]?.reasonCode ?? null
        });

        const reviewJob = await window.automaApi.pipeline.createJob({
          url: `https://boards.greenhouse.io/example/jobs/review-${input.stamp}`,
          title: 'Review Fixture Job',
          company: 'QA Review',
          platform: 'greenhouse',
          location: 'Remote',
          score: 7.1
        });
        const reviewApp = await window.automaApi.pipeline.createApplication({
          jobId: reviewJob.id,
          status: 'waiting_review',
          runConfig: {
            mode: 'review',
            dryRun: true,
            maxApplications: 1,
            minScore: 0,
            useSavedWorkdayCredentials: false,
            confirmNonDryRunSubmission: false
          }
        });

        const pendingJob = await window.automaApi.pipeline.createJob({
          url: `https://boards.greenhouse.io/example/jobs/interrupted-${input.stamp}`,
          title: 'Interrupted QA Job',
          company: 'QA Interrupt',
          platform: 'greenhouse',
          location: 'Remote',
          score: 6.8
        });
        const pendingApp = await window.automaApi.pipeline.createApplication({
          jobId: pendingJob.id,
          status: 'pending',
          runConfig: {
            mode: 'batch',
            dryRun: true,
            maxApplications: 1,
            minScore: 0,
            useSavedWorkdayCredentials: false,
            confirmNonDryRunSubmission: false
          }
        });

        return {
          steps,
          reviewFixture: {
            applicationId: reviewApp.id,
            jobId: reviewJob.id,
            runId: reviewApp.runId
          },
          interruptedFixture: {
            runId: pendingApp.runId
          }
        };
      } finally {
        await window.automaApi.settings.update({
          applyDefaults: originalSettings.applyDefaults
        });
      }
      },
      { linkedinUrl, atsUrl, stamp, headless: qaHeadless }
    );

    const answerFixture = await prisma.$transaction(async (tx) => {
      const question = await tx.question.create({
        data: {
          applicationId: portalPass.reviewFixture.applicationId,
          runId: portalPass.reviewFixture.runId,
          jobId: portalPass.reviewFixture.jobId,
          rawLabel: 'What is your expected salary?',
          normalizedLabel: 'expected salary',
          fieldType: 'currency',
          optionsJson: null
        }
      });

      const answer = await tx.answer.create({
        data: {
          questionId: question.id,
          applicationId: portalPass.reviewFixture.applicationId,
          answerType: 'currency',
          source: 'default',
          answerText: '$120000',
          numericValue: 120000,
          currencyCode: 'USD',
          selectedOptionsJson: null,
          rawLlmOutput: null
        }
      });

      return {
        questionId: question.id,
        answerId: answer.id
      };
    });

    const reviewPass = await runInApp(async (input) => {
    const reviewQueue = await window.automaApi.pipeline.listReviewQueue(100);
    const target = reviewQueue.find((item) => item.applicationId === input.applicationId);
    if (!target) {
      return {
        found: false,
        submittedResult: null,
        skippedResult: null,
        resumeResult: null
      };
    }

    const submittedResult = await window.automaApi.pipeline.applyReviewDecision({
      applicationId: input.applicationId,
      action: 'submit',
      edits: [{ answerId: input.answerId, answerText: '$125000' }]
    });

    const secondJob = await window.automaApi.pipeline.createJob({
      url: `https://boards.greenhouse.io/example/jobs/review-skip-${Date.now()}`,
      title: 'Review Skip Job',
      company: 'QA Skip',
      platform: 'greenhouse',
      location: 'Remote',
      score: 5.5
    });

    const secondApplication = await window.automaApi.pipeline.createApplication({
      jobId: secondJob.id,
      status: 'waiting_review',
      runConfig: {
        mode: 'review',
        dryRun: true,
        maxApplications: 1,
        minScore: 0,
        useSavedWorkdayCredentials: false,
        confirmNonDryRunSubmission: false
      }
    });

    const skippedResult = await window.automaApi.pipeline.applyReviewDecision({
      applicationId: secondApplication.id,
      action: 'skip',
      reasonCode: 'QA_MANUAL_SKIP'
    });

    const recoverableRuns = await window.automaApi.pipeline.listRecoverableRuns(40);
    const resumable = recoverableRuns.find((item) => item.runId === input.runId);
    const resumeResult = resumable
      ? await window.automaApi.pipeline.resumeRecoverableRun({
          sourceRunId: input.runId,
          headless: input.headless,
          documentMode: 'base',
          retryLimit: 1
        })
      : null;

    return {
      found: true,
      submittedResult,
      skippedResult,
      resumeResult
    };
    }, {
      applicationId: portalPass.reviewFixture.applicationId,
      answerId: answerFixture.answerId,
      runId: portalPass.interruptedFixture.runId,
      headless: qaHeadless
    });

    const checks = [
    {
      step: 'review_edit_and_submit',
      ok: Boolean(reviewPass.found && reviewPass.submittedResult?.updatedAnswers === 1),
      detail: reviewPass.submittedResult
    },
    {
      step: 'review_skip',
      ok: reviewPass.skippedResult?.newState === 'skipped',
      detail: reviewPass.skippedResult
    },
    {
      step: 'interrupted_run_resume',
      ok: reviewPass.resumeResult ? reviewPass.resumeResult.selectedJobs >= 1 : false,
      detail: reviewPass.resumeResult
    }
  ];

    for (const step of portalPass.steps) {
      checks.push({
        step: step.step,
        ok: step.ok,
        detail: {
          state: step.state,
          reasonCode: step.reasonCode
        }
      });
    }

    console.log(
      `QA target URLs: linkedin=${linkedinUrl} | ats=${atsUrl} | headless=${qaHeadless ? 'true' : 'false'}`
    );
    for (const check of checks) {
      console.log(`${check.ok ? 'PASS' : 'FAIL'} ${check.step}: ${JSON.stringify(check.detail)}`);
    }

    const failed = checks.filter((item) => !item.ok);
    if (failed.length > 0) {
      console.error(`\nPortal QA run failed: ${failed.length} check(s) failed.`);
      process.exit(1);
    }

    console.log('\nPortal QA run passed.');
  } finally {
    await runInApp(async (config) => window.automaApi.reliability.updateConfig(config), originalReliability);
  }
}

main()
  .catch((error) => {
    console.error(`Portal QA runner crashed: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
