import { access, readFile } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');

function pass(name, detail) {
  return { name, ok: true, detail };
}

function fail(name, detail) {
  return { name, ok: false, detail };
}

async function fileExists(path) {
  try {
    await access(path, fsConstants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function checkNodeVersion() {
  const major = Number.parseInt(process.versions.node.split('.')[0] ?? '0', 10);
  if (major >= 20) {
    return pass('node_version', `Node ${process.versions.node}`);
  }
  return fail('node_version', `Node ${process.versions.node} found; Node 20+ recommended.`);
}

async function checkDependencies() {
  const required = ['electron', 'playwright-core', '@prisma/client'];
  const missing = [];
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

async function checkConfig() {
  const configPath = join(ROOT, 'config', 'default.json');
  try {
    const raw = await readFile(configPath, 'utf-8');
    const config = JSON.parse(raw);
    const hasLlm =
      config?.llm?.provider &&
      config?.llm?.model &&
      typeof config?.llm?.temperature !== 'undefined' &&
      Array.isArray(config?.llm?.fallbackChain);
    const hasApplyDefaults =
      typeof config?.applyDefaults?.maxApplicationsPerDay === 'number' &&
      typeof config?.applyDefaults?.defaultMinScore === 'number' &&
      typeof config?.applyDefaults?.defaultMaxApplicationsPerRun === 'number';
    const hasAnalytics = typeof config?.analytics?.includeLlmUsageSummary === 'boolean';
    const hasReliability =
      typeof config?.reliability?.enabled === 'boolean' &&
      typeof config?.reliability?.diagnosticsIntervalMinutes === 'number' &&
      typeof config?.reliability?.integrityIntervalMinutes === 'number';
    const hasDataContract =
      typeof config?.dataContract?.expectedVersion === 'number' &&
      typeof config?.dataContract?.lastValidationOk === 'boolean';
    const hasOnboarding =
      typeof config?.onboarding?.firstRunCompleted === 'boolean' &&
      typeof config?.onboarding?.acceptedSafetyNotice === 'boolean';
    if (hasLlm && hasApplyDefaults && hasAnalytics && hasReliability && hasDataContract && hasOnboarding) {
      return pass('default_config_contract', configPath);
    }
    return fail('default_config_contract', 'default.json is missing required Phase 11+ keys.');
  } catch (error) {
    return fail(
      'default_config_contract',
      error instanceof Error ? error.message : String(error)
    );
  }
}

async function checkTemplates() {
  const requiredFiles = [
    join(ROOT, 'templates', 'resume-ats.html'),
    join(ROOT, 'templates', 'cover-letter-ats.html')
  ];
  const missing = [];
  for (const file of requiredFiles) {
    if (!(await fileExists(file))) {
      missing.push(file);
    }
  }
  if (missing.length === 0) {
    return pass('document_templates', requiredFiles.map((file) => file.replace(`${ROOT}/`, '')).join(', '));
  }
  return fail('document_templates', `Missing template files: ${missing.join(', ')}`);
}

async function checkBuildArtifacts() {
  const mainBuilt = await fileExists(join(ROOT, 'out', 'main', 'index.js'));
  const preloadBuilt = await fileExists(join(ROOT, 'out', 'preload', 'index.mjs'));
  const rendererBuilt = await fileExists(join(ROOT, 'out', 'renderer', 'index.html'));
  if (mainBuilt && preloadBuilt && rendererBuilt) {
    return pass('build_artifacts', 'out/main, out/preload, out/renderer');
  }
  return fail(
    'build_artifacts',
    'Build artifacts missing. Run `npm run build` before running smoke tests.'
  );
}

async function main() {
  const checks = await Promise.all([
    checkNodeVersion(),
    checkDependencies(),
    checkConfig(),
    checkTemplates(),
    checkBuildArtifacts()
  ]);

  for (const check of checks) {
    const prefix = check.ok ? 'PASS' : 'FAIL';
    console.log(`${prefix} ${check.name}: ${check.detail}`);
  }

  const failures = checks.filter((check) => !check.ok);
  if (failures.length > 0) {
    console.error(`\nDoctor failed with ${failures.length} issue(s).`);
    process.exit(1);
  }

  console.log('\nDoctor checks passed.');
}

await main();
