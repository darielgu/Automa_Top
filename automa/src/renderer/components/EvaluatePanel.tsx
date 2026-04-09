import { useEffect, useState, type ReactElement } from 'react';
import type { GeneratedDocument, JobEvaluationResult, JobRecord } from '../../shared/types';

export function EvaluatePanel(): ReactElement {
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [selectedJobId, setSelectedJobId] = useState<string>('');
  const [jobUrl, setJobUrl] = useState('');
  const [result, setResult] = useState<JobEvaluationResult | null>(null);
  const [generatedDocs, setGeneratedDocs] = useState<GeneratedDocument[]>([]);
  const [docNotes, setDocNotes] = useState<string[]>([]);
  const [loading, setLoading] = useState(false);
  const [docLoading, setDocLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [docError, setDocError] = useState<string | null>(null);
  const [llmStatus, setLlmStatus] = useState<{
    provider: string;
    model: string;
    hasApiKey: boolean;
  } | null>(null);

  async function loadJobs(preferredJobId?: string): Promise<void> {
    const jobRecords = await window.automaApi.pipeline.listJobs({ platform: 'all' });
    setJobs(jobRecords);

    const nextSelectedJobId = preferredJobId || selectedJobId || jobRecords[0]?.id || '';
    setSelectedJobId(nextSelectedJobId);
  }

  async function loadDocuments(jobId: string): Promise<void> {
    if (!jobId) {
      setGeneratedDocs([]);
      return;
    }

    try {
      const docs = await window.automaApi.documents.listForJob(jobId);
      setGeneratedDocs(docs);
    } catch (documentsError) {
      setDocError(
        documentsError instanceof Error ? documentsError.message : 'Failed to load generated documents.'
      );
    }
  }

  async function ensureSampleJob(): Promise<void> {
    const now = Date.now();
    await window.automaApi.pipeline.createJob({
      url: `https://jobs.example.com/evaluate/${now}`,
      title: 'Senior Software Engineer',
      company: 'Automa Systems',
      platform: 'linkedin',
      location: 'Remote',
      rawJson: {
        description:
          'Looking for TypeScript, distributed systems, API design, and automation experience.'
      }
    });
    await loadJobs();
  }

  function inferCompanyFromUrl(url: string): string {
    try {
      const host = new URL(url).hostname;
      const name = host.split('.').slice(-2, -1)[0] || host.split('.')[0];
      return name ? name[0].toUpperCase() + name.slice(1) : 'Unknown';
    } catch {
      return 'Unknown';
    }
  }

  function inferPlatformFromUrl(url: string): JobRecord['platform'] {
    const lower = url.toLowerCase();
    if (lower.includes('linkedin.com')) return 'linkedin';
    if (lower.includes('greenhouse')) return 'greenhouse';
    if (lower.includes('ashby')) return 'ashby';
    if (lower.includes('lever.co')) return 'lever';
    if (lower.includes('myworkdayjobs')) return 'workday';
    return 'other';
  }

  async function addJobFromUrl(): Promise<void> {
    if (!jobUrl.trim()) {
      setError('Enter a job URL first.');
      return;
    }

    setLoading(true);
    setError(null);
    try {
      const created = await window.automaApi.pipeline.createJob({
        url: jobUrl.trim(),
        title: 'Discovered Job (Needs Evaluation)',
        company: inferCompanyFromUrl(jobUrl.trim()),
        platform: inferPlatformFromUrl(jobUrl.trim()),
        location: 'Unknown',
        rawJson: {
          description: 'Job added from URL in Evaluate tab.'
        }
      });
      await loadJobs(created.id);
      setResult(null);
      setDocNotes([]);
    } catch (creationError) {
      setError(creationError instanceof Error ? creationError.message : 'Failed to add job from URL.');
    } finally {
      setLoading(false);
    }
  }

  async function initialize(): Promise<void> {
    setLoading(true);
    setError(null);
    try {
      const ping = await window.automaApi.llm.ping();
      setLlmStatus({
        provider: ping.provider,
        model: ping.model,
        hasApiKey: ping.hasApiKey
      });
      await loadJobs();
    } catch (initError) {
      setError(initError instanceof Error ? initError.message : 'Failed to initialize evaluation.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void initialize();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    setDocError(null);
    void loadDocuments(selectedJobId);
  }, [selectedJobId]);

  async function runEvaluation(): Promise<void> {
    if (!selectedJobId) {
      setError('Select a job first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const evaluation = await window.automaApi.llm.evaluateJob(selectedJobId);
      setResult(evaluation);
      await loadJobs(selectedJobId);
    } catch (evalError) {
      setError(evalError instanceof Error ? evalError.message : 'Evaluation failed.');
    } finally {
      setLoading(false);
    }
  }

  async function generateTailoredDocument(kind: 'resume' | 'cover_letter'): Promise<void> {
    if (!selectedJobId) {
      setDocError('Select a job first.');
      return;
    }

    setDocLoading(true);
    setDocError(null);
    try {
      const generation = await window.automaApi.documents.generateTailored({
        jobId: selectedJobId,
        kind
      });
      setDocNotes(generation.notes);
      await loadDocuments(selectedJobId);
    } catch (generationError) {
      setDocError(
        generationError instanceof Error
          ? generationError.message
          : 'Failed to generate tailored document.'
      );
    } finally {
      setDocLoading(false);
    }
  }

  return (
    <section className="panel">
      <h2>Evaluate</h2>
      <p>
        Evaluate a saved job using resume RAG context and the configured LLM provider. Score is saved
        back into the jobs table.
      </p>

      {llmStatus ? (
        <p>
          Provider: <strong>{llmStatus.provider}</strong> | Model:{' '}
          <strong>{llmStatus.model}</strong> | API key:{' '}
          <strong>{llmStatus.hasApiKey ? 'configured' : 'missing'}</strong>
        </p>
      ) : null}

      {error ? <p className="error">Error: {error}</p> : null}
      {loading ? <p>Working...</p> : null}

      <div className="toolbar">
        <label>
          Job URL
          <input
            value={jobUrl}
            onChange={(event) => setJobUrl(event.target.value)}
            placeholder="https://www.linkedin.com/jobs/view/..."
          />
        </label>
        <label>
          Job
          <select value={selectedJobId} onChange={(event) => setSelectedJobId(event.target.value)}>
            {jobs.map((job) => (
              <option key={job.id} value={job.id}>
                {job.title} @ {job.company} ({job.score ?? 'n/a'})
              </option>
            ))}
          </select>
        </label>
        <button type="button" onClick={() => void runEvaluation()} disabled={loading || !selectedJobId}>
          Evaluate Job
        </button>
        <button
          type="button"
          onClick={() => void generateTailoredDocument('resume')}
          disabled={loading || docLoading || !selectedJobId}
        >
          {docLoading ? 'Generating...' : 'Generate Tailored Resume'}
        </button>
        <button
          type="button"
          onClick={() => void generateTailoredDocument('cover_letter')}
          disabled={loading || docLoading || !selectedJobId}
        >
          {docLoading ? 'Generating...' : 'Generate Cover Letter'}
        </button>
        <button type="button" onClick={() => void addJobFromUrl()} disabled={loading || !jobUrl.trim()}>
          Add Job From URL
        </button>
        <button type="button" onClick={() => void ensureSampleJob()} disabled={loading}>
          Add Sample Job
        </button>
        <button type="button" onClick={() => void initialize()} disabled={loading}>
          Refresh
        </button>
      </div>

      {docError ? <p className="error">Document Error: {docError}</p> : null}
      {docNotes.length > 0 ? (
        <ul className="list">
          {docNotes.map((note) => (
            <li key={note}>{note}</li>
          ))}
        </ul>
      ) : null}

      <article className="panel-output">
        <h3>Generated Documents</h3>
        <ul className="list">
          {generatedDocs.length === 0 ? (
            <li>No tailored documents generated for this job yet.</li>
          ) : (
            generatedDocs.map((doc) => (
              <li key={doc.id}>
                <strong>{doc.kind === 'resume' ? 'Resume' : 'Cover Letter'}</strong> |{' '}
                {doc.validationStatus} | {doc.templateName}
                <div className="meta">{new Date(doc.createdAt).toLocaleString()}</div>
                <div className="meta">PDF: {doc.pdfPath}</div>
              </li>
            ))
          )}
        </ul>
      </article>

      {result ? (
        <article className="panel-output">
          <h3>Result</h3>
          <p>
            <strong>Score:</strong> {result.score}/10 {result.usedFallback ? '(fallback)' : ''}
          </p>
          <p>{result.summary}</p>
          <h4>Rationale</h4>
          <ul className="list">
            {result.rationale.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>

          <h4>6-Block Evaluation</h4>
          <ul className="list">
            <li>
              <strong>Role Summary</strong>
              <div className="meta">{result.blocks.roleSummary}</div>
            </li>
            <li>
              <strong>CV Match &amp; Gaps</strong>
              <div className="meta">{result.blocks.cvMatchAndGaps.join(' | ')}</div>
            </li>
            <li>
              <strong>Level Strategy</strong>
              <div className="meta">{result.blocks.levelStrategy}</div>
            </li>
            <li>
              <strong>Compensation &amp; Geography</strong>
              <div className="meta">{result.blocks.compensationGeography}</div>
            </li>
            <li>
              <strong>Personalization Hooks</strong>
              <div className="meta">{result.blocks.personalizationHooks.join(' | ')}</div>
            </li>
            <li>
              <strong>Interview Prep</strong>
              <div className="meta">{result.blocks.interviewPrep.join(' | ')}</div>
            </li>
            <li>
              <strong>Recommended Action</strong>
              <div className="meta">{result.blocks.recommendedAction}</div>
            </li>
          </ul>

          <h4>Sources</h4>
          <ul className="list">
            {result.sources.length === 0 ? (
              <li>No resume snippets available.</li>
            ) : (
              result.sources.map((source) => (
                <li key={source.resumeId}>
                  <strong>{source.label}</strong> (score {source.score.toFixed(3)})
                  <div className="meta">{source.snippet}</div>
                </li>
              ))
            )}
          </ul>
        </article>
      ) : null}
    </section>
  );
}
