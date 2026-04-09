import { _electron as electron } from 'playwright-core';

const TIMEOUT_MS = 90_000;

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

function assert(condition, message) {
  if (!condition) {
    throw new Error(message);
  }
}

async function testRecoveryResumeFlow() {
  const stamp = Date.now();
  const result = await runInApp(async (value) => {
    const job = await window.automaApi.pipeline.createJob({
      url: `https://boards.greenhouse.io/example/jobs/${value.stamp}`,
      title: 'Recovery Test Job',
      company: 'Recovery Test Co',
      platform: 'greenhouse',
      location: 'Remote',
      score: 7.2
    });

    const appRecord = await window.automaApi.pipeline.createApplication({
      jobId: job.id,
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

    const recoverableBefore = await window.automaApi.pipeline.listRecoverableRuns(20);
    const resume = await window.automaApi.pipeline.resumeRecoverableRun({
      sourceRunId: appRecord.runId,
      headless: true,
      documentMode: 'base',
      retryLimit: 1
    });
    const events = await window.automaApi.pipeline.listRunEvents({
      runId: appRecord.runId,
      limit: 30,
      timeRangeDays: 'all'
    });

    return {
      runId: appRecord.runId,
      recoverableBeforeContainsRun: recoverableBefore.some((item) => item.runId === appRecord.runId),
      resume,
      hasResumeEvent: events.some((item) => item.eventType === 'run_resumed')
    };
  }, { stamp });

  assert(result.recoverableBeforeContainsRun, 'Expected source run to appear in recoverable list.');
  assert(result.resume.selectedJobs >= 1, 'Expected at least one interrupted job to resume.');
  assert(result.resume.processed >= 1, 'Expected resumed run to process at least one job.');
  assert(result.hasResumeEvent, 'Expected run_resumed event on source run.');

  return result;
}

async function testDataContractMismatch() {
  const result = await runInApp(async () => {
    const current = await window.automaApi.settings.get();
    await window.automaApi.settings.update({
      dataContract: {
        ...current.dataContract,
        expectedVersion: 999
      }
    });

    const mismatch = await window.automaApi.dataContract.validate();

    await window.automaApi.settings.update({
      dataContract: {
        ...current.dataContract,
        expectedVersion: current.dataContract.expectedVersion
      }
    });
    const restored = await window.automaApi.dataContract.validate();

    return {
      mismatchOk: mismatch.ok,
      mismatchFailure: mismatch.checks.find((check) => !check.ok)?.name ?? null,
      restoredOk: restored.ok
    };
  });

  assert(result.mismatchOk === false, 'Expected data contract mismatch to fail validation.');
  assert(
    result.mismatchFailure === 'data_contract_version',
    'Expected mismatch failure on data_contract_version check.'
  );
  assert(result.restoredOk === true, 'Expected validation to pass after restoring expected version.');

  return result;
}

async function testSchedulerRestartBehavior() {
  const first = await runInApp(async () => {
    const settings = await window.automaApi.settings.get();
    await window.automaApi.reliability.updateConfig({
      ...settings.reliability,
      enabled: true,
      diagnosticsIntervalMinutes: 5,
      integrityIntervalMinutes: 10
    });
    await window.automaApi.reliability.triggerJob('integrity');
    const status = await window.automaApi.reliability.status();
    return {
      enabled: status.enabled,
      integrityRuns: status.integrityRuns,
      historyLength: status.history.length,
      nextDiagnosticsAt: status.nextDiagnosticsAt ?? null
    };
  });

  const second = await runInApp(async () => {
    const settings = await window.automaApi.settings.get();
    const status = await window.automaApi.reliability.status();
    return {
      settingsEnabled: settings.reliability.enabled,
      statusEnabled: status.enabled,
      nextDiagnosticsAt: status.nextDiagnosticsAt ?? null,
      historyLength: status.history.length
    };
  });

  assert(first.enabled, 'Expected scheduler enabled before restart.');
  assert(first.integrityRuns >= 1, 'Expected integrity runs counter to increment.');
  assert(first.historyLength >= 1, 'Expected reliability history to have at least one entry.');
  assert(second.settingsEnabled, 'Expected scheduler enabled setting persisted across restart.');
  assert(second.statusEnabled, 'Expected scheduler enabled after restart.');
  assert(Boolean(second.nextDiagnosticsAt), 'Expected next diagnostics timestamp after restart.');

  return { first, second };
}

async function main() {
  const originalReliability = await runInApp(async () => (await window.automaApi.settings.get()).reliability);
  await runInApp(
    async (config) => window.automaApi.reliability.updateConfig({ ...config, enabled: false }),
    originalReliability
  );

  const tests = [
    ['recovery_resume_correctness', testRecoveryResumeFlow],
    ['data_contract_mismatch_handling', testDataContractMismatch],
    ['scheduler_restart_behavior', testSchedulerRestartBehavior]
  ];

  const results = [];
  try {
    for (const [name, fn] of tests) {
      try {
        const value = await fn();
        results.push({ name, ok: true, value });
      } catch (error) {
        results.push({
          name,
          ok: false,
          error: error instanceof Error ? error.message : String(error)
        });
      }
    }
  } finally {
    await runInApp(async (config) => window.automaApi.reliability.updateConfig(config), originalReliability);
  }

  for (const result of results) {
    if (result.ok) {
      console.log(`PASS ${result.name}: ${JSON.stringify(result.value)}`);
    } else {
      console.log(`FAIL ${result.name}: ${result.error}`);
    }
  }

  const failed = results.filter((item) => !item.ok);
  if (failed.length > 0) {
    console.error(`\nRegression suite failed: ${failed.length} test(s) failed.`);
    process.exit(1);
  }

  console.log('\nRegression suite passed.');
}

main().catch((error) => {
  console.error(`Regression runner crashed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
