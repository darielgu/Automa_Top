import { useEffect, useState, type ReactElement } from 'react';
import type {
  AppSettings,
  DataContractValidationResult,
  DiagnosticsResult,
  ReliabilitySchedulerStatus,
  WorkdayCredentials
} from '../../shared/types';

function formatFallbackChain(settings: AppSettings): string {
  return JSON.stringify(settings.llm.fallbackChain ?? [], null, 2);
}

export function SettingsPanel(): ReactElement {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [fallbackChainText, setFallbackChainText] = useState('[]');
  const [workday, setWorkday] = useState<WorkdayCredentials>({
    allowAutoLoginWorkday: false,
    allowAccountCreationWorkday: false,
    email: '',
    password: ''
  });
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResult | null>(null);
  const [dataContractResult, setDataContractResult] = useState<DataContractValidationResult | null>(null);
  const [reliabilityStatus, setReliabilityStatus] = useState<ReliabilitySchedulerStatus | null>(null);

  async function loadData(): Promise<void> {
    setLoading(true);
    setError(null);
    setStatus(null);
    try {
      const [loadedSettings, profile, reliability] = await Promise.all([
        window.automaApi.settings.get(),
        window.automaApi.profile.get(),
        window.automaApi.reliability.status()
      ]);
      setSettings(loadedSettings);
      setFallbackChainText(formatFallbackChain(loadedSettings));
      setWorkday(profile.workday);
      setReliabilityStatus(reliability);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData();
  }, []);

  async function saveSettings(): Promise<void> {
    if (!settings) {
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const parsedFallback = JSON.parse(fallbackChainText) as AppSettings['llm']['fallbackChain'];
      if (!Array.isArray(parsedFallback)) {
        throw new Error('Fallback chain must be a JSON array.');
      }

      const saved = await window.automaApi.settings.update({
        ...settings,
        llm: {
          ...settings.llm,
          fallbackChain: parsedFallback
        }
      });
      setSettings(saved);
      setFallbackChainText(formatFallbackChain(saved));
      setStatus('Settings saved.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  }

  async function saveWorkdayCredentials(): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await window.automaApi.profile.update({
        workday
      });
      setStatus('Workday credentials updated.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save Workday credentials.');
    } finally {
      setSaving(false);
    }
  }

  async function resetWorkdayCredentials(): Promise<void> {
    if (!window.confirm('Clear saved Workday email/password and disable auto-login?')) {
      return;
    }
    const reset: WorkdayCredentials = {
      allowAutoLoginWorkday: false,
      allowAccountCreationWorkday: false,
      email: '',
      password: ''
    };
    setWorkday(reset);
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      await window.automaApi.profile.update({
        workday: reset
      });
      setStatus('Workday credentials cleared.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to reset Workday credentials.');
    } finally {
      setSaving(false);
    }
  }

  async function exportPipelineData(): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.pipeline.exportData();
      setStatus(
        `Export complete: ${result.filePath} (${result.counts.applications} applications, ${result.counts.runEvents} events).`
      );
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Pipeline export failed.');
    } finally {
      setSaving(false);
    }
  }

  async function clearOperationalData(): Promise<void> {
    if (
      !window.confirm(
        'Clear answer cache and logs (run events + LLM usage)? Profile, resumes, jobs, and applications will be kept.'
      )
    ) {
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.pipeline.clearOperationalData();
      setStatus(
        `Cleared cache/logs: ${result.clearedAnswerCache} cached answers, ${result.clearedRunEvents} run events, ${result.clearedLlmUsage} LLM usage rows.`
      );
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Failed to clear cache/log data.');
    } finally {
      setSaving(false);
    }
  }

  async function importPipelineBackup(): Promise<void> {
    if (
      !window.confirm(
        'Import a pipeline backup JSON file? This merges by default and preserves existing records.'
      )
    ) {
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.pipeline.importData({
        replaceExisting: false
      });
      if (!result) {
        setStatus('Import canceled.');
        return;
      }
      setStatus(
        `Import complete: ${result.filePath} (${result.mode}) jobs=${result.counts.jobs}, applications=${result.counts.applications}, runs=${result.counts.runs}.`
      );
      await loadData();
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Pipeline import failed.');
    } finally {
      setSaving(false);
    }
  }

  async function runDiagnostics(): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.diagnostics.run();
      setDiagnostics(result);
      setStatus(result.ok ? 'Diagnostics passed.' : 'Diagnostics completed with issues.');
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Diagnostics run failed.');
    } finally {
      setSaving(false);
    }
  }

  async function validateDataContract(): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.dataContract.validate();
      setDataContractResult(result);
      setStatus(result.ok ? 'Data contract validation passed.' : 'Data contract validation failed.');
      const latestSettings = await window.automaApi.settings.get();
      setSettings(latestSettings);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Data contract validation failed.');
    } finally {
      setSaving(false);
    }
  }

  async function saveReliabilitySettings(): Promise<void> {
    if (!settings) {
      return;
    }
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await window.automaApi.reliability.updateConfig(settings.reliability);
      setReliabilityStatus(updated);
      const saved = await window.automaApi.settings.update({
        reliability: settings.reliability
      });
      setSettings(saved);
      setStatus('Reliability scheduler settings saved.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save reliability settings.');
    } finally {
      setSaving(false);
    }
  }

  async function triggerReliabilityJob(
    job: 'diagnostics' | 'integrity' | 'data_contract'
  ): Promise<void> {
    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const updated = await window.automaApi.reliability.triggerJob(job);
      setReliabilityStatus(updated);
      setStatus(`Reliability job triggered: ${job}.`);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Failed to trigger reliability job.');
    } finally {
      setSaving(false);
    }
  }

  if (!settings) {
    return (
      <section className="panel">
        <h2>Settings</h2>
        <p>{loading ? 'Loading settings...' : 'No settings loaded yet.'}</p>
      </section>
    );
  }

  return (
    <section className="panel">
      <h2>Settings</h2>
      <p>
        Local-first controls for LLM runtime, automation limits, Workday credentials, and data
        maintenance. Review mode is safest; autonomous mode should only be used intentionally.
      </p>

      {error ? <p className="error">Error: {error}</p> : null}
      {status ? <p>{status}</p> : null}

      <h3>LLM Runtime</h3>
      <div className="form-grid">
        <label>
          Provider
          <input
            value={settings.llm.provider}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        provider: event.target.value
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Model
          <input
            value={settings.llm.model}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        model: event.target.value
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Base URL
          <input
            value={settings.llm.baseUrl ?? ''}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        baseUrl: event.target.value
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          API Key Env Var
          <input
            value={settings.llm.apiKeyEnvVar ?? 'OPENAI_API_KEY'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        apiKeyEnvVar: event.target.value
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Temperature
          <input
            type="number"
            step="0.1"
            min={0}
            max={1}
            value={settings.llm.temperature ?? 0.2}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        temperature: Number.parseFloat(event.target.value || '0')
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Timeout (ms)
          <input
            type="number"
            min={1000}
            step={1000}
            value={settings.llm.timeoutMs ?? 45000}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      llm: {
                        ...current.llm,
                        timeoutMs: Math.max(1000, Number.parseInt(event.target.value || '45000', 10))
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label className="wide">
          Fallback Chain (JSON array)
          <textarea
            rows={6}
            value={fallbackChainText}
            onChange={(event) => setFallbackChainText(event.target.value)}
          />
        </label>
      </div>

      <h3>Limits &amp; Behavior</h3>
      <div className="form-grid">
        <label>
          Max Applications Per Day
          <input
            type="number"
            min={1}
            value={settings.applyDefaults.maxApplicationsPerDay}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        maxApplicationsPerDay: Math.max(
                          1,
                          Number.parseInt(event.target.value || '1', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Default Min Score
          <input
            type="number"
            step="0.1"
            min={0}
            max={10}
            value={settings.applyDefaults.defaultMinScore}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        defaultMinScore: Number.parseFloat(event.target.value || '0')
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Default Mode
          <select
            value={settings.applyDefaults.defaultMode}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        defaultMode: event.target.value as AppSettings['applyDefaults']['defaultMode']
                      }
                    }
                  : current
              )
            }
          >
            <option value="review">review</option>
            <option value="autonomous">autonomous</option>
            <option value="batch">batch</option>
          </select>
        </label>
        <label>
          Default Max Apps Per Run
          <input
            type="number"
            min={1}
            value={settings.applyDefaults.defaultMaxApplicationsPerRun}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        defaultMaxApplicationsPerRun: Math.max(
                          1,
                          Number.parseInt(event.target.value || '1', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Default Dry Run
          <select
            value={settings.applyDefaults.defaultDryRun ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        defaultDryRun: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Use Saved Workday Credentials By Default
          <select
            value={settings.applyDefaults.useSavedWorkdayCredentialsByDefault ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        useSavedWorkdayCredentialsByDefault: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Allow Autonomous Submissions
          <select
            value={settings.applyDefaults.allowAutonomousSubmissions ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      applyDefaults: {
                        ...current.applyDefaults,
                        allowAutonomousSubmissions: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Include LLM Usage In Analytics
          <select
            value={settings.analytics.includeLlmUsageSummary ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      analytics: {
                        includeLlmUsageSummary: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Auto-Attach CDP Session
          <select
            value={settings.automationSession.autoAttachCdp ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        autoAttachCdp: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Default CDP Endpoint
          <input
            value={settings.automationSession.defaultCdpEndpoint ?? ''}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        defaultCdpEndpoint: event.target.value
                      }
                    }
                  : current
              )
            }
            placeholder="http://127.0.0.1:9222"
          />
        </label>
        <label>
          Embedded Fallback For Non-LinkedIn
          <select
            value={settings.automationSession.fallbackToEmbeddedForNonLinkedIn ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        fallbackToEmbeddedForNonLinkedIn: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Auto-Launch Chrome For CDP
          <select
            value={settings.automationSession.autoLaunchChromeForCdp ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        autoLaunchChromeForCdp: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Chrome Profile Mode
          <select
            value={settings.automationSession.chromeProfileMode}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        chromeProfileMode:
                          event.target.value as AppSettings['automationSession']['chromeProfileMode']
                      }
                    }
                  : current
              )
            }
          >
            <option value="managed">managed</option>
            <option value="system">system</option>
          </select>
        </label>
        <label>
          Chrome Profile Directory
          <input
            value={settings.automationSession.chromeProfileDirectory}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        chromeProfileDirectory: event.target.value
                      }
                    }
                  : current
              )
            }
            placeholder="Default / Profile 1"
          />
        </label>
        <label>
          CDP Debug Port
          <input
            type="number"
            min={1}
            value={settings.automationSession.chromeRemoteDebuggingPort}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      automationSession: {
                        ...current.automationSession,
                        chromeRemoteDebuggingPort: Math.max(
                          1,
                          Number.parseInt(event.target.value || '9222', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
      </div>

      <h3>Reliability Scheduler</h3>
      <p>
        Local background jobs run diagnostics, data-contract checks, and pipeline integrity maintenance
        on a schedule. You can also trigger any job on demand.
      </p>
      <div className="form-grid">
        <label>
          Scheduler Enabled
          <select
            value={settings.reliability.enabled ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        enabled: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Diagnostics Interval (minutes)
          <input
            type="number"
            min={5}
            step={1}
            value={settings.reliability.diagnosticsIntervalMinutes}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        diagnosticsIntervalMinutes: Math.max(
                          5,
                          Number.parseInt(event.target.value || '5', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Integrity Interval (minutes)
          <input
            type="number"
            min={10}
            step={1}
            value={settings.reliability.integrityIntervalMinutes}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        integrityIntervalMinutes: Math.max(
                          10,
                          Number.parseInt(event.target.value || '10', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Integrity Link Checks
          <select
            value={settings.reliability.integrityCheckLinks ? 'yes' : 'no'}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        integrityCheckLinks: event.target.value === 'yes'
                      }
                    }
                  : current
              )
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Integrity Timeout (ms)
          <input
            type="number"
            min={1000}
            step={500}
            value={settings.reliability.integrityTimeoutMs}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        integrityTimeoutMs: Math.max(
                          1000,
                          Number.parseInt(event.target.value || '1000', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
        <label>
          Integrity Max Jobs
          <input
            type="number"
            min={1}
            step={1}
            value={settings.reliability.integrityMaxJobsToCheck}
            onChange={(event) =>
              setSettings((current) =>
                current
                  ? {
                      ...current,
                      reliability: {
                        ...current.reliability,
                        integrityMaxJobsToCheck: Math.max(
                          1,
                          Number.parseInt(event.target.value || '1', 10)
                        )
                      }
                    }
                  : current
              )
            }
          />
        </label>
      </div>

      <div className="toolbar">
        <button type="button" disabled={loading || saving} onClick={() => void saveReliabilitySettings()}>
          Save Reliability Settings
        </button>
        <button
          type="button"
          disabled={loading || saving}
          onClick={() => void triggerReliabilityJob('diagnostics')}
        >
          Trigger Diagnostics Job
        </button>
        <button
          type="button"
          disabled={loading || saving}
          onClick={() => void triggerReliabilityJob('integrity')}
        >
          Trigger Integrity Job
        </button>
        <button
          type="button"
          disabled={loading || saving}
          onClick={() => void triggerReliabilityJob('data_contract')}
        >
          Trigger Data Contract Job
        </button>
      </div>

      {reliabilityStatus ? (
        <article>
          <h4>Scheduler Status</h4>
          {reliabilityStatus.lastError ? (
            <p className="error">Latest reliability failure: {reliabilityStatus.lastError}</p>
          ) : null}
          <ul className="list">
            <li>
              <strong>Enabled</strong>
              <div className="meta">{reliabilityStatus.enabled ? 'yes' : 'no'}</div>
            </li>
            <li>
              <strong>Running</strong>
              <div className="meta">
                diagnostics={reliabilityStatus.runningDiagnostics ? 'yes' : 'no'} | integrity=
                {reliabilityStatus.runningIntegrity ? 'yes' : 'no'} | data_contract=
                {reliabilityStatus.runningDataContract ? 'yes' : 'no'}
              </div>
            </li>
            <li>
              <strong>Counters</strong>
              <div className="meta">
                diagnostics={reliabilityStatus.diagnosticsRuns} | integrity=
                {reliabilityStatus.integrityRuns} | data_contract={reliabilityStatus.dataContractRuns}
              </div>
            </li>
            <li>
              <strong>Last Diagnostics</strong>
              <div className="meta">
                {reliabilityStatus.lastDiagnosticsAt ?? 'n/a'} | ok=
                {reliabilityStatus.lastDiagnosticsOk === undefined
                  ? 'n/a'
                  : reliabilityStatus.lastDiagnosticsOk
                    ? 'yes'
                    : 'no'}
              </div>
            </li>
            <li>
              <strong>Last Integrity</strong>
              <div className="meta">
                {reliabilityStatus.lastIntegrityAt ?? 'n/a'} | ok=
                {reliabilityStatus.lastIntegrityOk === undefined
                  ? 'n/a'
                  : reliabilityStatus.lastIntegrityOk
                    ? 'yes'
                    : 'no'}
                {reliabilityStatus.lastIntegritySummary
                  ? ` | ${reliabilityStatus.lastIntegritySummary}`
                  : ''}
              </div>
            </li>
            <li>
              <strong>Last Data Contract</strong>
              <div className="meta">
                {reliabilityStatus.lastDataContractAt ?? 'n/a'} | ok=
                {reliabilityStatus.lastDataContractOk === undefined
                  ? 'n/a'
                  : reliabilityStatus.lastDataContractOk
                    ? 'yes'
                    : 'no'}
              </div>
            </li>
            {reliabilityStatus.lastError ? (
              <li>
                <strong>Last Error</strong>
                <div className="meta">{reliabilityStatus.lastError}</div>
              </li>
            ) : null}
          </ul>
          <h4>Reliability History (Latest {Math.min(20, reliabilityStatus.history.length)})</h4>
          <ul className="list">
            {reliabilityStatus.history.length === 0 ? (
              <li>No scheduler history yet.</li>
            ) : (
              reliabilityStatus.history.slice(0, 20).map((item) => (
                <li key={item.id}>
                  <strong>
                    {item.ok ? 'PASS' : 'FAIL'} {item.job}
                  </strong>
                  <div className="meta">
                    started: {new Date(item.startedAt).toLocaleString()} | finished:{' '}
                    {new Date(item.finishedAt).toLocaleString()}
                  </div>
                  <div className="meta">{item.summary}</div>
                  {item.error ? <div className="meta error">{item.error}</div> : null}
                </li>
              ))
            )}
          </ul>
        </article>
      ) : null}

      <h3>Diagnostics</h3>
      <p>Run doctor checks and data-contract validation directly from Settings.</p>
      <div className="toolbar">
        <button type="button" disabled={loading || saving} onClick={() => void runDiagnostics()}>
          Run Diagnostics
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void validateDataContract()}>
          Validate Data Contract
        </button>
      </div>

      {diagnostics ? (
        <article>
          <h4>Diagnostics Report</h4>
          <p>
            Generated at {new Date(diagnostics.generatedAt).toLocaleString()} | overall:{' '}
            <strong>{diagnostics.ok ? 'PASS' : 'FAIL'}</strong>
          </p>
          <ul className="list">
            {diagnostics.checks.map((check) => (
              <li key={check.name}>
                <strong>
                  {check.ok ? 'PASS' : 'FAIL'} {check.name}
                </strong>
                <div className="meta">{check.detail}</div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      {dataContractResult ? (
        <article>
          <h4>Data Contract Validation</h4>
          <p>
            Checked at {new Date(dataContractResult.checkedAt).toLocaleString()} | version{' '}
            {dataContractResult.validatedVersion} | overall:{' '}
            <strong>{dataContractResult.ok ? 'PASS' : 'FAIL'}</strong>
          </p>
          <ul className="list">
            {dataContractResult.checks.map((check) => (
              <li key={check.name}>
                <strong>
                  {check.ok ? 'PASS' : 'FAIL'} {check.name}
                </strong>
                <div className="meta">{check.detail}</div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      <h3>Workday Auto-Login</h3>
      <p>
        Workday credential automation is optional and only used when run config and policy checks
        allow it. Keep these disabled if you prefer manual sign-in and manual account creation.
      </p>
      <div className="form-grid">
        <label>
          Allow Workday Auto-Login
          <select
            value={workday.allowAutoLoginWorkday ? 'yes' : 'no'}
            onChange={(event) =>
              setWorkday((current) => ({
                ...current,
                allowAutoLoginWorkday: event.target.value === 'yes'
              }))
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Allow Workday Account Creation
          <select
            value={workday.allowAccountCreationWorkday ? 'yes' : 'no'}
            onChange={(event) =>
              setWorkday((current) => ({
                ...current,
                allowAccountCreationWorkday: event.target.value === 'yes'
              }))
            }
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Workday Email
          <input
            value={workday.email}
            onChange={(event) =>
              setWorkday((current) => ({
                ...current,
                email: event.target.value
              }))
            }
          />
        </label>
        <label>
          Workday Password
          <input
            type="password"
            value={workday.password}
            onChange={(event) =>
              setWorkday((current) => ({
                ...current,
                password: event.target.value
              }))
            }
          />
        </label>
      </div>

      <h3>Data Controls</h3>
      <p>
        Export creates a JSON backup snapshot. Import restores or merges a prior backup. Clear
        cache/logs removes derived operational data only and keeps profile/resumes and pipeline records.
      </p>

      <div className="toolbar">
        <button type="button" disabled={loading || saving} onClick={() => void saveSettings()}>
          {saving ? 'Saving...' : 'Save Settings'}
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void saveWorkdayCredentials()}>
          {saving ? 'Saving...' : 'Save Workday Credentials'}
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void resetWorkdayCredentials()}>
          Reset Workday Credentials
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void exportPipelineData()}>
          Export Pipeline Data
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void importPipelineBackup()}>
          Import Pipeline Backup
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void clearOperationalData()}>
          Clear Cache/Logs
        </button>
        <button type="button" disabled={loading || saving} onClick={() => void loadData()}>
          Reload
        </button>
      </div>
    </section>
  );
}
