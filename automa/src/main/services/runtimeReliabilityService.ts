import type {
  ReliabilitySchedulerConfig,
  ReliabilitySchedulerStatus
} from '../../shared/types';
import { runDiagnostics } from './diagnosticsService';
import { runPipelineIntegrityJobs } from './pipelineIntegrityService';
import { validateDataContracts } from './dataContractService';
import { getSettings, updateSettings } from './settingsService';

let diagnosticsTimer: NodeJS.Timeout | null = null;
let integrityTimer: NodeJS.Timeout | null = null;

const runtimeStatus: ReliabilitySchedulerStatus = {
  enabled: false,
  runningDiagnostics: false,
  runningIntegrity: false,
  runningDataContract: false,
  diagnosticsRuns: 0,
  integrityRuns: 0,
  dataContractRuns: 0,
  history: []
};
const MAX_HISTORY = 40;

function nowIso(): string {
  return new Date().toISOString();
}

function addMinutesToNow(minutes: number): string {
  return new Date(Date.now() + minutes * 60_000).toISOString();
}

function clearTimers(): void {
  if (diagnosticsTimer) {
    clearInterval(diagnosticsTimer);
    diagnosticsTimer = null;
  }
  if (integrityTimer) {
    clearInterval(integrityTimer);
    integrityTimer = null;
  }
}

function pushHistory(entry: ReliabilitySchedulerStatus['history'][number]): void {
  runtimeStatus.history = [entry, ...runtimeStatus.history].slice(0, MAX_HISTORY);
}

async function runDataContractCycle(): Promise<void> {
  const startedAt = nowIso();
  runtimeStatus.runningDataContract = true;
  try {
    const result = await validateDataContracts({ persistResult: false });
    runtimeStatus.dataContractRuns += 1;
    runtimeStatus.lastDataContractAt = result.checkedAt;
    runtimeStatus.lastDataContractOk = result.ok;
    if (!result.ok) {
      runtimeStatus.lastError = result.checks.find((check) => !check.ok)?.detail;
    }
    pushHistory({
      id: `data_contract:${Date.now()}`,
      job: 'data_contract',
      startedAt,
      finishedAt: nowIso(),
      ok: result.ok,
      summary: result.ok
        ? `Validated contract version ${result.validatedVersion}`
        : result.checks.find((check) => !check.ok)?.detail ?? 'Data contract validation failed.',
      error: result.ok ? undefined : result.checks.find((check) => !check.ok)?.detail
    });
  } finally {
    runtimeStatus.runningDataContract = false;
  }
}

async function runDiagnosticsCycle(config: ReliabilitySchedulerConfig): Promise<void> {
  const startedAt = nowIso();
  runtimeStatus.runningDiagnostics = true;
  try {
    const result = await runDiagnostics();
    runtimeStatus.diagnosticsRuns += 1;
    runtimeStatus.lastDiagnosticsAt = result.generatedAt;
    runtimeStatus.lastDiagnosticsOk = result.ok;
    runtimeStatus.nextDiagnosticsAt = addMinutesToNow(config.diagnosticsIntervalMinutes);
    if (!result.ok) {
      runtimeStatus.lastError = result.checks.find((check) => !check.ok)?.detail;
    }
    pushHistory({
      id: `diagnostics:${Date.now()}`,
      job: 'diagnostics',
      startedAt,
      finishedAt: nowIso(),
      ok: result.ok,
      summary: result.ok
        ? `Diagnostics passed (${result.checks.length} checks).`
        : result.checks.find((check) => !check.ok)?.detail ?? 'Diagnostics failed.',
      error: result.ok ? undefined : result.checks.find((check) => !check.ok)?.detail
    });
    await runDataContractCycle();
  } finally {
    runtimeStatus.runningDiagnostics = false;
  }
}

async function runIntegrityCycle(config: ReliabilitySchedulerConfig): Promise<void> {
  const startedAt = nowIso();
  runtimeStatus.runningIntegrity = true;
  try {
    const result = await runPipelineIntegrityJobs({
      checkLinks: config.integrityCheckLinks,
      timeoutMs: config.integrityTimeoutMs,
      maxJobsToCheck: config.integrityMaxJobsToCheck
    });
    runtimeStatus.integrityRuns += 1;
    runtimeStatus.lastIntegrityAt = result.runAt;
    runtimeStatus.lastIntegrityOk = true;
    runtimeStatus.nextIntegrityAt = addMinutesToNow(config.integrityIntervalMinutes);
    runtimeStatus.lastIntegritySummary = `dedup:${result.deduplication.duplicateJobsDeleted} normalized:${result.normalization.applicationsNormalized + result.normalization.runApplicationsNormalized} links:${result.linkLiveness.checked}`;
    pushHistory({
      id: `integrity:${Date.now()}`,
      job: 'integrity',
      startedAt,
      finishedAt: nowIso(),
      ok: true,
      summary: runtimeStatus.lastIntegritySummary
    });
  } catch (error) {
    runtimeStatus.lastIntegrityOk = false;
    const message = error instanceof Error ? error.message : String(error);
    runtimeStatus.lastError = message;
    pushHistory({
      id: `integrity:${Date.now()}`,
      job: 'integrity',
      startedAt,
      finishedAt: nowIso(),
      ok: false,
      summary: 'Integrity job failed.',
      error: message
    });
  } finally {
    runtimeStatus.runningIntegrity = false;
  }
}

function normalizeConfig(input: Partial<ReliabilitySchedulerConfig>): ReliabilitySchedulerConfig {
  return {
    enabled: Boolean(input.enabled),
    diagnosticsIntervalMinutes: Math.max(5, input.diagnosticsIntervalMinutes ?? 60),
    integrityIntervalMinutes: Math.max(10, input.integrityIntervalMinutes ?? 180),
    integrityCheckLinks: Boolean(input.integrityCheckLinks),
    integrityTimeoutMs: Math.max(1000, input.integrityTimeoutMs ?? 5000),
    integrityMaxJobsToCheck: Math.max(1, input.integrityMaxJobsToCheck ?? 60)
  };
}

export async function startReliabilityScheduler(): Promise<ReliabilitySchedulerStatus> {
  const settings = await getSettings();
  const config = normalizeConfig(settings.reliability);
  runtimeStatus.enabled = config.enabled;

  clearTimers();
  if (!config.enabled) {
    runtimeStatus.nextDiagnosticsAt = undefined;
    runtimeStatus.nextIntegrityAt = undefined;
    return getReliabilityStatus();
  }

  runtimeStatus.nextDiagnosticsAt = addMinutesToNow(config.diagnosticsIntervalMinutes);
  runtimeStatus.nextIntegrityAt = addMinutesToNow(config.integrityIntervalMinutes);

  diagnosticsTimer = setInterval(() => {
    void runDiagnosticsCycle(config);
  }, config.diagnosticsIntervalMinutes * 60_000);

  integrityTimer = setInterval(() => {
    void runIntegrityCycle(config);
  }, config.integrityIntervalMinutes * 60_000);

  void runDiagnosticsCycle(config);
  void runIntegrityCycle(config);

  return getReliabilityStatus();
}

export function stopReliabilityScheduler(): ReliabilitySchedulerStatus {
  clearTimers();
  runtimeStatus.enabled = false;
  runtimeStatus.nextDiagnosticsAt = undefined;
  runtimeStatus.nextIntegrityAt = undefined;
  return getReliabilityStatus();
}

export function getReliabilityStatus(): ReliabilitySchedulerStatus {
  return {
    ...runtimeStatus
  };
}

export async function triggerReliabilityJob(job: 'diagnostics' | 'integrity' | 'data_contract'): Promise<ReliabilitySchedulerStatus> {
  const settings = await getSettings();
  const config = normalizeConfig(settings.reliability);
  if (job === 'diagnostics') {
    await runDiagnosticsCycle(config);
  } else if (job === 'integrity') {
    await runIntegrityCycle(config);
  } else {
    await runDataContractCycle();
  }
  return getReliabilityStatus();
}

export async function updateReliabilityConfig(
  partial: Partial<ReliabilitySchedulerConfig>
): Promise<ReliabilitySchedulerStatus> {
  const settings = await getSettings();
  const merged = normalizeConfig({
    ...settings.reliability,
    ...partial
  });
  await updateSettings({
    reliability: merged
  });
  await startReliabilityScheduler();
  return getReliabilityStatus();
}

export async function initializeReliabilityRuntime(): Promise<ReliabilitySchedulerStatus> {
  return startReliabilityScheduler();
}
