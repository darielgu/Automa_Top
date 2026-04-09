import { useState, type ReactElement } from 'react';

interface StubPanelProps {
  title: string;
  description: string;
  actionLabel: string;
  onRun: () => Promise<unknown>;
}

export function StubPanel({
  title,
  description,
  actionLabel,
  onRun
}: StubPanelProps): ReactElement {
  const [loading, setLoading] = useState(false);
  const [result, setResult] = useState<unknown>(null);
  const [error, setError] = useState<string | null>(null);

  async function handleRun(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const value = await onRun();
      setResult(value);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Unknown error');
    } finally {
      setLoading(false);
    }
  }

  return (
    <section className="panel">
      <h2>{title}</h2>
      <p>{description}</p>
      <button type="button" onClick={handleRun} disabled={loading}>
        {loading ? 'Loading...' : actionLabel}
      </button>
      {error && <p className="error">Error: {error}</p>}
      {result !== null && (
        <pre className="panel-output">{JSON.stringify(result, null, 2)}</pre>
      )}
    </section>
  );
}
