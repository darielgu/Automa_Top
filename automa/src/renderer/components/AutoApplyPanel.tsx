import { useEffect, useState, type ReactElement } from 'react';
import type {
  ApplyMode,
  AutomationPlatform,
  AutomationStatus,
  BatchLinkedInApplyResult,
  LinkedInSimulationResult
} from '../../shared/types';

const BATCH_PLATFORM_OPTIONS: AutomationPlatform[] = [
  'linkedin',
  'greenhouse',
  'ashby',
  'lever',
  'workday'
];

export function AutoApplyPanel(): ReactElement {
  const [jobUrl, setJobUrl] = useState('');
  const [headless, setHeadless] = useState(false);
  const [documentMode, setDocumentMode] = useState<'base' | 'tailored'>('base');
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [cdpEndpoint, setCdpEndpoint] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<LinkedInSimulationResult | null>(null);
  const [batchRunning, setBatchRunning] = useState(false);
  const [batchMaxApplications, setBatchMaxApplications] = useState(3);
  const [batchMinScore, setBatchMinScore] = useState('');
  const [mode, setMode] = useState<ApplyMode>('review');
  const [dryRun, setDryRun] = useState(true);
  const [confirmNonDryRunSubmission, setConfirmNonDryRunSubmission] = useState(false);
  const [useSavedWorkdayCredentials, setUseSavedWorkdayCredentials] = useState(false);
  const [batchResult, setBatchResult] = useState<BatchLinkedInApplyResult | null>(null);
  const [batchPlatforms, setBatchPlatforms] = useState<AutomationPlatform[]>([
    'linkedin',
    'greenhouse',
    'ashby',
    'lever',
    'workday'
  ]);

  function toggleBatchPlatform(platform: AutomationPlatform): void {
    setBatchPlatforms((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : [...current, platform]
    );
  }

  useEffect(() => {
    void (async () => {
      try {
        const settings = await window.automaApi.settings.get();
        setMode(settings.applyDefaults.defaultMode);
        setDryRun(settings.applyDefaults.defaultDryRun);
        setConfirmNonDryRunSubmission(false);
        setUseSavedWorkdayCredentials(settings.applyDefaults.useSavedWorkdayCredentialsByDefault);
        setBatchMaxApplications(settings.applyDefaults.defaultMaxApplicationsPerRun);
        setBatchMinScore(String(settings.applyDefaults.defaultMinScore));
        if (settings.automationSession.defaultCdpEndpoint?.trim()) {
          setCdpEndpoint(settings.automationSession.defaultCdpEndpoint.trim());
        }
      } catch {
        // Keep UI defaults if settings are unavailable.
      }
    })();
  }, []);

  async function fetchStatus(): Promise<void> {
    const current = await window.automaApi.automation.status();
    setStatus(current);
  }

  async function simulate(): Promise<void> {
    setRunning(true);
    setError(null);
    setResult(null);
    try {
      const simulation = await window.automaApi.automation.simulateLinkedIn({
        jobUrl,
        headless,
        documentMode,
        cdpEndpoint: cdpEndpoint.trim() || undefined,
        runConfig: {
          mode,
          dryRun,
          maxApplications: 1,
          useSavedWorkdayCredentials,
          confirmNonDryRunSubmission
        }
      });
      setResult(simulation);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Simulation failed.');
    } finally {
      setRunning(false);
      await fetchStatus();
    }
  }

  async function runBatch(): Promise<void> {
    setBatchRunning(true);
    setError(null);
    setBatchResult(null);
    try {
      const parsedMinScore = batchMinScore.trim() ? Number.parseFloat(batchMinScore) : Number.NaN;
      const result = await window.automaApi.automation.runLinkedInBatch({
        headless,
        documentMode,
        platforms: batchPlatforms,
        cdpEndpoint: cdpEndpoint.trim() || undefined,
        runConfig: {
          mode,
          dryRun,
          maxApplications: Math.max(1, batchMaxApplications),
          minScore: Number.isFinite(parsedMinScore) ? parsedMinScore : null,
          useSavedWorkdayCredentials,
          confirmNonDryRunSubmission
        }
      });
      setBatchResult(result);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Batch run failed.');
    } finally {
      setBatchRunning(false);
      await fetchStatus();
    }
  }

  return (
    <section className="panel">
      <h2>Auto-Apply</h2>
      <p>
        Review-mode simulation with multi-portal batch support (LinkedIn, Greenhouse, Ashby, Lever,
        Workday). Non-dry-run autonomous submission requires explicit confirmation and policy approval.
        LinkedIn runs require a reusable CDP session when available.
      </p>

      <div className="form-grid">
        <label className="wide">
          LinkedIn Job URL
          <input
            value={jobUrl}
            onChange={(event) => setJobUrl(event.target.value)}
            placeholder="https://www.linkedin.com/jobs/view/..."
          />
        </label>
        <label>
          Headless Browser
          <select value={headless ? 'yes' : 'no'} onChange={(e) => setHeadless(e.target.value === 'yes')}>
            <option value="no">No (recommended)</option>
            <option value="yes">Yes</option>
          </select>
        </label>
        <label>
          Resume Mode
          <select
            value={documentMode}
            onChange={(event) => setDocumentMode(event.target.value as 'base' | 'tailored')}
          >
            <option value="base">Base Resume</option>
            <option value="tailored">Tailored Resume (latest for this job)</option>
          </select>
        </label>
        <label className="wide">
          CDP Endpoint (optional)
          <input
            value={cdpEndpoint}
            onChange={(event) => setCdpEndpoint(event.target.value)}
            placeholder="http://127.0.0.1:9222"
          />
        </label>
        <label>
          Mode
          <select value={mode} onChange={(event) => setMode(event.target.value as ApplyMode)}>
            <option value="review">review</option>
            <option value="autonomous">autonomous</option>
            <option value="batch">batch</option>
          </select>
        </label>
        <label>
          Dry Run
          <select value={dryRun ? 'yes' : 'no'} onChange={(event) => setDryRun(event.target.value === 'yes')}>
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Confirm Non-Dry-Run Submit
          <select
            value={confirmNonDryRunSubmission ? 'yes' : 'no'}
            onChange={(event) => setConfirmNonDryRunSubmission(event.target.value === 'yes')}
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Use Saved Workday Credentials
          <select
            value={useSavedWorkdayCredentials ? 'yes' : 'no'}
            onChange={(event) => setUseSavedWorkdayCredentials(event.target.value === 'yes')}
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <label>
          Batch Max Jobs
          <input
            type="number"
            min={1}
            value={batchMaxApplications}
            onChange={(event) => {
              const parsed = Number.parseInt(event.target.value || '1', 10);
              setBatchMaxApplications(Number.isFinite(parsed) ? Math.max(1, parsed) : 1);
            }}
          />
        </label>
        <label>
          Batch Min Score (optional)
          <input
            type="number"
            step="0.1"
            min={0}
            max={10}
            value={batchMinScore}
            onChange={(event) => setBatchMinScore(event.target.value)}
            placeholder="e.g. 6.5"
          />
        </label>
        <label className="wide">
          Batch Platforms
          <div className="toolbar">
            {BATCH_PLATFORM_OPTIONS.map((platform) => (
              <label key={platform}>
                <input
                  type="checkbox"
                  checked={batchPlatforms.includes(platform)}
                  onChange={() => toggleBatchPlatform(platform)}
                />
                {platform}
              </label>
            ))}
          </div>
        </label>
      </div>

      <div className="toolbar">
        <button
          type="button"
          disabled={running || batchRunning || !jobUrl.trim()}
          onClick={() => void simulate()}
        >
          {running ? 'Running...' : 'Simulate Easy Apply'}
        </button>
        <button type="button" disabled={running || batchRunning} onClick={() => void runBatch()}>
          {batchRunning ? 'Running Batch...' : 'Run Batch Review (Selected Portals)'}
        </button>
        <button type="button" disabled={running || batchRunning} onClick={() => void fetchStatus()}>
          Refresh Status
        </button>
      </div>

      {!dryRun && mode !== 'review' && !confirmNonDryRunSubmission ? (
        <p className="error">
          Non-dry-run {mode} runs are blocked until you set "Confirm Non-Dry-Run Submit" to yes.
        </p>
      ) : null}

      {status ? (
        <p>
          {status.message} Session: <strong>{status.sessionType}</strong>
          {status.cdpEndpoint ? ` (${status.cdpEndpoint})` : ''}
        </p>
      ) : null}
      {error ? <p className="error">Error: {error}</p> : null}

      {batchResult ? (
        <article className="panel-output">
          <h3>Batch Run Summary</h3>
          <p>
            <strong>Run:</strong> {batchResult.runId}
          </p>
          <p>
            Mode: {batchResult.mode} | Dry run: {batchResult.dryRun ? 'yes' : 'no'} | Selected:{' '}
            {batchResult.totalSelected} | Processed: {batchResult.processed}
          </p>
          <p>
            Waiting review: {batchResult.waitingReview} | Submitted: {batchResult.submitted} |
            Skipped: {batchResult.skipped} | Failed: {batchResult.failed}
          </p>
          {batchResult.notes.length > 0 ? (
            <ul className="list">
              {batchResult.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>
          ) : null}
          <h4>Per-Job Results</h4>
          <ul className="list">
            {batchResult.results.map((entry) => (
              <li key={`${entry.jobId}-${entry.applicationId ?? 'none'}`}>
                <strong>{entry.pageTitle || entry.jobUrl}</strong>
                <div className="meta">
                  {entry.state}
                  {entry.reasonCode ? ` (${entry.reasonCode})` : ''} | resume:{' '}
                  {entry.resumeUsed?.source ?? 'none'}
                </div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      {result ? (
        <div className="modal-backdrop">
          <div className="modal">
            <h3>Pre-Submission Summary</h3>
            <p>
              <strong>Job:</strong> {result.pageTitle || result.jobUrl}
            </p>
            <p>
              <strong>Easy Apply Opened:</strong> {result.reachedEasyApply ? 'Yes' : 'No'}
            </p>
            <p>
              <strong>Review Step Reached:</strong> {result.reachedReviewStep ? 'Yes' : 'No'}
            </p>
            <p>
              <strong>Run State:</strong> {result.state}
              {result.reasonCode ? ` (${result.reasonCode})` : ''}
            </p>
            <p>
              <strong>Resume:</strong>{' '}
              {result.resumeUsed
                ? `${result.resumeUsed.label} [${result.resumeUsed.source ?? 'base'}] (${result.resumeUsed.storedPath})`
                : 'None'}
            </p>

            <h4>Filled Fields</h4>
            <ul className="list">
              {result.filledFields.length === 0 ? (
                <li>No fields were auto-filled.</li>
              ) : (
                result.filledFields.map((field) => <li key={field}>{field}</li>)
              )}
            </ul>

            <h4>Question Answers</h4>
            <ul className="list">
              {result.questionAnswers.length === 0 ? (
                <li>No screening questions were answered.</li>
              ) : (
                result.questionAnswers.map((entry) => (
                  <li key={`${entry.question}-${entry.answer}`}>
                    <strong>{entry.question}</strong>
                    <div className="meta">
                      {entry.answer} | {entry.type} | source: {entry.source}
                    </div>
                  </li>
                ))
              )}
            </ul>

            <h4>Detected Buttons</h4>
            <ul className="list">
              {result.detectedButtons.length === 0 ? (
                <li>No action buttons detected.</li>
              ) : (
                result.detectedButtons.map((button) => <li key={button}>{button}</li>)
              )}
            </ul>

            <h4>Notes</h4>
            <ul className="list">
              {result.notes.map((note) => (
                <li key={note}>{note}</li>
              ))}
            </ul>

            <div className="toolbar">
              <button type="button" onClick={() => setResult(null)}>
                Close Summary
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  );
}
