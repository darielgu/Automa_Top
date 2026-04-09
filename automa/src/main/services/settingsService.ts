import { app } from 'electron';
import { readFile, writeFile, rename, access } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { join } from 'node:path';
import type { AppSettings } from '../../shared/types';

const DEFAULT_SETTINGS_PATH = join(process.cwd(), 'config', 'default.json');
let writeQueue: Promise<void> = Promise.resolve();

function getUserSettingsPath(): string {
  return join(app.getPath('userData'), 'settings.json');
}

async function readJsonFile<T>(filePath: string): Promise<T> {
  const raw = await readFile(filePath, 'utf-8');
  return JSON.parse(raw) as T;
}

async function writeJsonFileAtomic(filePath: string, value: unknown): Promise<void> {
  const operation = async () => {
    const tempPath = `${filePath}.tmp`;
    await writeFile(tempPath, JSON.stringify(value, null, 2), 'utf-8');
    await rename(tempPath, filePath);
  };

  const next = writeQueue.then(operation, operation);
  writeQueue = next.then(
    () => undefined,
    () => undefined
  );
  await next;
}

async function getDefaultSettings(): Promise<AppSettings> {
  return readJsonFile<AppSettings>(DEFAULT_SETTINGS_PATH);
}

function mergeSettings(base: AppSettings, patch?: Partial<AppSettings>): AppSettings {
  return {
    ...base,
    ...(patch ?? {}),
    llm: {
      ...base.llm,
      ...(patch?.llm ?? {}),
      fallbackChain:
        patch?.llm?.fallbackChain ??
        base.llm.fallbackChain ??
        []
    },
    applyDefaults: {
      ...base.applyDefaults,
      ...(patch?.applyDefaults ?? {})
    },
    qa: {
      ...base.qa,
      ...(patch?.qa ?? {})
    },
    analytics: {
      ...base.analytics,
      ...(patch?.analytics ?? {})
    },
    reliability: {
      ...base.reliability,
      ...(patch?.reliability ?? {})
    },
    dataContract: {
      ...base.dataContract,
      ...(patch?.dataContract ?? {})
    },
    onboarding: {
      ...base.onboarding,
      ...(patch?.onboarding ?? {})
    },
    automationSession: {
      ...base.automationSession,
      ...(patch?.automationSession ?? {})
    }
  };
}

async function ensureSettingsFile(): Promise<void> {
  const settingsPath = getUserSettingsPath();

  try {
    await access(settingsPath, fsConstants.F_OK);
  } catch {
    const defaults = await getDefaultSettings();
    await writeJsonFileAtomic(settingsPath, defaults);
  }
}

export async function getSettings(): Promise<AppSettings> {
  await ensureSettingsFile();
  const defaults = await getDefaultSettings();
  const raw = await readJsonFile<Partial<AppSettings>>(getUserSettingsPath());
  const normalized = mergeSettings(defaults, raw);
  await writeJsonFileAtomic(getUserSettingsPath(), normalized);
  return normalized;
}

export async function updateSettings(partial: Partial<AppSettings>): Promise<AppSettings> {
  const current = await getSettings();
  const merged = mergeSettings(current, partial);

  await writeJsonFileAtomic(getUserSettingsPath(), merged);
  return merged;
}
