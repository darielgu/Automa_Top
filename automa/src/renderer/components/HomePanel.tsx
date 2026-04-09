import { useEffect, useState, type ReactElement } from 'react';
import type { AppSettings, DiagnosticsResult, Profile } from '../../shared/types';

export function HomePanel(): ReactElement {
  const [settings, setSettings] = useState<AppSettings | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [diagnostics, setDiagnostics] = useState<DiagnosticsResult | null>(null);
  const [safetyAccepted, setSafetyAccepted] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);

  async function loadSettings(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const [value, loadedProfile] = await Promise.all([
        window.automaApi.settings.get(),
        window.automaApi.profile.get()
      ]);
      setSettings(value);
      setProfile(loadedProfile);
      setSafetyAccepted(value.onboarding.acceptedSafetyNotice);
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Failed to load settings.');
    } finally {
      setLoading(false);
    }
  }

  const onboardingProfileChecks = profile
    ? [
        {
          label: 'Core contact profile',
          ok: Boolean(profile.personal.fullName && profile.personal.email && profile.personal.phone),
          detail: 'Required for any portal submit path.'
        },
        {
          label: 'School',
          ok: Boolean(profile.education[0]?.institution),
          detail: 'Primary school/institution used for ATS education prompts.'
        },
        {
          label: 'Degree',
          ok: Boolean(profile.education[0]?.degree),
          detail: 'Primary degree used for required education questions.'
        },
        {
          label: 'Education year',
          ok: Boolean(profile.education[0]?.year),
          detail: 'Graduation year used for date/year education fields.'
        },
        {
          label: 'Demographic defaults',
          ok: Boolean(
            profile.demographics.gender &&
              profile.demographics.hispanicLatino &&
              profile.demographics.veteranStatus &&
              profile.demographics.disabilityStatus
          ),
          detail: 'Gender/Hispanic/Veteran/Disability answers for required self-ID prompts.'
        },
        {
          label: 'Transcript path',
          ok: Boolean(profile.documents.transcriptPath && profile.documents.transcriptPath.trim().length > 0),
          detail: 'Used when internships request transcript upload.'
        }
      ]
    : [];

  useEffect(() => {
    void loadSettings();
  }, []);

  async function runDiagnostics(): Promise<void> {
    setLoading(true);
    setError(null);
    setStatus(null);
    try {
      const value = await window.automaApi.diagnostics.run();
      setDiagnostics(value);
      setStatus(value.ok ? 'Diagnostics passed.' : 'Diagnostics completed with issues.');
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Diagnostics failed.');
    } finally {
      setLoading(false);
    }
  }

  async function completeFirstRun(): Promise<void> {
    if (!settings) {
      return;
    }
    if (!safetyAccepted) {
      setError('You must acknowledge the safety notice to complete first-run setup.');
      return;
    }

    setSaving(true);
    setError(null);
    setStatus(null);
    try {
      const saved = await window.automaApi.settings.update({
        onboarding: {
          ...settings.onboarding,
          acceptedSafetyNotice: true,
          firstRunCompleted: true,
          lastCompletedAt: new Date().toISOString()
        }
      });
      setSettings(saved);
      setStatus('First-run onboarding completed.');
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : 'Failed to save onboarding state.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="panel">
      <h1>Automa Desktop</h1>
      <p>
        Local-first automation cockpit for one job seeker. Your profile, resumes, runs, and analytics
        stay on this machine unless you explicitly export data.
      </p>

      {error ? <p className="error">Error: {error}</p> : null}
      {status ? <p>{status}</p> : null}
      {loading ? <p>Loading...</p> : null}

      <h2>Safety & Mode Guidance</h2>
      <ul className="list">
        <li>
          <strong>Review mode (recommended):</strong>
          <div className="meta">Automa pauses before submission so you can verify details.</div>
        </li>
        <li>
          <strong>Autonomous mode:</strong>
          <div className="meta">Use only when you trust defaults and score thresholds.</div>
        </li>
        <li>
          <strong>Batch mode:</strong>
          <div className="meta">Processes many jobs with caps, retries, and policy gating.</div>
        </li>
      </ul>

      <p>
        Risky actions are explicit and reversible where possible. Keep Workday auto-login disabled
        unless you intentionally want saved credentials used during eligible runs.
      </p>

      {settings ? (
        <article>
          <h3>First-Run Checklist</h3>
          <ul className="list">
            <li>
              <strong>Onboarding status</strong>
              <div className="meta">
                {settings.onboarding.firstRunCompleted ? 'completed' : 'pending'}
                {settings.onboarding.lastCompletedAt
                  ? ` | completed at ${new Date(settings.onboarding.lastCompletedAt).toLocaleString()}`
                  : ''}
              </div>
            </li>
            <li>
              <strong>Safety acknowledgement</strong>
              <div className="meta">
                {settings.onboarding.acceptedSafetyNotice ? 'accepted' : 'not accepted'}
              </div>
            </li>
            <li>
              <strong>LLM API key binding</strong>
              <div className="meta">Configured env var: {settings.llm.apiKeyEnvVar || 'OPENAI_API_KEY'}</div>
            </li>
            {onboardingProfileChecks.map((check) => (
              <li key={check.label}>
                <strong>
                  {check.label} | {check.ok ? 'ready' : 'missing'}
                </strong>
                <div className="meta">{check.detail}</div>
              </li>
            ))}
          </ul>

          <label>
            <input
              type="checkbox"
              checked={safetyAccepted}
              onChange={(event) => setSafetyAccepted(event.target.checked)}
            />
            I understand Automa should be run in review mode by default and I will verify submissions.
          </label>

          <div className="toolbar">
            <button type="button" onClick={() => void completeFirstRun()} disabled={saving || loading}>
              {saving ? 'Saving...' : 'Complete First-Run Setup'}
            </button>
            <button type="button" onClick={() => void runDiagnostics()} disabled={loading || saving}>
              Run Diagnostics
            </button>
            <button type="button" onClick={() => void loadSettings()} disabled={loading || saving}>
              Reload
            </button>
          </div>
        </article>
      ) : null}

      {diagnostics ? (
        <article>
          <h3>Diagnostics Report</h3>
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
    </section>
  );
}
