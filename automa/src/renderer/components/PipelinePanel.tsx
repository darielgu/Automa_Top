import { useEffect, useMemo, useState, type ReactElement } from 'react';
import type {
  ApplicationRecord,
  ApplicationStatus,
  ApplyMode,
  AutomationPlatform,
  JobRecord,
  PipelineAnalyticsSummary,
  PipelineFilters,
  PipelineIntegrityResult,
  RecoverableRunRecord,
  ReliabilitySchedulerStatus,
  ReviewApplicationRecord,
  RunEventRecord
} from '../../shared/types';

const platformOptions: Array<AutomationPlatform | 'all'> = [
  'all',
  'linkedin',
  'greenhouse',
  'ashby',
  'lever',
  'workday',
  'other'
];

const statusOptions: Array<ApplicationStatus | 'all'> = [
  'all',
  'draft',
  'pending',
  'in_progress',
  'waiting_review',
  'submitted',
  'failed',
  'skipped'
];

const modeOptions: Array<ApplyMode | 'all'> = ['all', 'review', 'autonomous', 'batch'];

function toDateString(value?: string | null): string {
  if (!value) {
    return 'n/a';
  }
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

function parseNumeric(value: string): number | null {
  const trimmed = value.trim();
  if (!trimmed) {
    return null;
  }
  const parsed = Number.parseFloat(trimmed);
  return Number.isFinite(parsed) ? parsed : null;
}

export function PipelinePanel(): ReactElement {
  const [filters, setFilters] = useState<PipelineFilters>({
    platform: 'all',
    status: 'all',
    mode: 'all',
    timeRangeDays: 30,
    minScore: null,
    maxScore: null
  });
  const [jobs, setJobs] = useState<JobRecord[]>([]);
  const [applications, setApplications] = useState<ApplicationRecord[]>([]);
  const [analytics, setAnalytics] = useState<PipelineAnalyticsSummary | null>(null);
  const [events, setEvents] = useState<RunEventRecord[]>([]);
  const [reviewQueue, setReviewQueue] = useState<ReviewApplicationRecord[]>([]);
  const [recoverableRuns, setRecoverableRuns] = useState<RecoverableRunRecord[]>([]);
  const [reliabilityStatus, setReliabilityStatus] = useState<ReliabilitySchedulerStatus | null>(null);
  const [reviewEdits, setReviewEdits] = useState<Record<string, string>>({});
  const [resumeHeadless, setResumeHeadless] = useState(false);
  const [resumeDocumentMode, setResumeDocumentMode] = useState<'base' | 'tailored'>('base');
  const [includeLlmUsage, setIncludeLlmUsage] = useState(false);
  const [minScoreText, setMinScoreText] = useState('');
  const [maxScoreText, setMaxScoreText] = useState('');
  const [loading, setLoading] = useState(false);
  const [actionRunning, setActionRunning] = useState(false);
  const [integrityRunning, setIntegrityRunning] = useState(false);
  const [integrityCheckLinks, setIntegrityCheckLinks] = useState(true);
  const [integrityTimeoutMs, setIntegrityTimeoutMs] = useState(6000);
  const [integrityMaxJobs, setIntegrityMaxJobs] = useState(150);
  const [integrityResult, setIntegrityResult] = useState<PipelineIntegrityResult | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const selectedJob = useMemo(() => jobs[0], [jobs]);

  async function refreshData(
    currentFilters: PipelineFilters = filters,
    includeUsage: boolean = includeLlmUsage
  ): Promise<void> {
    setLoading(true);
    setError(null);
    setStatus(null);
    try {
      const [
        jobRecords,
        applicationRecords,
        analyticsSummary,
        runEvents,
        reviewItems,
        recoverable,
        reliability
      ] = await Promise.all([
        window.automaApi.pipeline.listJobs(currentFilters),
        window.automaApi.pipeline.listApplications(currentFilters),
        window.automaApi.pipeline.getAnalyticsSummary({
          filters: currentFilters,
          includeLlmUsage: includeUsage
        }),
        window.automaApi.pipeline.listRunEvents({
          limit: 100,
          timeRangeDays: currentFilters.timeRangeDays ?? 'all'
        }),
        window.automaApi.pipeline.listReviewQueue(120),
        window.automaApi.pipeline.listRecoverableRuns(50),
        window.automaApi.reliability.status()
      ]);

      setJobs(jobRecords);
      setApplications(applicationRecords);
      setAnalytics(analyticsSummary);
      setEvents(runEvents);
      setReviewQueue(reviewItems);
      setRecoverableRuns(recoverable);
      setReliabilityStatus(reliability);
      setReviewEdits((current) => {
        const next = { ...current };
        for (const item of reviewItems) {
          for (const answer of item.questionAnswers) {
            if (typeof next[answer.answerId] !== 'string') {
              next[answer.answerId] = answer.answerText;
            }
          }
        }
        return next;
      });
    } catch (fetchError) {
      setError(fetchError instanceof Error ? fetchError.message : 'Failed to fetch pipeline data.');
    } finally {
      setLoading(false);
    }
  }

  async function createSampleJob(): Promise<void> {
    const now = Date.now();
    await window.automaApi.pipeline.createJob({
      url: `https://jobs.example.com/listings/${now}`,
      title: 'Software Engineer',
      company: 'Automa Labs',
      platform: 'linkedin',
      location: 'San Francisco, CA',
      score: 7.8,
      scoreReasons: ['Strong skills overlap', 'Role level aligned'],
      rawJson: {
        source: 'pipeline-sample'
      }
    });
    await refreshData();
  }

  async function createSampleApplication(): Promise<void> {
    const job = selectedJob;
    if (!job) {
      await createSampleJob();
      return;
    }

    await window.automaApi.pipeline.createApplication({
      jobId: job.id,
      runConfig: {
        mode: 'review',
        dryRun: true,
        maxApplications: 1,
        minScore: 0
      }
    });
    await refreshData();
  }

  useEffect(() => {
    void (async () => {
      try {
        const settings = await window.automaApi.settings.get();
        const includeUsage = settings.analytics.includeLlmUsageSummary;
        setIncludeLlmUsage(includeUsage);
        await refreshData(filters, includeUsage);
      } catch {
        await refreshData();
      }
    })();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleFilterChange(next: PipelineFilters): Promise<void> {
    setFilters(next);
    await refreshData(next, includeLlmUsage);
  }

  async function applyScoreFilters(): Promise<void> {
    const nextFilters: PipelineFilters = {
      ...filters,
      minScore: parseNumeric(minScoreText),
      maxScore: parseNumeric(maxScoreText)
    };
    await handleFilterChange(nextFilters);
  }

  async function runIntegrityJobs(): Promise<void> {
    setIntegrityRunning(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.pipeline.runIntegrityJobs({
        checkLinks: integrityCheckLinks,
        timeoutMs: Math.max(1000, integrityTimeoutMs),
        maxJobsToCheck: Math.max(1, integrityMaxJobs)
      });
      setIntegrityResult(result);
      await refreshData(filters, includeLlmUsage);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Integrity jobs failed.');
    } finally {
      setIntegrityRunning(false);
    }
  }

  function getEditedAnswersForApplication(
    application: ReviewApplicationRecord
  ): Array<{ answerId: string; answerText: string }> {
    return application.questionAnswers
      .map((entry) => {
        const next = reviewEdits[entry.answerId];
        if (typeof next !== 'string') {
          return null;
        }
        if (next.trim() === entry.answerText.trim()) {
          return null;
        }
        return {
          answerId: entry.answerId,
          answerText: next
        };
      })
      .filter((item): item is { answerId: string; answerText: string } => Boolean(item));
  }

  async function applyReviewAction(
    application: ReviewApplicationRecord,
    action: 'submit' | 'skip'
  ): Promise<void> {
    setActionRunning(true);
    setError(null);
    setStatus(null);
    try {
      const edits = getEditedAnswersForApplication(application);
      const result = await window.automaApi.pipeline.applyReviewDecision({
        applicationId: application.applicationId,
        action,
        reasonCode: action === 'skip' ? 'MANUAL_REVIEW_SKIP' : undefined,
        edits
      });
      setStatus(
        `${result.message} answers updated: ${result.updatedAnswers}. application: ${result.applicationId}.`
      );
      await refreshData(filters, includeLlmUsage);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Failed to apply review decision.');
    } finally {
      setActionRunning(false);
    }
  }

  async function resumeRecoverableRun(sourceRunId: string): Promise<void> {
    setActionRunning(true);
    setError(null);
    setStatus(null);
    try {
      const result = await window.automaApi.pipeline.resumeRecoverableRun({
        sourceRunId,
        headless: resumeHeadless,
        documentMode: resumeDocumentMode
      });
      setStatus(
        `Resumed ${result.selectedJobs} jobs from ${result.sourceRunId} into ${result.resumedRunId}. processed=${result.processed}, submitted=${result.submitted}, waiting_review=${result.waitingReview}, skipped=${result.skipped}, failed=${result.failed}.`
      );
      await refreshData(filters, includeLlmUsage);
    } catch (runError) {
      setError(runError instanceof Error ? runError.message : 'Failed to resume recoverable run.');
    } finally {
      setActionRunning(false);
    }
  }

  return (
    <section className="panel">
      <h2>Pipeline &amp; Analytics</h2>
      <p>
        Application tracking is local-first. Filters control pipeline rows and analytics summaries.
        Run logs include policy events so skip/fail decisions are auditable.
      </p>

      <div className="toolbar">
        <label>
          Platform
          <select
            value={filters.platform ?? 'all'}
            onChange={(event) =>
              void handleFilterChange({
                ...filters,
                platform: event.target.value as PipelineFilters['platform']
              })
            }
          >
            {platformOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label>
          Status
          <select
            value={filters.status ?? 'all'}
            onChange={(event) =>
              void handleFilterChange({
                ...filters,
                status: event.target.value as PipelineFilters['status']
              })
            }
          >
            {statusOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label>
          Mode
          <select
            value={filters.mode ?? 'all'}
            onChange={(event) =>
              void handleFilterChange({
                ...filters,
                mode: event.target.value as PipelineFilters['mode']
              })
            }
          >
            {modeOptions.map((option) => (
              <option key={option} value={option}>
                {option}
              </option>
            ))}
          </select>
        </label>
        <label>
          Time Range
          <select
            value={filters.timeRangeDays ?? 'all'}
            onChange={(event) => {
              const value = event.target.value;
              void handleFilterChange({
                ...filters,
                timeRangeDays: value === 'all' ? 'all' : Number.parseInt(value, 10)
              });
            }}
          >
            <option value="all">all</option>
            <option value="7">7 days</option>
            <option value="30">30 days</option>
            <option value="90">90 days</option>
          </select>
        </label>
        <label>
          Min Score
          <input
            type="number"
            step="0.1"
            min={0}
            max={10}
            value={minScoreText}
            onChange={(event) => setMinScoreText(event.target.value)}
            placeholder="e.g. 6.5"
          />
        </label>
        <label>
          Max Score
          <input
            type="number"
            step="0.1"
            min={0}
            max={10}
            value={maxScoreText}
            onChange={(event) => setMaxScoreText(event.target.value)}
            placeholder="e.g. 9.5"
          />
        </label>
        <button
          type="button"
          onClick={() => void applyScoreFilters()}
          disabled={loading || actionRunning}
        >
          Apply Score Filter
        </button>
        <label>
          Integrity Link Checks
          <select
            value={integrityCheckLinks ? 'yes' : 'no'}
            onChange={(event) => setIntegrityCheckLinks(event.target.value === 'yes')}
          >
            <option value="yes">yes</option>
            <option value="no">no</option>
          </select>
        </label>
        <label>
          Integrity Timeout (ms)
          <input
            type="number"
            min={1000}
            step={500}
            value={integrityTimeoutMs}
            onChange={(event) =>
              setIntegrityTimeoutMs(Math.max(1000, Number.parseInt(event.target.value || '6000', 10)))
            }
          />
        </label>
        <label>
          Max Jobs Checked
          <input
            type="number"
            min={1}
            step={1}
            value={integrityMaxJobs}
            onChange={(event) =>
              setIntegrityMaxJobs(Math.max(1, Number.parseInt(event.target.value || '150', 10)))
            }
          />
        </label>
        <button
          type="button"
          disabled={loading || integrityRunning || actionRunning}
          onClick={() => void runIntegrityJobs()}
        >
          {integrityRunning ? 'Running Integrity...' : 'Run Integrity Jobs'}
        </button>
        <label>
          LLM Usage in Analytics
          <select
            value={includeLlmUsage ? 'yes' : 'no'}
            onChange={(event) => {
              const value = event.target.value === 'yes';
              setIncludeLlmUsage(value);
              void refreshData(filters, value);
            }}
          >
            <option value="no">no</option>
            <option value="yes">yes</option>
          </select>
        </label>
        <button type="button" onClick={() => void createSampleJob()} disabled={loading || actionRunning}>
          Create Sample Job
        </button>
        <button
          type="button"
          onClick={() => void createSampleApplication()}
          disabled={loading || actionRunning}
        >
          Create Sample Application
        </button>
        <button type="button" onClick={() => void refreshData()} disabled={loading || actionRunning}>
          Refresh
        </button>
      </div>

      {error && <p className="error">Error: {error}</p>}
      {status && <p>{status}</p>}
      {reliabilityStatus && reliabilityStatus.lastError ? (
        <p className="error">
          Reliability alert: {reliabilityStatus.lastError}
          {reliabilityStatus.history.find((item) => !item.ok)?.job
            ? ` (latest failed job: ${reliabilityStatus.history.find((item) => !item.ok)?.job})`
            : ''}
        </p>
      ) : null}
      {loading && <p>Loading...</p>}

      {analytics ? (
        <div className="grid">
          <article>
            <h3>Totals</h3>
            <ul className="list">
              <li>Total applications: {analytics.totals.applications}</li>
              <li>Submitted: {analytics.totals.submitted}</li>
              <li>Waiting review: {analytics.totals.waitingReview}</li>
              <li>Skipped: {analytics.totals.skipped}</li>
              <li>Failed: {analytics.totals.failed}</li>
            </ul>
            {analytics.llmUsage ? (
              <>
                <h4>LLM Usage</h4>
                <ul className="list">
                  <li>
                    Total calls: {analytics.llmUsage.totalCalls} | tokens:{' '}
                    {analytics.llmUsage.totalTokens}
                  </li>
                  {analytics.llmUsage.byProvider.map((item) => (
                    <li key={item.provider}>
                      {item.provider}: {item.calls} calls / {item.totalTokens} tokens
                    </li>
                  ))}
                </ul>
              </>
            ) : null}
          </article>

          <article>
            <h3>Applications Over Time</h3>
            <ul className="list">
              {analytics.applicationsOverTime.map((point) => (
                <li key={point.date}>
                  <strong>{point.date}</strong>
                  <div className="meta">
                    {point.count} {point.count === 1 ? 'application' : 'applications'}
                  </div>
                </li>
              ))}
            </ul>
          </article>
        </div>
      ) : null}

      {analytics ? (
        <div className="grid">
          <article>
            <h3>Applications by Platform</h3>
            <ul className="list">
              {analytics.applicationsByPlatform.map((item) => (
                <li key={item.platform}>
                  <strong>{item.platform}</strong>
                  <div className="meta">{item.count}</div>
                </li>
              ))}
            </ul>
          </article>
          <article>
            <h3>Score Distribution (Submitted Jobs)</h3>
            <ul className="list">
              {analytics.scoreDistribution.map((item) => (
                <li key={item.bucket}>
                  <strong>{item.bucket}</strong>
                  <div className="meta">{item.count}</div>
                </li>
              ))}
            </ul>
          </article>
        </div>
      ) : null}

      {integrityResult ? (
        <article>
          <h3>Integrity Report</h3>
          <ul className="list">
            <li>
              <strong>Run At</strong>
              <div className="meta">{toDateString(integrityResult.runAt)}</div>
            </li>
            <li>
              <strong>Deduplication</strong>
              <div className="meta">
                groups: {integrityResult.deduplication.duplicateGroupsResolved} | deleted jobs:{' '}
                {integrityResult.deduplication.duplicateJobsDeleted} | rewired refs:{' '}
                {integrityResult.deduplication.referencesRewired}
              </div>
            </li>
            <li>
              <strong>Status Normalization</strong>
              <div className="meta">
                applications: {integrityResult.normalization.applicationsNormalized} | run applications:{' '}
                {integrityResult.normalization.runApplicationsNormalized}
              </div>
            </li>
            <li>
              <strong>Link Liveness</strong>
              <div className="meta">
                checked: {integrityResult.linkLiveness.checked} | reachable:{' '}
                {integrityResult.linkLiveness.reachable} | unreachable:{' '}
                {integrityResult.linkLiveness.unreachable} | unknown:{' '}
                {integrityResult.linkLiveness.unknown}
              </div>
            </li>
            {integrityResult.notes.map((note) => (
              <li key={note}>
                <strong>Note</strong>
                <div className="meta">{note}</div>
              </li>
            ))}
          </ul>
        </article>
      ) : null}

      {reliabilityStatus ? (
        <article>
          <h3>Reliability Failures</h3>
          <ul className="list">
            {reliabilityStatus.history.filter((item) => !item.ok).slice(0, 8).length === 0 ? (
              <li>No recent reliability failures.</li>
            ) : (
              reliabilityStatus.history
                .filter((item) => !item.ok)
                .slice(0, 8)
                .map((item) => (
                  <li key={item.id}>
                    <strong>{item.job}</strong>
                    <div className="meta">
                      {new Date(item.startedAt).toLocaleString()} →{' '}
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

      <article>
        <h3>Recover Interrupted Runs ({recoverableRuns.length})</h3>
        <p>
          Resume jobs that were left in pending or in-progress states after interruptions. Waiting
          review jobs remain in the review queue.
        </p>
        <div className="toolbar">
          <label>
            Resume Headless
            <select
              value={resumeHeadless ? 'yes' : 'no'}
              onChange={(event) => setResumeHeadless(event.target.value === 'yes')}
            >
              <option value="no">no</option>
              <option value="yes">yes</option>
            </select>
          </label>
          <label>
            Resume Document Mode
            <select
              value={resumeDocumentMode}
              onChange={(event) => setResumeDocumentMode(event.target.value as 'base' | 'tailored')}
            >
              <option value="base">base</option>
              <option value="tailored">tailored</option>
            </select>
          </label>
        </div>
        <ul className="list">
          {recoverableRuns.length === 0 ? (
            <li>No recoverable runs found.</li>
          ) : (
            recoverableRuns.map((run) => (
              <li key={run.runId}>
                <strong>{run.runId}</strong>
                <div className="meta">
                  mode: {run.mode} | status: {run.status} | open jobs: {run.openJobs} (pending:{' '}
                  {run.pending}, in_progress: {run.inProgress}, waiting_review: {run.waitingReview})
                </div>
                <div className="meta">started: {toDateString(run.startedAt)}</div>
                <div className="toolbar">
                  <button
                    type="button"
                    disabled={loading || actionRunning || run.openJobs === 0}
                    onClick={() => void resumeRecoverableRun(run.runId)}
                  >
                    {actionRunning ? 'Running...' : 'Resume Interrupted Jobs'}
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      </article>

      <article>
        <h3>Run Review Queue ({reviewQueue.length})</h3>
        <p>
          Review jobs awaiting confirmation, edit answers if needed, then skip or mark submitted.
        </p>
        <ul className="list">
          {reviewQueue.length === 0 ? (
            <li>No applications currently waiting review.</li>
          ) : (
            reviewQueue.map((item) => (
              <li key={item.applicationId}>
                <strong>
                  {item.job.title} at {item.job.company}
                </strong>
                <div className="meta">
                  application: {item.applicationId} | run: {item.runId ?? 'n/a'} | mode: {item.mode} |
                  platform: {item.job.platform}
                </div>
                <div className="meta">status: {item.status}</div>
                <div className="meta">job url: {item.job.url}</div>
                {item.questionAnswers.length > 0 ? (
                  <div className="list">
                    {item.questionAnswers.map((answer) => (
                      <label key={answer.answerId}>
                        {answer.rawLabel}
                        <textarea
                          rows={2}
                          value={reviewEdits[answer.answerId] ?? answer.answerText}
                          onChange={(event) =>
                            setReviewEdits((current) => ({
                              ...current,
                              [answer.answerId]: event.target.value
                            }))
                          }
                        />
                        <div className="meta">
                          type: {answer.fieldType} | source: {answer.source}
                          {answer.fieldClassifier ? ` | classifier: ${answer.fieldClassifier}` : ''}
                          {typeof answer.matchConfidence === 'number'
                            ? ` | match: ${answer.matchConfidence.toFixed(2)}`
                            : ''}
                        </div>
                      </label>
                    ))}
                  </div>
                ) : (
                  <div className="meta">No question/answer records persisted for this application.</div>
                )}
                <div className="toolbar">
                  <button
                    type="button"
                    disabled={loading || actionRunning}
                    onClick={() =>
                      setStatus(
                        `Edit answers inline for application ${item.applicationId}, then choose Skip Job or Submit.`
                      )
                    }
                  >
                    Edit Answer
                  </button>
                  <button
                    type="button"
                    disabled={loading || actionRunning}
                    onClick={() => void applyReviewAction(item, 'skip')}
                  >
                    {actionRunning ? 'Running...' : 'Skip Job'}
                  </button>
                  <button
                    type="button"
                    disabled={loading || actionRunning}
                    onClick={() => void applyReviewAction(item, 'submit')}
                  >
                    {actionRunning ? 'Running...' : 'Submit'}
                  </button>
                </div>
              </li>
            ))
          )}
        </ul>
      </article>

      <div className="grid">
        <article>
          <h3>Jobs ({jobs.length})</h3>
          <ul className="list">
            {jobs.map((job) => (
              <li key={job.id}>
                <strong>{job.title}</strong> at {job.company}
                <div className="meta">
                  {job.platform} | {job.location ?? 'Unknown location'} | score: {job.score ?? 'n/a'}
                </div>
              </li>
            ))}
          </ul>
        </article>

        <article>
          <h3>Applications ({applications.length})</h3>
          <ul className="list">
            {applications.map((application) => (
              <li key={application.id}>
                <strong>{application.job.title}</strong> at {application.job.company}
                <div className="meta">
                  status: {application.status}
                  {application.reasonCode ? ` (${application.reasonCode})` : ''} | mode:{' '}
                  {application.mode} | platform: {application.job.platform} | score:{' '}
                  {application.job.score ?? 'n/a'}
                </div>
                <div className="meta">applied_at: {toDateString(application.appliedAt)}</div>
                <div className="meta">
                  docs:{' '}
                  {application.documents.length > 0
                    ? application.documents
                        .map((doc) => `${doc.kind}:${doc.title} [${doc.validationStatus}]`)
                        .join(' | ')
                    : 'none'}
                </div>
              </li>
            ))}
          </ul>
        </article>
      </div>

      <article>
        <h3>Run Logs &amp; Policy Events ({events.length})</h3>
        <ul className="list">
          {events.map((event) => {
            const reasonCode =
              event.details && typeof event.details.reasonCode === 'string'
                ? event.details.reasonCode
                : null;
            const allowed =
              event.details && typeof event.details.allowed === 'boolean'
                ? event.details.allowed
                : null;
            const filledFields =
              event.details && Array.isArray(event.details.filledFields)
                ? event.details.filledFields
                    .map((entry) => String(entry))
                    .filter((entry, index, all) => entry.length > 0 && all.indexOf(entry) === index)
                : [];
            const questionAnswerCount =
              event.details && typeof event.details.questionAnswerCount === 'number'
                ? event.details.questionAnswerCount
                : null;

            return (
              <li key={event.id}>
                <strong>
                  [{event.stage}] {event.eventType}
                </strong>
                <div className="meta">{toDateString(event.createdAt)}</div>
                <div className="meta">{event.message}</div>
                {reasonCode ? <div className="meta">reason: {reasonCode}</div> : null}
                {allowed !== null ? (
                  <div className="meta">policy allowed: {allowed ? 'yes' : 'no'}</div>
                ) : null}
                {filledFields.length > 0 ? (
                  <div className="meta">filled fields: {filledFields.join(', ')}</div>
                ) : null}
                {questionAnswerCount !== null ? (
                  <div className="meta">questions answered: {questionAnswerCount}</div>
                ) : null}
              </li>
            );
          })}
        </ul>
      </article>
    </section>
  );
}
