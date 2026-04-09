import { access, readFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { join } from 'node:path';
import { prisma } from '../db/client';
import { getSettings } from './settingsService';
import type { DiagnosticCheck, DiagnosticsResult } from '../../shared/types';
import { validateDataContracts } from './dataContractService';

async function exists(path: string): Promise<boolean> {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

function pass(name: string, detail: string): DiagnosticCheck {
  return { name, ok: true, detail };
}

function fail(name: string, detail: string): DiagnosticCheck {
  return { name, ok: false, detail };
}

async function checkRuntimeDependencies(): Promise<DiagnosticCheck> {
  const required = ['electron', 'playwright-core', '@prisma/client'];
  const missing: string[] = [];
  for (const dep of required) {
    try {
      await import(dep);
    } catch {
      missing.push(dep);
    }
  }
  if (missing.length === 0) {
    return pass('runtime_dependencies', required.join(', '));
  }
  return fail('runtime_dependencies', `Missing imports: ${missing.join(', ')}`);
}

async function checkSettingsContract(): Promise<DiagnosticCheck> {
  try {
    const settings = await getSettings();
    const valid =
      Boolean(settings.llm.provider) &&
      Boolean(settings.llm.model) &&
      typeof settings.llm.timeoutMs === 'number' &&
      Array.isArray(settings.llm.fallbackChain) &&
      typeof settings.applyDefaults.maxApplicationsPerDay === 'number' &&
      typeof settings.analytics.includeLlmUsageSummary === 'boolean' &&
      typeof settings.onboarding.firstRunCompleted === 'boolean' &&
      typeof settings.automationSession.autoAttachCdp === 'boolean' &&
      typeof settings.automationSession.fallbackToEmbeddedForNonLinkedIn === 'boolean' &&
      typeof settings.automationSession.autoLaunchChromeForCdp === 'boolean' &&
      typeof settings.automationSession.chromeProfileMode === 'string' &&
      typeof settings.automationSession.chromeProfileDirectory === 'string' &&
      typeof settings.automationSession.chromeRemoteDebuggingPort === 'number';

    if (!valid) {
      return fail('settings_contract', 'Settings are missing one or more required fields.');
    }
    return pass('settings_contract', 'App settings contract is valid.');
  } catch (error) {
    return fail(
      'settings_contract',
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function checkTemplates(): Promise<DiagnosticCheck> {
  const required = ['resume-ats.html', 'cover-letter-ats.html'];
  const missing: string[] = [];
  for (const template of required) {
    const path = join(process.cwd(), 'templates', template);
    if (!(await exists(path))) {
      missing.push(template);
    }
  }
  if (missing.length === 0) {
    return pass('templates', required.join(', '));
  }
  return fail('templates', `Missing templates: ${missing.join(', ')}`);
}

async function checkConfigFile(): Promise<DiagnosticCheck> {
  const configPath = join(process.cwd(), 'config', 'default.json');
  try {
    const raw = await readFile(configPath, 'utf-8');
    JSON.parse(raw);
    return pass('default_config_file', configPath);
  } catch (error) {
    return fail(
      'default_config_file',
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function checkDatabaseConnection(): Promise<DiagnosticCheck> {
  try {
    await prisma.$queryRaw`SELECT 1`;
    return pass('database_connection', 'SQLite query succeeded.');
  } catch (error) {
    return fail(
      'database_connection',
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function checkApiKeyEnvBinding(): Promise<DiagnosticCheck> {
  try {
    const settings = await getSettings();
    const envVar = settings.llm.apiKeyEnvVar || 'OPENAI_API_KEY';
    const hasKey = Boolean(process.env[envVar]);
    if (hasKey) {
      return pass('llm_api_key_binding', `Environment variable "${envVar}" is present.`);
    }
    return fail(
      'llm_api_key_binding',
      `Environment variable "${envVar}" is missing; LLM calls may fallback.`
    );
  } catch (error) {
    return fail(
      'llm_api_key_binding',
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function checkDataContract(): Promise<DiagnosticCheck> {
  try {
    const result = await validateDataContracts({ persistResult: true });
    const firstFailure = result.checks.find((check) => !check.ok);
    return firstFailure
      ? fail('data_contract_validation', firstFailure.detail)
      : pass('data_contract_validation', `Validated contract version ${result.validatedVersion}.`);
  } catch (error) {
    return fail(
      'data_contract_validation',
      error instanceof Error ? error.message : String(error)
    );
  }
}

export async function runDiagnostics(): Promise<DiagnosticsResult> {
  const checks = await Promise.all([
    checkRuntimeDependencies(),
    checkSettingsContract(),
    checkTemplates(),
    checkConfigFile(),
    checkDatabaseConnection(),
    checkApiKeyEnvBinding(),
    checkDataContract()
  ]);

  return {
    generatedAt: new Date().toISOString(),
    ok: checks.every((check) => check.ok),
    checks
  };
}
