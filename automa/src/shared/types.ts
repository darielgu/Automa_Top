export type AutomationPlatform = 'linkedin' | 'greenhouse' | 'ashby' | 'lever' | 'workday' | 'other';

export type RunApplicationState =
  | 'pending'
  | 'in_progress'
  | 'waiting_review'
  | 'submitted'
  | 'skipped'
  | 'failed';

export type ApplicationStatus = RunApplicationState | 'draft';

export type ApplyMode = 'review' | 'autonomous' | 'batch';

export type FormQuestionType =
  | 'boolean'
  | 'numeric_value'
  | 'numeric_range'
  | 'currency'
  | 'single_select'
  | 'multi_select'
  | 'free_text_short'
  | 'free_text_long';

export type AnswerSource = 'default' | 'cache' | 'rag_llm' | 'fallback' | 'manual_edit';
export type FormAnswerAction = 'filled' | 'skipped' | 'needs_review';

export interface LlmRuntimeTarget {
  provider: string;
  model: string;
  baseUrl?: string;
  apiKeyEnvVar?: string;
  timeoutMs?: number;
}

export interface AppSettings {
  dbPath: string;
  llm: {
    provider: string;
    model: string;
    baseUrl?: string;
    temperature?: number;
    apiKeyEnvVar?: string;
    timeoutMs?: number;
    fallbackChain?: LlmRuntimeTarget[];
  };
  applyDefaults: {
    maxApplicationsPerDay: number;
    defaultMinScore: number;
    defaultMode: ApplyMode;
    defaultDryRun: boolean;
    defaultMaxApplicationsPerRun: number;
    useSavedWorkdayCredentialsByDefault: boolean;
    allowAutonomousSubmissions: boolean;
  };
  qa: {
    confidenceThreshold: number;
    reviewOnLowConfidence: boolean;
    cacheSubstringForOptionFields: boolean;
  };
  analytics: {
    includeLlmUsageSummary: boolean;
  };
  reliability: ReliabilitySchedulerConfig;
  dataContract: {
    expectedVersion: number;
    lastValidatedVersion?: number | null;
    lastValidatedAt?: string | null;
    lastValidationOk?: boolean;
    lastValidationError?: string | null;
  };
  onboarding: {
    firstRunCompleted: boolean;
    acceptedSafetyNotice: boolean;
    lastCompletedAt?: string | null;
  };
  automationSession: {
    autoAttachCdp: boolean;
    defaultCdpEndpoint?: string;
    fallbackToEmbeddedForNonLinkedIn: boolean;
    autoLaunchChromeForCdp: boolean;
    chromeProfileMode: 'managed' | 'system';
    chromeProfileDirectory: string;
    chromeRemoteDebuggingPort: number;
  };
}

export interface ResumeDocument {
  id: string;
  label: string;
  archetype?: string;
  originalPath: string;
  storedPath: string;
  fileName: string;
  extension: string;
  uploadedAt: string;
  extractedTextChars: number;
}

export interface ProfilePersonal {
  fullName: string;
  preferredName?: string;
  namePronunciation?: string;
  email: string;
  phone: string;
  location: string;
  linkedinUrl: string;
  githubUrl: string;
  portfolioUrl?: string;
}

export interface ProfileProfessional {
  currentTitle: string;
  summary: string;
  skills: string[];
  currentCompany?: string;
  languages?: string[];
  graduationYear?: string;
}

export interface ProfileEducationEntry {
  institution: string;
  degree: string;
  year: string;
}

export interface ProfileDemographics {
  gender: string;
  hispanicLatino: string;
  veteranStatus: string;
  disabilityStatus: string;
}

export interface ProfilePreferences {
  targetRoles: string[];
  preferredLocations: string[];
  willingToRelocate: boolean;
  remotePreference: 'remote' | 'hybrid' | 'onsite' | 'any';
  workAuthorization: string;
  workAuthorizationByCountry?: WorkAuthorizationCountryRule[];
}

export interface WorkAuthorizationCountryRule {
  country: string;
  authorized: boolean;
  requiresSponsorship: boolean;
}

export interface WorkdayCredentials {
  allowAutoLoginWorkday: boolean;
  allowAccountCreationWorkday: boolean;
  email: string;
  password: string;
}

export interface ProfileDocuments {
  baseResumes: ResumeDocument[];
  transcriptPath?: string;
}

export interface Profile {
  id: string;
  personal: ProfilePersonal;
  professional: ProfileProfessional;
  education: ProfileEducationEntry[];
  demographics: ProfileDemographics;
  preferences: ProfilePreferences;
  documents: ProfileDocuments;
  workday: WorkdayCredentials;
  createdAt?: string;
  updatedAt?: string;
}

export interface CandidateDossier {
  fullName: string;
  preferredName?: string;
  namePronunciation?: string;
  currentTitle: string;
  currentCompany?: string;
  summary: string;
  skills: string[];
  languages?: string[];
  demographics?: ProfileDemographics;
  targetRoles: string[];
  preferredLocations: string[];
  willingToRelocate: boolean;
  remotePreference: ProfilePreferences['remotePreference'];
  workAuthorization: string;
  workAuthorizationByCountry?: WorkAuthorizationCountryRule[];
  graduationYear?: string;
  yearsExperienceHint: number;
  contact: {
    email: string;
    phone: string;
    location: string;
    linkedinUrl: string;
    githubUrl: string;
    portfolioUrl?: string;
  };
}

export type DeepPartial<T> = {
  [K in keyof T]?: T[K] extends Array<infer U>
    ? U[]
    : T[K] extends object
      ? DeepPartial<T[K]>
      : T[K];
};

export type ProfilePatch = DeepPartial<Profile>;

export interface ProfileResumeSuggestion {
  personal: Partial<ProfilePersonal>;
  professional: Partial<ProfileProfessional>;
  headings: string[];
}

export interface AddResumeInput {
  filePath?: string;
  label?: string;
  archetype?: string;
}

export interface AddResumeResult {
  profile: Profile;
  resume: ResumeDocument;
  suggestions: ProfileResumeSuggestion;
  parser: {
    source: 'pdf' | 'docx' | 'text' | 'fallback';
    extractedChars: number;
  };
}

export interface JobRecord {
  id: string;
  url: string;
  title: string;
  company: string;
  platform: AutomationPlatform;
  location?: string | null;
  score?: number | null;
  scoreReasons?: string[];
  evaluationSummary?: string;
  evaluationBlocks?: EvaluationBlocks;
  evaluationProvider?: string;
  evaluationModel?: string;
  rawJson?: Record<string, unknown> | null;
  createdAt: string;
}

export interface RAGSnippet {
  resumeId: string;
  label: string;
  score: number;
  snippet: string;
}

export interface JobEvaluationResult {
  jobId: string;
  score: number;
  summary: string;
  rationale: string[];
  blocks: EvaluationBlocks;
  provider: string;
  model: string;
  usedFallback: boolean;
  fallbackReason?: string;
  sources: RAGSnippet[];
  evaluatedAt: string;
}

export interface EvaluationBlocks {
  roleSummary: string;
  cvMatchAndGaps: string[];
  levelStrategy: string;
  compensationGeography: string;
  personalizationHooks: string[];
  interviewPrep: string[];
  recommendedAction: 'apply_now' | 'apply_with_tailoring' | 'stretch_apply' | 'skip';
}

export interface FitScoreFactor {
  name: 'skills' | 'experience' | 'location' | 'seniority';
  score: number;
  reason: string;
}

export interface FitScoreResult {
  score: number;
  reasons: string[];
  factors: FitScoreFactor[];
}

export interface RunConfig {
  mode: ApplyMode;
  dryRun?: boolean;
  maxApplications?: number;
  useSavedWorkdayCredentials?: boolean;
  minScore?: number | null;
  confirmNonDryRunSubmission?: boolean;
}

export interface JobContext {
  id: string;
  url: string;
  platform: AutomationPlatform;
  title?: string;
  company?: string;
  location?: string;
  score?: number;
}

export interface ApplyRunConfig {
  mode: ApplyMode;
  dryRun: boolean;
  maxApplications: number;
  useSavedWorkdayCredentials: boolean;
  minScore?: number | null;
  confirmNonDryRunSubmission: boolean;
}

export interface AutomationStatus {
  running: boolean;
  mode: string;
  message: string;
  sessionType: 'embedded' | 'cdp' | 'none';
  sessionSource?: 'embedded' | 'explicit_cdp' | 'auto_cdp';
  cdpEndpoint?: string;
  lastSessionAttachError?: string | null;
  concurrencyCaps: Record<string, number>;
}

export interface InitAutomationSessionInput {
  headless?: boolean;
  cdpEndpoint?: string;
  autoDetectCdp?: boolean;
  requireCdp?: boolean;
  launchBrowserIfMissing?: boolean;
  launchUrl?: string;
}

export interface PortalSessionStatus {
  platform: AutomationPlatform;
  requiresLogin: boolean;
  signedIn: boolean;
  cookieCount: number;
  note: string;
}

export interface LinkedInSimulationInput {
  jobUrl: string;
  runConfig?: Partial<ApplyRunConfig>;
  headless?: boolean;
  cdpEndpoint?: string;
  documentMode?: 'base' | 'tailored';
}

export interface BatchLinkedInApplyInput {
  runConfig?: Partial<ApplyRunConfig>;
  headless?: boolean;
  cdpEndpoint?: string;
  documentMode?: 'base' | 'tailored';
  jobIds?: string[];
  platforms?: AutomationPlatform[];
  retryLimit?: number;
}

export interface LinkedInSimulationResult {
  success: boolean;
  jobId: string;
  jobUrl: string;
  runId?: string;
  applicationId?: string;
  pageTitle: string;
  reachedEasyApply: boolean;
  reachedReviewStep: boolean;
  applyCtaType?: 'easy_apply' | 'onsite_apply' | 'offsite_apply' | 'auth_gated' | 'not_found';
  externalCaptureMethod?: 'attribute' | 'onclick' | 'window_open' | 'popup_url' | 'navigation' | 'none';
  portalStepState?: 'pre_form' | 'form' | 'review' | 'submitted_candidate' | 'blocked';
  externalApplyUrl?: string;
  handoffPlatform?: AutomationPlatform;
  authStageTransitions?: string[];
  state: RunApplicationState;
  reasonCode?: string;
  resumeUsed?: {
    id: string;
    label: string;
    storedPath: string;
    source?: 'base' | 'tailored';
  };
  filledFields: string[];
  questionAnswers: Array<{
    question: string;
    answer: string;
    type: FormQuestionType;
    source: AnswerSource;
    fieldClassifier?: string;
    selectionMethod?: string;
    matchConfidence?: number;
    confidence?: number;
    reason?: string;
    action?: FormAnswerAction;
  }>;
  detectedButtons: string[];
  submitAttempts?: Array<{
    selector: string;
    label: string;
    clicked: boolean;
  }>;
  submissionVerification?: {
    status:
      | 'confirmed_submitted'
      | 'likely_submitted'
      | 'blocked_validation'
      | 'blocked_captcha'
      | 'not_submitted'
      | 'unknown';
    confidence: number;
    finalUrl: string;
    monitorState?: 'submitted' | 'captcha_pending' | 'timeout';
    evidence: string[];
    networkEvents?: Array<{
      method: string;
      status: number;
      url: string;
      isLikelySubmit: boolean;
    }>;
  };
  consentActions?: string[];
  notes: string[];
}

export interface BatchLinkedInApplyResult {
  runId: string;
  mode: ApplyMode;
  dryRun: boolean;
  totalSelected: number;
  processed: number;
  submitted: number;
  waitingReview: number;
  skipped: number;
  failed: number;
  results: LinkedInSimulationResult[];
  notes: string[];
}

export interface PipelineFilters {
  platform?: AutomationPlatform | 'all';
  status?: ApplicationStatus | 'all';
  mode?: ApplyMode | 'all';
  minScore?: number | null;
  maxScore?: number | null;
  timeRangeDays?: number | 'all';
}

export interface CreateJobInput {
  url: string;
  title: string;
  company: string;
  platform: AutomationPlatform;
  location?: string;
  score?: number | null;
  scoreReasons?: string[];
  rawJson?: Record<string, unknown> | null;
}

export interface CreateApplicationInput {
  jobId: string;
  profileId?: string;
  runConfig: RunConfig;
  status?: ApplicationStatus;
  reasonCode?: string;
}

export interface ApplicationRecord {
  id: string;
  jobId: string;
  profileId: string;
  runId?: string | null;
  status: ApplicationStatus;
  mode: ApplyMode;
  reasonCode?: string | null;
  appliedAt?: string | null;
  createdAt: string;
  updatedAt: string;
  job: {
    id: string;
    title: string;
    company: string;
    platform: AutomationPlatform;
    url: string;
    location?: string | null;
    score?: number | null;
    scoreReasons?: string[];
  };
  documents: Array<{
    id: string;
    kind: 'resume' | 'cover_letter';
    title: string;
    templateName: string;
    validationStatus: GeneratedDocument['validationStatus'];
    createdAt: string;
  }>;
}

export interface RunApplicationRecord {
  id: string;
  runId: string;
  jobId: string;
  applicationId?: string | null;
  state: RunApplicationState;
  reasonCode?: string | null;
  startedAt?: string | null;
  finishedAt?: string | null;
  updatedAt: string;
}

export interface FormQuestionInput {
  label: string;
  type: FormQuestionType;
  options?: string[];
  fieldClassifier?: string;
  existingLongAnswers?: string[];
  preferRagLlm?: boolean;
}

export interface FormAnswerResult {
  questionKey: string;
  answer: string;
  source: AnswerSource;
  type: FormQuestionType;
  rawLlmOutput?: string;
  fieldClassifier?: string;
  selectionMethod?: string;
  matchConfidence?: number;
  confidence?: number;
  reason?: string;
  sourceSpans?: string[];
  action?: FormAnswerAction;
}

export interface GeneratedDocument {
  id: string;
  kind: 'resume' | 'cover_letter';
  title: string;
  templateName: string;
  profileId: string;
  jobId?: string | null;
  runId?: string | null;
  applicationId?: string | null;
  baseResumeId?: string | null;
  htmlPath: string;
  pdfPath: string;
  provider?: string | null;
  model?: string | null;
  validationStatus: 'passed' | 'fallback' | 'failed';
  metadata?: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

export interface GenerateTailoredDocumentInput {
  jobId: string;
  kind: 'resume' | 'cover_letter';
  baseResumeId?: string;
  templateName?: string;
}

export interface GenerateTailoredDocumentResult {
  document: GeneratedDocument;
  notes: string[];
}

export interface PortalScannerTarget {
  company: string;
  platform: Exclude<AutomationPlatform, 'other'>;
  portalBaseUrl: string;
  queries: string[];
  locations: string[];
}

export interface PortalScannerConfig {
  version: number;
  targets: PortalScannerTarget[];
}

export interface DiscoverScanInput {
  keywords?: string[];
  location?: string;
  platforms?: AutomationPlatform[];
}

export interface DiscoverSearchInput {
  keyword?: string;
  location?: string;
  platforms?: AutomationPlatform[];
}

export interface DiscoverScanResult {
  scannedTargets: number;
  createdJobs: number;
  jobs: JobRecord[];
}

export interface RunEventRecord {
  id: string;
  runId?: string | null;
  applicationId?: string | null;
  stage: string;
  eventType: string;
  message: string;
  details?: Record<string, unknown> | null;
  createdAt: string;
}

export interface ReviewQuestionAnswer {
  questionId: string;
  answerId: string;
  rawLabel: string;
  normalizedLabel: string;
  fieldType: FormQuestionType;
  answerType: FormQuestionType;
  answerText: string;
  source: AnswerSource;
  fieldClassifier?: string;
  selectionMethod?: string;
  matchConfidence?: number;
  createdAt: string;
}

export interface ReviewApplicationRecord {
  applicationId: string;
  runId?: string | null;
  jobId: string;
  status: ApplicationStatus;
  mode: ApplyMode;
  reasonCode?: string | null;
  createdAt: string;
  job: {
    title: string;
    company: string;
    platform: AutomationPlatform;
    url: string;
  };
  questionAnswers: ReviewQuestionAnswer[];
}

export interface ApplyReviewDecisionInput {
  applicationId: string;
  action: 'submit' | 'skip';
  reasonCode?: string;
  edits?: Array<{
    answerId: string;
    answerText: string;
  }>;
}

export interface ApplyReviewDecisionResult {
  applicationId: string;
  runId?: string | null;
  jobId: string;
  newState: RunApplicationState;
  updatedAnswers: number;
  reasonCode?: string | null;
  message: string;
}

export interface RecoverableRunRecord {
  runId: string;
  mode: ApplyMode | 'unknown';
  status: string;
  startedAt: string;
  openJobs: number;
  pending: number;
  inProgress: number;
  waitingReview: number;
}

export interface ResumeRecoverableRunInput {
  sourceRunId: string;
  headless?: boolean;
  cdpEndpoint?: string;
  documentMode?: 'base' | 'tailored';
  retryLimit?: number;
}

export interface ResumeRecoverableRunResult {
  sourceRunId: string;
  resumedRunId: string;
  selectedJobs: number;
  processed: number;
  submitted: number;
  waitingReview: number;
  skipped: number;
  failed: number;
  notes: string[];
}

export interface PipelineAnalyticsSummary {
  applicationsOverTime: Array<{
    date: string;
    count: number;
  }>;
  applicationsByPlatform: Array<{
    platform: AutomationPlatform;
    count: number;
  }>;
  scoreDistribution: Array<{
    bucket: string;
    count: number;
  }>;
  totals: {
    applications: number;
    submitted: number;
    waitingReview: number;
    skipped: number;
    failed: number;
  };
  llmUsage?: {
    totalCalls: number;
    totalTokens: number;
    byProvider: Array<{
      provider: string;
      calls: number;
      totalTokens: number;
    }>;
  };
}

export interface PipelineExportResult {
  filePath: string;
  exportedAt: string;
  counts: {
    profiles: number;
    stories: number;
    answerCache: number;
    jobs: number;
    applications: number;
    runs: number;
    runApplications: number;
    questions: number;
    answers: number;
    runEvents: number;
    llmUsage: number;
    generatedDocuments: number;
  };
}

export interface PipelineImportInput {
  filePath?: string;
  replaceExisting?: boolean;
}

export interface PipelineImportResult {
  filePath: string;
  importedAt: string;
  mode: 'merge' | 'replace';
  counts: {
    profiles: number;
    stories: number;
    answerCache: number;
    jobs: number;
    applications: number;
    runs: number;
    runApplications: number;
    questions: number;
    answers: number;
    runEvents: number;
    llmUsage: number;
    generatedDocuments: number;
  };
}

export interface ClearOperationalDataResult {
  clearedAnswerCache: number;
  clearedRunEvents: number;
  clearedLlmUsage: number;
}

export interface PipelineIntegrityInput {
  checkLinks?: boolean;
  timeoutMs?: number;
  maxJobsToCheck?: number;
}

export interface PipelineIntegrityResult {
  runAt: string;
  deduplication: {
    duplicateGroupsResolved: number;
    duplicateJobsDeleted: number;
    referencesRewired: number;
  };
  normalization: {
    applicationsNormalized: number;
    runApplicationsNormalized: number;
  };
  linkLiveness: {
    checked: number;
    reachable: number;
    unreachable: number;
    unknown: number;
  };
  notes: string[];
}

export interface DiagnosticCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export interface DiagnosticsResult {
  generatedAt: string;
  ok: boolean;
  checks: DiagnosticCheck[];
}

export interface DataContractValidationResult {
  expectedVersion: number;
  validatedVersion: number;
  ok: boolean;
  checkedAt: string;
  checks: Array<{
    name: string;
    ok: boolean;
    detail: string;
  }>;
}

export interface ReliabilitySchedulerConfig {
  enabled: boolean;
  diagnosticsIntervalMinutes: number;
  integrityIntervalMinutes: number;
  integrityCheckLinks: boolean;
  integrityTimeoutMs: number;
  integrityMaxJobsToCheck: number;
}

export interface ReliabilitySchedulerStatus {
  enabled: boolean;
  runningDiagnostics: boolean;
  runningIntegrity: boolean;
  runningDataContract: boolean;
  diagnosticsRuns: number;
  integrityRuns: number;
  dataContractRuns: number;
  lastDiagnosticsAt?: string;
  lastIntegrityAt?: string;
  lastDataContractAt?: string;
  lastDiagnosticsOk?: boolean;
  lastIntegrityOk?: boolean;
  lastDataContractOk?: boolean;
  lastIntegritySummary?: string;
  lastError?: string;
  nextDiagnosticsAt?: string;
  nextIntegrityAt?: string;
  history: Array<{
    id: string;
    job: 'diagnostics' | 'integrity' | 'data_contract';
    startedAt: string;
    finishedAt: string;
    ok: boolean;
    summary: string;
    error?: string;
  }>;
}
