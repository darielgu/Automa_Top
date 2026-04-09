import { _electron as electron } from 'playwright-core';

const targets = [
  { platform: 'greenhouse', url: 'https://job-boards.greenhouse.io/verkada/jobs/5099529007' },
  { platform: 'ashby', url: 'https://jobs.ashbyhq.com/notion/5b15697c-fa91-4511-9482-c98a6ff29f90/application' },
  { platform: 'lever', url: 'https://jobs.lever.co/palantir/ac0dc094-2480-43c2-8495-26ade227ff4f/apply' },
  { platform: 'workday', url: 'https://cerence.wd5.myworkdayjobs.com/Cerence/job/Remote---USA/AI-Intern_R0005919' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4398089710/' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4361128167/' },
  { platform: 'linkedin', url: 'https://www.linkedin.com/jobs/view/4389295242/' }
];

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
          allowAutonomousSubmissions: false
        }
      });

      await window.automaApi.automation.initSession({
        headless: false,
        autoDetectCdp: true,
        requireCdp: false,
        launchBrowserIfMissing: false
      });

      for (const target of inputTargets) {
        try {
          const job = await window.automaApi.pipeline.createJob({
            url: target.url,
            title: 'QA ' + target.platform,
            company: 'QA',
            platform: target.platform,
            location: 'Remote',
            score: 8.0
          });

          const batch = await window.automaApi.automation.runLinkedInBatch({
            headless: false,
            documentMode: 'base',
            jobIds: [job.id],
            platforms: [target.platform],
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

          const result = batch.results[0] ?? null;
          out.push({
            platform: target.platform,
            url: target.url,
            runId: batch.runId,
            state: result?.state ?? null,
            reasonCode: result?.reasonCode ?? null,
            reachedEasyApply: result?.reachedEasyApply ?? false,
            reachedReviewStep: result?.reachedReviewStep ?? false,
            filledFields: result?.filledFields ?? [],
            detectedButtons: result?.detectedButtons ?? [],
            questionAnswerCount: result?.questionAnswers?.length ?? 0,
            notes: result?.notes ?? []
          });
        } catch (error) {
          out.push({
            platform: target.platform,
            url: target.url,
            runId: null,
            state: 'failed',
            reasonCode: 'MATRIX_RUN_ERROR',
            reachedEasyApply: false,
            reachedReviewStep: false,
            filledFields: [],
            detectedButtons: [],
            questionAnswerCount: 0,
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
