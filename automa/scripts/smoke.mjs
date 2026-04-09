import { _electron as electron } from 'playwright-core';

const TIMEOUT_MS = 90_000;

function serializeError(error) {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}

async function withTimeout(promise, label) {
  let timeoutId;
  try {
    const timeout = new Promise((_, reject) => {
      timeoutId = setTimeout(
        () => reject(new Error(`${label} timed out after ${TIMEOUT_MS}ms`)),
        TIMEOUT_MS
      );
    });
    return await Promise.race([promise, timeout]);
  } finally {
    if (timeoutId) {
      clearTimeout(timeoutId);
    }
  }
}

async function main() {
  const app = await electron.launch({ args: ['.'] });
  let runResults = [];

  try {
    const page = await app.firstWindow();
    await page.waitForFunction(() => Boolean(window.automaApi), null, { timeout: TIMEOUT_MS });

    runResults = await withTimeout(
      page.evaluate(async () => {
        const out = [];
        async function record(step, fn) {
          try {
            const value = await fn();
            out.push({ step, ok: true, value });
          } catch (error) {
            out.push({
              step,
              ok: false,
              error: error instanceof Error ? error.message : String(error)
            });
          }
        }

        const stamp = Date.now();
        const jobUrl = `https://boards.greenhouse.io/example/jobs/${stamp}`;
        let createdJobId = '';
        let hasApiKey = false;

        await record('settings.get', async () => window.automaApi.settings.get());

        await record('diagnostics.run', async () => {
          const diagnostics = await window.automaApi.diagnostics.run();
          return {
            ok: diagnostics.ok,
            checkCount: diagnostics.checks.length
          };
        });

        await record('settings.onboarding_update+restore', async () => {
          const current = await window.automaApi.settings.get();
          const marked = await window.automaApi.settings.update({
            onboarding: {
              ...current.onboarding,
              acceptedSafetyNotice: true,
              firstRunCompleted: true,
              lastCompletedAt: new Date().toISOString()
            }
          });
          await window.automaApi.settings.update({
            onboarding: current.onboarding
          });
          return {
            markedFirstRunCompleted: marked.onboarding.firstRunCompleted,
            restoredFirstRunCompleted: current.onboarding.firstRunCompleted
          };
        });

        await record('pipeline.createJob', async () => {
          const job = await window.automaApi.pipeline.createJob({
            url: jobUrl,
            title: 'Smoke Test Role',
            company: 'Automa Smoke',
            platform: 'greenhouse',
            location: 'Remote',
            score: 7.4,
            scoreReasons: ['Smoke test score']
          });
          createdJobId = job.id;
          return { id: job.id, platform: job.platform };
        });

        await record('pipeline.createApplication', async () => {
          const app = await window.automaApi.pipeline.createApplication({
            jobId: createdJobId,
            runConfig: {
              mode: 'review',
              dryRun: true,
              maxApplications: 1,
              minScore: 0,
              useSavedWorkdayCredentials: false
            }
          });
          return { id: app.id, status: app.status, mode: app.mode };
        });

        await record('llm.ping', async () => {
          const ping = await window.automaApi.llm.ping();
          hasApiKey = ping.hasApiKey;
          return ping;
        });

        await record('llm.evaluateJob', async () => {
          if (!hasApiKey) {
            return { skipped: true, reason: 'OPENAI API key missing' };
          }
          const evaluation = await window.automaApi.llm.evaluateJob(createdJobId);
          return {
            score: evaluation.score,
            provider: evaluation.provider,
            usedFallback: evaluation.usedFallback
          };
        });

        await record('documents.generateTailored', async () => {
          if (!hasApiKey) {
            return { skipped: true, reason: 'OPENAI API key missing' };
          }
          const result = await window.automaApi.documents.generateTailored({
            jobId: createdJobId,
            kind: 'resume'
          });
          return {
            id: result.document.id,
            validationStatus: result.document.validationStatus
          };
        });

        await record('automation.initSession+portalStatuses', async () => {
          const [status, portals] = await Promise.all([
            window.automaApi.automation.initSession({ headless: true }),
            window.automaApi.automation.getPortalSessions()
          ]);
          return {
            sessionType: status.sessionType,
            portalCount: portals.length
          };
        });

        await record('automation.runLinkedInBatch(mock greenhouse)', async () => {
          const batch = await window.automaApi.automation.runLinkedInBatch({
            headless: true,
            platforms: ['greenhouse'],
            jobIds: [createdJobId],
            retryLimit: 1,
            runConfig: {
              mode: 'review',
              dryRun: true,
              maxApplications: 1,
              minScore: 0,
              useSavedWorkdayCredentials: false
            }
          });
          return {
            runId: batch.runId,
            processed: batch.processed,
            firstState: batch.results[0]?.state ?? null,
            firstReason: batch.results[0]?.reasonCode ?? null
          };
        });

        await record('pipeline.analytics+events', async () => {
          const [summary, events] = await Promise.all([
            window.automaApi.pipeline.getAnalyticsSummary({
              filters: { timeRangeDays: 30 },
              includeLlmUsage: true
            }),
            window.automaApi.pipeline.listRunEvents({
              timeRangeDays: 30,
              limit: 25
            })
          ]);
          return {
            totals: summary.totals,
            eventCount: events.length
          };
        });

        await record('pipeline.runIntegrityJobs', async () => {
          const integrity = await window.automaApi.pipeline.runIntegrityJobs({
            checkLinks: true,
            timeoutMs: 3500,
            maxJobsToCheck: 20
          });
          return {
            duplicateJobsDeleted: integrity.deduplication.duplicateJobsDeleted,
            applicationsNormalized: integrity.normalization.applicationsNormalized,
            linksChecked: integrity.linkLiveness.checked
          };
        });

        await record('pipeline.exportData', async () => {
          const exported = await window.automaApi.pipeline.exportData();
          return {
            filePath: exported.filePath,
            counts: exported.counts
          };
        });

        return out;
      }),
      'page.evaluate(smoke)'
    );
  } finally {
    await app.close();
  }

  for (const result of runResults) {
    const prefix = result.ok ? 'PASS' : 'FAIL';
    if (result.ok) {
      console.log(`${prefix} ${result.step}: ${JSON.stringify(result.value)}`);
    } else {
      console.log(`${prefix} ${result.step}: ${result.error}`);
    }
  }

  const failed = runResults.filter((result) => !result.ok);
  if (failed.length > 0) {
    console.error(`\nSmoke run failed: ${failed.length} step(s) failed.`);
    process.exit(1);
  }

  console.log('\nSmoke run passed.');
}

main().catch((error) => {
  console.error(`Smoke runner crashed: ${serializeError(error)}`);
  process.exit(1);
});
