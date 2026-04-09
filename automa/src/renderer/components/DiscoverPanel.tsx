import { useEffect, useState, type ReactElement } from 'react';
import type {
  AutomationPlatform,
  DiscoverScanResult,
  JobRecord,
  PortalScannerConfig
} from '../../shared/types';

const PLATFORM_OPTIONS: AutomationPlatform[] = [
  'linkedin',
  'greenhouse',
  'ashby',
  'lever',
  'workday',
  'other'
];

export function DiscoverPanel(): ReactElement {
  const [config, setConfig] = useState<PortalScannerConfig | null>(null);
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [keyword, setKeyword] = useState('');
  const [location, setLocation] = useState('');
  const [platforms, setPlatforms] = useState<AutomationPlatform[]>([]);
  const [scanResult, setScanResult] = useState<DiscoverScanResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function togglePlatform(platform: AutomationPlatform): void {
    setPlatforms((current) =>
      current.includes(platform)
        ? current.filter((item) => item !== platform)
        : [...current, platform]
    );
  }

  function keywordsList(): string[] {
    return keyword
      .split(',')
      .map((item) => item.trim())
      .filter(Boolean);
  }

  async function refresh(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const [nextConfig, nextJobs] = await Promise.all([
        window.automaApi.discover.getPortalConfig(),
        window.automaApi.discover.searchJobs({
          keyword: keyword.trim() || undefined,
          location: location.trim() || undefined,
          platforms: platforms.length > 0 ? platforms : undefined
        })
      ]);
      setConfig(nextConfig);
      setJobs(nextJobs);
    } catch (refreshError) {
      setError(refreshError instanceof Error ? refreshError.message : 'Failed to load discover data.');
    } finally {
      setLoading(false);
    }
  }

  async function runScan(): Promise<void> {
    setLoading(true);
    setError(null);
    setScanResult(null);
    try {
      const result = await window.automaApi.discover.scanPortals({
        keywords: keywordsList(),
        location: location.trim() || undefined,
        platforms: platforms.length > 0 ? platforms : undefined
      });
      setScanResult(result);
      await refresh();
    } catch (scanError) {
      setError(scanError instanceof Error ? scanError.message : 'Portal scan failed.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <section className="panel">
      <h2>Discover Jobs</h2>
      <p>
        Scan configured company portals and search discovered jobs by keyword, location, and
        platform. Scores come from the fit-scoring module and are persisted.
      </p>

      <div className="form-grid">
        <label className="wide">
          Keywords (comma separated)
          <input
            value={keyword}
            onChange={(event) => setKeyword(event.target.value)}
            placeholder="software engineer, machine learning, backend"
          />
        </label>
        <label>
          Location
          <input
            value={location}
            onChange={(event) => setLocation(event.target.value)}
            placeholder="San Francisco, CA"
          />
        </label>
        <label className="wide">
          Platforms
          <div className="toolbar">
            {PLATFORM_OPTIONS.map((platform) => (
              <label key={platform}>
                <input
                  type="checkbox"
                  checked={platforms.includes(platform)}
                  onChange={() => togglePlatform(platform)}
                />
                {platform}
              </label>
            ))}
          </div>
        </label>
      </div>

      <div className="toolbar">
        <button type="button" disabled={loading} onClick={() => void runScan()}>
          Scan Target Portals
        </button>
        <button type="button" disabled={loading} onClick={() => void refresh()}>
          Search Local Jobs
        </button>
      </div>

      {config ? (
        <p>
          Portal config v{config.version} with <strong>{config.targets.length}</strong> targets.
        </p>
      ) : null}

      {scanResult ? (
        <p>
          Scan completed: {scanResult.scannedTargets} targets, {scanResult.createdJobs} jobs upserted.
        </p>
      ) : null}

      {error ? <p className="error">Error: {error}</p> : null}
      {loading ? <p>Working...</p> : null}

      <h3>Discovered Jobs ({jobs.length})</h3>
      <ul className="list">
        {jobs.length === 0 ? (
          <li>No jobs found for current filters.</li>
        ) : (
          jobs.map((job) => (
            <li key={job.id}>
              <strong>{job.title}</strong> at {job.company}
              <div className="meta">
                {job.platform} | {job.location ?? 'Unknown location'} | score: {job.score ?? 'n/a'}
              </div>
              {job.scoreReasons && job.scoreReasons.length > 0 ? (
                <div className="meta">{job.scoreReasons.slice(0, 3).join(' | ')}</div>
              ) : null}
            </li>
          ))
        )}
      </ul>
    </section>
  );
}
