import type {
  ApplyRunConfig,
  AutomationPlatform,
  BatchLinkedInApplyInput,
  BatchLinkedInApplyResult,
  JobContext,
  JobRecord,
  LinkedInSimulationInput,
  LinkedInSimulationResult,
  Profile
} from '../../../shared/types';
import {
  createApplicationForRun,
  createJob,
  createRun,
  finishRun,
  getJobById,
  getLatestGeneratedDocumentForJob,
  getTodaySubmittedCount,
  listJobs,
  transitionRunApplicationState
} from '../pipelineService';
import { getProfile } from '../profileService';
import { canUseWorkdayAutoLogin, evaluatePreApplyPolicy } from '../policy/policyService';
import { logAutomationEvent, logPipelineEvent } from '../observability/observabilityService';
import { applyToPortalJob } from './portalAutomation';
import { getSettings } from '../settingsService';
import { initAutomationSession } from './automationService';

interface SelectedResume {
  id: string;
  label: string;
  storedPath: string;
  source: 'base' | 'tailored';
}

interface ClassifiedError {
  kind: 'retriable' | 'permanent';
  reasonCode: string;
  message: string;
}

const SUPPORTED_PORTALS: AutomationPlatform[] = [
  'linkedin',
  'greenhouse',
  'ashby',
  'lever',
  'workday'
];

function inferPlatformFromUrl(url: string): AutomationPlatform {
  const value = url.toLowerCase();
  if (value.includes('linkedin.com')) return 'linkedin';
  if (value.includes('greenhouse')) return 'greenhouse';
  if (value.includes('ashby')) return 'ashby';
  if (value.includes('lever.co')) return 'lever';
  if (value.includes('myworkdayjobs')) return 'workday';
  return 'other';
}

function companyFromUrl(url: string): string {
  try {
    const host = new URL(url).hostname;
    const candidate = host.split('.').slice(-2, -1)[0] || host.split('.')[0];
    return candidate.charAt(0).toUpperCase() + candidate.slice(1);
  } catch {
    return 'Unknown';
  }
}

async function buildRunConfig(partial?: Partial<ApplyRunConfig>): Promise<ApplyRunConfig> {
  const settings = await getSettings();
  const defaults = settings.applyDefaults;
  return {
    mode: partial?.mode ?? defaults.defaultMode,
    dryRun: partial?.dryRun ?? defaults.defaultDryRun,
    maxApplications: Math.max(1, partial?.maxApplications ?? defaults.defaultMaxApplicationsPerRun),
    useSavedWorkdayCredentials:
      partial?.useSavedWorkdayCredentials ?? defaults.useSavedWorkdayCredentialsByDefault,
    minScore: partial?.minScore ?? defaults.defaultMinScore,
    confirmNonDryRunSubmission: partial?.confirmNonDryRunSubmission ?? false
  };
}

function toJobContext(job: JobRecord): JobContext {
  return {
    id: job.id,
    url: job.url,
    platform: job.platform,
    title: job.title,
    company: job.company,
    location: job.location ?? undefined,
    score: job.score ?? undefined
  };
}

function classifyAutomationError(error: unknown): ClassifiedError {
  const message = error instanceof Error ? error.message : String(error);
  if (
    /timeout|timed out|ECONNRESET|ERR_CONNECTION|ERR_NETWORK|Target closed|disconnected/i.test(
      message
    )
  ) {
    return {
      kind: 'retriable',
      reasonCode: 'AUTOMATION_RETRIABLE',
      message
    };
  }

  return {
    kind: 'permanent',
    reasonCode: 'AUTOMATION_PERMANENT',
    message
  };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function resumeFormatRank(path: string): number {
  const normalized = path.toLowerCase();
  if (normalized.endsWith('.pdf')) return 4;
  if (normalized.endsWith('.docx')) return 3;
  if (normalized.endsWith('.doc')) return 2;
  if (normalized.endsWith('.txt') || normalized.endsWith('.md')) return 1;
  return 0;
}

function selectPreferredBaseResume(profile: Profile): Profile['documents']['baseResumes'][number] | undefined {
  const resumes = profile.documents.baseResumes ?? [];
  if (resumes.length === 0) {
    return undefined;
  }
  return resumes
    .slice()
    .sort((a, b) => {
      const rankDelta = resumeFormatRank(b.storedPath) - resumeFormatRank(a.storedPath);
      if (rankDelta !== 0) {
        return rankDelta;
      }
      return Date.parse(b.uploadedAt) - Date.parse(a.uploadedAt);
    })[0];
}

async function resolveResumeForJob(input: {
  profile: Profile;
  jobId: string;
  documentMode?: 'base' | 'tailored';
}): Promise<{ selectedResume?: SelectedResume; notes: string[] }> {
  const notes: string[] = [];
  const baseResume = selectPreferredBaseResume(input.profile);
  let selectedResume: SelectedResume | undefined = baseResume
    ? {
        id: baseResume.id,
        label: baseResume.label,
        storedPath: baseResume.storedPath,
        source: 'base'
      }
    : undefined;

  if ((input.documentMode ?? 'base') === 'tailored') {
    const latestTailoredResume = await getLatestGeneratedDocumentForJob({
      jobId: input.jobId,
      kind: 'resume'
    });
    if (latestTailoredResume) {
      selectedResume = {
        id: latestTailoredResume.id,
        label: latestTailoredResume.title,
        storedPath: latestTailoredResume.pdfPath,
        source: 'tailored'
      };
      notes.push('Using latest tailored resume PDF for this job.');
    } else {
      notes.push('No tailored resume found for this job; using base resume when available.');
    }
  }

  if (!selectedResume) {
    notes.push('No resume available for upload in this profile.');
  }

  return {
    selectedResume,
    notes
  };
}

function buildSkippedResult(input: {
  job: JobRecord;
  runId: string;
  applicationId: string;
  selectedResume?: SelectedResume;
  reasonCode?: string;
  notes: string[];
}): LinkedInSimulationResult {
  return {
    success: false,
    jobId: input.job.id,
    jobUrl: input.job.url,
    runId: input.runId,
    applicationId: input.applicationId,
    pageTitle: '',
    reachedEasyApply: false,
    reachedReviewStep: false,
    state: 'skipped',
    reasonCode: input.reasonCode,
    resumeUsed: input.selectedResume,
    filledFields: [],
    questionAnswers: [],
    detectedButtons: [],
    notes: input.notes
  };
}

function buildFailedResult(input: {
  job: JobRecord;
  runId: string;
  applicationId: string;
  selectedResume?: SelectedResume;
  reasonCode: string;
  notes: string[];
}): LinkedInSimulationResult {
  return {
    success: false,
    jobId: input.job.id,
    jobUrl: input.job.url,
    runId: input.runId,
    applicationId: input.applicationId,
    pageTitle: '',
    reachedEasyApply: false,
    reachedReviewStep: false,
    state: 'failed',
    reasonCode: input.reasonCode,
    resumeUsed: input.selectedResume,
    filledFields: [],
    questionAnswers: [],
    detectedButtons: [],
    notes: input.notes
  };
}

async function logPortalAutomationResult(input: {
  runId: string;
  applicationId: string;
  job: JobRecord;
  result: LinkedInSimulationResult;
}): Promise<void> {
  const telemetryAnswers = input.result.questionAnswers.map((entry) => ({
    question: entry.question,
    type: entry.type,
    source: entry.source,
    confidence: entry.confidence ?? null,
    action: entry.action ?? null
  }));
  const filledFieldSet = {
    firstName: input.result.filledFields.includes('firstName'),
    lastName: input.result.filledFields.includes('lastName'),
    email: input.result.filledFields.includes('email'),
    phone: input.result.filledFields.includes('phone'),
    location: input.result.filledFields.includes('location'),
    resumeUpload: input.result.filledFields.includes('resumeUpload')
  };

  await logAutomationEvent({
    runId: input.runId,
    applicationId: input.applicationId,
    eventType: 'automation_result',
    message: `Portal automation finished in state ${input.result.state}.`,
    details: {
      platform: input.job.platform,
      jobId: input.job.id,
      jobUrl: input.job.url,
      state: input.result.state,
      reasonCode: input.result.reasonCode ?? null,
      applyCtaType: input.result.applyCtaType ?? null,
      externalCaptureMethod: input.result.externalCaptureMethod ?? null,
      externalApplyUrl: input.result.externalApplyUrl ?? null,
      handoffPlatform: input.result.handoffPlatform ?? null,
      reachedEasyApply: input.result.reachedEasyApply,
      reachedReviewStep: input.result.reachedReviewStep,
      portalStepState: input.result.portalStepState ?? null,
      authStageTransitions: input.result.authStageTransitions ?? [],
      filledFields: input.result.filledFields,
      filledFieldSet,
      questionAnswerCount: input.result.questionAnswers.length,
      questionAnswers: telemetryAnswers,
      detectedButtons: input.result.detectedButtons,
      submitAttempts: input.result.submitAttempts ?? [],
      submissionVerification: input.result.submissionVerification ?? null,
      consentActions: input.result.consentActions ?? [],
      resumeUsed: input.result.resumeUsed
        ? {
            id: input.result.resumeUsed.id,
            label: input.result.resumeUsed.label,
            source: input.result.resumeUsed.source ?? null
          }
        : null,
      notes: input.result.notes
    }
  });
}

async function resolveBatchJobs(
  jobIds: string[] | undefined,
  platforms: AutomationPlatform[] | undefined
): Promise<JobRecord[]> {
  const allowedPlatforms =
    platforms && platforms.length > 0
      ? platforms.filter((platform) => SUPPORTED_PORTALS.includes(platform))
      : SUPPORTED_PORTALS;

  if (jobIds && jobIds.length > 0) {
    const jobs = await Promise.all(jobIds.map((jobId) => getJobById(jobId)));
    return jobs
      .filter((job): job is JobRecord => Boolean(job))
      .filter((job) => allowedPlatforms.includes(job.platform))
      .filter((job, index, all) => all.findIndex((item) => item.id === job.id) === index);
  }

  const jobs = await listJobs({ platform: 'all' });
  return jobs
    .filter((job) => allowedPlatforms.includes(job.platform))
    .slice()
    .sort((a, b) => {
      const scoreDelta = (b.score ?? -1) - (a.score ?? -1);
      if (scoreDelta !== 0) {
        return scoreDelta;
      }
      return Date.parse(b.createdAt) - Date.parse(a.createdAt);
    });
}

async function runPortalJobInRun(input: {
  job: JobRecord;
  runId: string;
  runConfig: ApplyRunConfig;
  profile: Profile;
  documentMode?: 'base' | 'tailored';
  headless?: boolean;
  cdpEndpoint?: string;
  submittedToday: number;
  processedInRun: number;
  retryLimit: number;
}): Promise<LinkedInSimulationResult> {
  const { selectedResume, notes: preflightNotes } = await resolveResumeForJob({
    profile: input.profile,
    jobId: input.job.id,
    documentMode: input.documentMode
  });

  const application = await createApplicationForRun({
    jobId: input.job.id,
    runId: input.runId,
    runConfig: input.runConfig,
    status: 'pending'
  });

  await transitionRunApplicationState({
    runId: input.runId,
    jobId: input.job.id,
    state: 'in_progress'
  });

  const settings = await getSettings();

  if (input.job.platform === 'linkedin') {
    try {
      const sessionStatus = await initAutomationSession({
        headless: input.headless ?? false,
        cdpEndpoint: input.cdpEndpoint,
        autoDetectCdp: true,
        requireCdp: true,
        launchBrowserIfMissing: true,
        launchUrl: 'https://www.linkedin.com/feed/'
      });
      if (sessionStatus.sessionType !== 'cdp') {
        await transitionRunApplicationState({
          runId: input.runId,
          jobId: input.job.id,
          state: 'failed',
          reasonCode: 'LINKEDIN_SESSION_UNAVAILABLE'
        });
        const failed = buildFailedResult({
          job: input.job,
          runId: input.runId,
          applicationId: application.id,
          selectedResume,
          reasonCode: 'LINKEDIN_SESSION_UNAVAILABLE',
          notes: [
            'LinkedIn automation requires a reusable browser session from the user profile, but CDP attach is unavailable.',
            ...preflightNotes
          ]
        });
        await logPortalAutomationResult({
          runId: input.runId,
          applicationId: application.id,
          job: input.job,
          result: failed
        });
        return failed;
      }
    } catch (error) {
      await transitionRunApplicationState({
        runId: input.runId,
        jobId: input.job.id,
        state: 'failed',
        reasonCode: 'LINKEDIN_SESSION_UNAVAILABLE'
      });
      const failed = buildFailedResult({
        job: input.job,
        runId: input.runId,
        applicationId: application.id,
        selectedResume,
        reasonCode: 'LINKEDIN_SESSION_UNAVAILABLE',
        notes: [
          error instanceof Error ? error.message : 'Unable to attach to reusable LinkedIn browser session.',
          ...preflightNotes
        ]
      });
      await logPortalAutomationResult({
        runId: input.runId,
        applicationId: application.id,
        job: input.job,
        result: failed
      });
      return failed;
    }
  }

  const policyDecision = evaluatePreApplyPolicy({
    runConfig: input.runConfig,
    job: toJobContext(input.job),
    profile: input.profile,
    submittedToday: input.submittedToday,
    submittedInRun: input.processedInRun,
    perDayCap: settings.applyDefaults.maxApplicationsPerDay,
    allowAutonomousSubmissions: settings.applyDefaults.allowAutonomousSubmissions,
    allowAccountCreation:
      input.job.platform === 'workday' &&
      input.profile.workday.allowAccountCreationWorkday &&
      input.runConfig.useSavedWorkdayCredentials &&
      input.runConfig.confirmNonDryRunSubmission
  });

  await logPipelineEvent({
    runId: input.runId,
    applicationId: application.id,
    eventType: 'policy_check',
    message: policyDecision.message,
    details: {
      allowed: policyDecision.allowed,
      reasonCode: policyDecision.reasonCode ?? null
    }
  });

  if (!policyDecision.allowed) {
    await transitionRunApplicationState({
      runId: input.runId,
      jobId: input.job.id,
      state: 'skipped',
      reasonCode: policyDecision.reasonCode
    });
    const skipped = buildSkippedResult({
      job: input.job,
      runId: input.runId,
      applicationId: application.id,
      selectedResume,
      reasonCode: policyDecision.reasonCode,
      notes: [policyDecision.message, ...preflightNotes]
    });
    await logPortalAutomationResult({
      runId: input.runId,
      applicationId: application.id,
      job: input.job,
      result: skipped
    });
    return skipped;
  }

  const workdayAutoLoginAllowed = canUseWorkdayAutoLogin({
    jobUrl: input.job.url,
    runConfig: input.runConfig,
    profile: input.profile
  });
  const workdayCredentialEntryAllowed =
    input.job.platform === 'workday' &&
    input.runConfig.useSavedWorkdayCredentials &&
    input.profile.workday.allowAutoLoginWorkday;
  const workdayAccountCreationAllowed =
    input.job.platform === 'workday' &&
    input.runConfig.useSavedWorkdayCredentials &&
    input.profile.workday.allowAccountCreationWorkday;
  const portalRunNotes = [...preflightNotes];
  if (input.job.platform === 'workday' && !workdayCredentialEntryAllowed) {
    portalRunNotes.push('Workday credential entry disabled; waiting for existing/manual session authentication.');
  } else if (input.job.platform === 'workday' && !workdayAutoLoginAllowed) {
    portalRunNotes.push(
      'Workday credential entry enabled, but saved credentials are incomplete; continuing with existing/manual login session context.'
    );
  }

  const maxAttempts = Math.max(1, input.retryLimit);
  let lastError: ClassifiedError | null = null;
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    try {
      let simulation = await applyToPortalJob({
        job: toJobContext(input.job),
        profile: input.profile,
        runConfig: input.runConfig,
        resumePath: selectedResume?.storedPath,
        headless: input.headless ?? false,
        cdpEndpoint: input.cdpEndpoint,
        persistence: {
          runId: input.runId,
          applicationId: application.id
        },
        resumeDescriptor: selectedResume,
        workdayLogin: {
          allowed: workdayAutoLoginAllowed,
          allowCredentialEntry: workdayCredentialEntryAllowed,
          allowAccountCreation: workdayAccountCreationAllowed,
          email: input.profile.workday.email,
          password: input.profile.workday.password
        }
      });

      if (
        input.job.platform === 'linkedin' &&
        simulation.reasonCode === 'LINKEDIN_EXTERNAL_APPLY_CAPTURED' &&
        simulation.externalApplyUrl
      ) {
        const handoffPlatform = inferPlatformFromUrl(simulation.externalApplyUrl);
        if (handoffPlatform !== 'linkedin' && handoffPlatform !== 'other') {
          const handedOff = await applyToPortalJob({
            job: {
              ...toJobContext(input.job),
              url: simulation.externalApplyUrl,
              platform: handoffPlatform,
              title: input.job.title,
              company: input.job.company
            },
            profile: input.profile,
            runConfig: input.runConfig,
            resumePath: selectedResume?.storedPath,
            headless: input.headless ?? false,
            cdpEndpoint: input.cdpEndpoint,
            persistence: {
              runId: input.runId,
              applicationId: application.id
            },
            resumeDescriptor: selectedResume,
            workdayLogin: {
              allowed: workdayAutoLoginAllowed,
              allowCredentialEntry: workdayCredentialEntryAllowed,
              allowAccountCreation: workdayAccountCreationAllowed,
              email: input.profile.workday.email,
              password: input.profile.workday.password
            }
          });
          simulation = {
            ...handedOff,
            jobId: input.job.id,
            jobUrl: input.job.url,
            externalApplyUrl: simulation.externalApplyUrl,
            handoffPlatform,
            notes: [
              ...simulation.notes,
              `LinkedIn external apply handoff routed to ${handoffPlatform}.`,
              ...handedOff.notes
            ]
          };
        } else {
          simulation = {
            ...simulation,
            state: 'skipped',
            reasonCode: 'LINKEDIN_EXTERNAL_APPLY_NOT_CAPTURED',
            notes: [
              ...simulation.notes,
              'LinkedIn external apply URL was captured, but the destination platform is unsupported.'
            ]
          };
        }
      }

      await transitionRunApplicationState({
        runId: input.runId,
        jobId: input.job.id,
        state: simulation.state,
        reasonCode: simulation.reasonCode
      });

      const completed = {
        ...simulation,
        runId: input.runId,
        applicationId: application.id,
        notes: [
          ...simulation.notes,
          ...portalRunNotes,
          policyDecision.message,
          `Run ${input.runId} state persisted as ${simulation.state}.`
        ]
      };
      await logPortalAutomationResult({
        runId: input.runId,
        applicationId: application.id,
        job: input.job,
        result: completed
      });
      return completed;
    } catch (error) {
      lastError = classifyAutomationError(error);
      if (lastError.kind === 'permanent') {
        break;
      }
      if (attempt < maxAttempts) {
        await delay(500 * 2 ** (attempt - 1));
      }
    }
  }

  await transitionRunApplicationState({
    runId: input.runId,
    jobId: input.job.id,
    state: 'failed',
    reasonCode: lastError?.kind === 'retriable' ? 'AUTOMATION_RETRY_EXHAUSTED' : lastError?.reasonCode
  });

  const failed = buildFailedResult({
    job: input.job,
    runId: input.runId,
    applicationId: application.id,
    selectedResume,
    reasonCode: lastError?.kind === 'retriable' ? 'AUTOMATION_RETRY_EXHAUSTED' : lastError?.reasonCode ?? 'AUTOMATION_ERROR',
    notes: [
      lastError?.message ?? 'Automation failed without a specific error message.',
      ...preflightNotes,
      policyDecision.message
    ]
  });
  await logPortalAutomationResult({
    runId: input.runId,
    applicationId: application.id,
    job: input.job,
    result: failed
  });
  return failed;
}

export async function simulateLinkedInEasyApply(
  input: LinkedInSimulationInput
): Promise<LinkedInSimulationResult> {
  const runConfig = await buildRunConfig(input.runConfig);
  if (!input.jobUrl || !/^https?:\/\//i.test(input.jobUrl)) {
    throw new Error('Provide a valid job URL (http/https).');
  }

  const platform = inferPlatformFromUrl(input.jobUrl);
  if (!SUPPORTED_PORTALS.includes(platform)) {
    throw new Error(`Unsupported portal for automation: ${platform}`);
  }

  const initialJob = await createJob({
    url: input.jobUrl,
    title: `${platform} Job (Pending Title)`,
    company: companyFromUrl(input.jobUrl),
    platform,
    location: 'Unknown'
  });

  const profile = await getProfile();
  const run = await createRun(runConfig);
  const submittedToday = await getTodaySubmittedCount();

  const result = await runPortalJobInRun({
    job: initialJob,
    runId: run.id,
    runConfig,
    profile,
    documentMode: input.documentMode,
    headless: input.headless,
    cdpEndpoint: input.cdpEndpoint,
    submittedToday,
    processedInRun: 0,
    retryLimit: 2
  });

  const parsedTitle = result.pageTitle?.trim();
  if (parsedTitle) {
    const [jobTitleCandidate, companyCandidate] = parsedTitle.split('|').map((value) => value.trim());
    await createJob({
      url: input.jobUrl,
      title: jobTitleCandidate || parsedTitle,
      company: companyCandidate || initialJob.company,
      platform,
      location: initialJob.location ?? undefined
    });
  }

  await finishRun(run.id);
  return result;
}

export async function runLinkedInBatchApply(
  input: BatchLinkedInApplyInput
): Promise<BatchLinkedInApplyResult> {
  const runConfig = await buildRunConfig(input.runConfig);
  const selectedJobs = await resolveBatchJobs(input.jobIds, input.platforms);
  if (selectedJobs.length === 0) {
    throw new Error('No supported portal jobs available to run. Add or discover jobs first.');
  }

  const profile = await getProfile();
  const run = await createRun(runConfig);
  const results: LinkedInSimulationResult[] = [];
  const notes: string[] = [];

  let submittedToday = await getTodaySubmittedCount();
  const jobsToProcess = selectedJobs.slice(0, runConfig.maxApplications);
  if (selectedJobs.length > jobsToProcess.length) {
    notes.push(
      `Selected ${selectedJobs.length} jobs; processing first ${jobsToProcess.length} due run cap.`
    );
  }

  const retryLimit = Math.max(1, input.retryLimit ?? 2);
  for (let index = 0; index < jobsToProcess.length; index += 1) {
    const job = jobsToProcess[index];
    const result = await runPortalJobInRun({
      job,
      runId: run.id,
      runConfig,
      profile,
      documentMode: input.documentMode,
      headless: input.headless,
      cdpEndpoint: input.cdpEndpoint,
      submittedToday,
      processedInRun: index,
      retryLimit
    });
    results.push(result);

    if (result.state === 'submitted') {
      submittedToday += 1;
    }
  }

  await finishRun(run.id);

  return {
    runId: run.id,
    mode: runConfig.mode,
    dryRun: runConfig.dryRun,
    totalSelected: selectedJobs.length,
    processed: results.length,
    submitted: results.filter((result) => result.state === 'submitted').length,
    waitingReview: results.filter((result) => result.state === 'waiting_review').length,
    skipped: results.filter((result) => result.state === 'skipped').length,
    failed: results.filter((result) => result.state === 'failed').length,
    results,
    notes
  };
}
