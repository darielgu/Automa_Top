import { useEffect, useState, type ReactElement } from 'react';
import type { AutomationStatus, PortalSessionStatus } from '../../shared/types';

export function BrowserSessionPanel(): ReactElement {
  const [headless, setHeadless] = useState(false);
  const [cdpEndpoint, setCdpEndpoint] = useState('');
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<AutomationStatus | null>(null);
  const [portalSessions, setPortalSessions] = useState<PortalSessionStatus[]>([]);
  const [error, setError] = useState<string | null>(null);

  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const [nextStatus, nextSessions] = await Promise.all([
        window.automaApi.automation.status(),
        window.automaApi.automation.getPortalSessions()
      ]);
      setStatus(nextStatus);
      setPortalSessions(nextSessions);
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : 'Failed to refresh browser session.');
    } finally {
      setLoading(false);
    }
  }

  async function initEmbedded(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      await window.automaApi.automation.initSession({
        headless
      });
      await refresh();
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : 'Failed to initialize embedded session.');
    } finally {
      setLoading(false);
    }
  }

  async function attachCdp(): Promise<void> {
    if (!cdpEndpoint.trim()) {
      setError('Enter a CDP endpoint first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await window.automaApi.automation.initSession({
        headless,
        cdpEndpoint: cdpEndpoint.trim()
      });
      await refresh();
    } catch (sessionError) {
      setError(sessionError instanceof Error ? sessionError.message : 'Failed to attach CDP session.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  return (
    <section className="panel">
      <h2>Browser Session</h2>
      <p>
        Initialize embedded or CDP browser sessions, then inspect per-portal session/login status for
        LinkedIn, Greenhouse, Ashby, Lever, and Workday.
      </p>

      <div className="form-grid">
        <label>
          Headless
          <select value={headless ? 'yes' : 'no'} onChange={(event) => setHeadless(event.target.value === 'yes')}>
            <option value="no">No (recommended)</option>
            <option value="yes">Yes</option>
          </select>
        </label>
        <label className="wide">
          CDP Endpoint
          <input
            value={cdpEndpoint}
            onChange={(event) => setCdpEndpoint(event.target.value)}
            placeholder="http://127.0.0.1:9222"
          />
        </label>
      </div>

      <div className="toolbar">
        <button type="button" onClick={() => void initEmbedded()} disabled={loading}>
          Start Embedded Session
        </button>
        <button type="button" onClick={() => void attachCdp()} disabled={loading || !cdpEndpoint.trim()}>
          Attach CDP Session
        </button>
        <button type="button" onClick={() => void refresh()} disabled={loading}>
          Refresh Session Status
        </button>
      </div>

      {error ? <p className="error">Error: {error}</p> : null}
      {loading ? <p>Working...</p> : null}

      {status ? (
        <article className="panel-output">
          <h3>Current Session</h3>
          <p>
            Mode: {status.mode} | Running: {status.running ? 'yes' : 'no'} | Session Type:{' '}
            {status.sessionType}
          </p>
          <p>{status.message}</p>
          {status.cdpEndpoint ? <p>CDP: {status.cdpEndpoint}</p> : null}
        </article>
      ) : null}

      <article className="panel-output">
        <h3>Portal Session Status</h3>
        <ul className="list">
          {portalSessions.map((entry) => (
            <li key={entry.platform}>
              <strong>{entry.platform}</strong> | requires login:{' '}
              {entry.requiresLogin ? 'yes' : 'no'} | signed in: {entry.signedIn ? 'yes' : 'no'}
              <div className="meta">
                cookies: {entry.cookieCount} | {entry.note}
              </div>
            </li>
          ))}
        </ul>
      </article>
    </section>
  );
}
