import type { DataContractValidationResult } from '../../shared/types';
import { prisma } from '../db/client';
import { getSettings, updateSettings } from './settingsService';

const CURRENT_DATA_CONTRACT_VERSION = 1;
const REQUIRED_TABLES = [
  'Profile',
  'Job',
  'Application',
  'Run',
  'RunApplication',
  'Question',
  'Answer',
  'AnswerCache',
  'RunEvent',
  'LlmUsage',
  'GeneratedDocument'
];

function buildCheck(name: string, ok: boolean, detail: string) {
  return { name, ok, detail };
}

async function validateRequiredTables(): Promise<{
  ok: boolean;
  detail: string;
}> {
  const rows = (await prisma.$queryRawUnsafe(
    "SELECT name FROM sqlite_master WHERE type='table'"
  )) as Array<{ name: string }>;
  const existing = new Set(rows.map((row) => row.name));
  const missing = REQUIRED_TABLES.filter((table) => !existing.has(table));
  if (missing.length === 0) {
    return { ok: true, detail: `Required tables present (${REQUIRED_TABLES.length}).` };
  }
  return { ok: false, detail: `Missing required tables: ${missing.join(', ')}` };
}

async function validateMigrationState(): Promise<{
  ok: boolean;
  detail: string;
}> {
  try {
    const rows = (await prisma.$queryRawUnsafe(
      "SELECT migration_name, finished_at FROM _prisma_migrations ORDER BY finished_at DESC LIMIT 1"
    )) as Array<{ migration_name: string; finished_at: string | null }>;

    if (rows.length === 0) {
      return { ok: false, detail: 'No migration records found in _prisma_migrations.' };
    }
    return {
      ok: true,
      detail: `Latest migration: ${rows[0].migration_name}`
    };
  } catch (error) {
    return {
      ok: false,
      detail: error instanceof Error ? error.message : String(error)
    };
  }
}

export async function validateDataContracts(input?: {
  persistResult?: boolean;
}): Promise<DataContractValidationResult> {
  const settings = await getSettings();
  const checks: DataContractValidationResult['checks'] = [];

  const expectedVersion = settings.dataContract.expectedVersion ?? CURRENT_DATA_CONTRACT_VERSION;
  checks.push(
    buildCheck(
      'data_contract_version',
      expectedVersion === CURRENT_DATA_CONTRACT_VERSION,
      `Expected ${expectedVersion}, runtime ${CURRENT_DATA_CONTRACT_VERSION}.`
    )
  );

  const tableCheck = await validateRequiredTables();
  checks.push(buildCheck('required_tables', tableCheck.ok, tableCheck.detail));

  const migrationCheck = await validateMigrationState();
  checks.push(buildCheck('migration_state', migrationCheck.ok, migrationCheck.detail));

  const applyDefaultsCheck = buildCheck(
    'apply_defaults_shape',
    typeof settings.applyDefaults.maxApplicationsPerDay === 'number' &&
      typeof settings.applyDefaults.defaultMaxApplicationsPerRun === 'number' &&
      typeof settings.applyDefaults.defaultMode === 'string',
    'applyDefaults keys are present and typed.'
  );
  checks.push(applyDefaultsCheck);

  const automationSessionCheck = buildCheck(
    'automation_session_shape',
    typeof settings.automationSession.autoAttachCdp === 'boolean' &&
      typeof settings.automationSession.fallbackToEmbeddedForNonLinkedIn === 'boolean' &&
      typeof settings.automationSession.autoLaunchChromeForCdp === 'boolean' &&
      typeof settings.automationSession.chromeProfileMode === 'string' &&
      typeof settings.automationSession.chromeProfileDirectory === 'string' &&
      typeof settings.automationSession.chromeRemoteDebuggingPort === 'number',
    'automationSession keys are present and typed.'
  );
  checks.push(automationSessionCheck);

  const ok = checks.every((check) => check.ok);
  const checkedAt = new Date().toISOString();

  if (input?.persistResult !== false) {
    const firstError = checks.find((check) => !check.ok)?.detail ?? null;
    await updateSettings({
      dataContract: {
        expectedVersion,
        lastValidatedVersion: CURRENT_DATA_CONTRACT_VERSION,
        lastValidatedAt: checkedAt,
        lastValidationOk: ok,
        lastValidationError: firstError
      }
    });
  }

  return {
    expectedVersion,
    validatedVersion: CURRENT_DATA_CONTRACT_VERSION,
    ok,
    checkedAt,
    checks
  };
}
