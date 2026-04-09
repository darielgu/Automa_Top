import type {
  AddResumeInput,
  AddResumeResult,
  AutomationStatus,
  ApplicationRecord,
  AppSettings,
  BatchLinkedInApplyInput,
  BatchLinkedInApplyResult,
  ClearOperationalDataResult,
  CreateApplicationInput,
  CreateJobInput,
  DataContractValidationResult,
  DiscoverScanInput,
  DiscoverScanResult,
  DiscoverSearchInput,
  DiagnosticsResult,
  GenerateTailoredDocumentInput,
  GenerateTailoredDocumentResult,
  GeneratedDocument,
  InitAutomationSessionInput,
  LinkedInSimulationInput,
  LinkedInSimulationResult,
  JobEvaluationResult,
  JobRecord,
  PipelineAnalyticsSummary,
  PipelineExportResult,
  PipelineImportInput,
  PipelineImportResult,
  PipelineFilters,
  PipelineIntegrityInput,
  PipelineIntegrityResult,
  RecoverableRunRecord,
  ReliabilitySchedulerConfig,
  ReliabilitySchedulerStatus,
  PortalSessionStatus,
  PortalScannerConfig,
  Profile,
  ProfilePatch,
  RunEventRecord,
  ReviewApplicationRecord,
  ApplyReviewDecisionInput,
  ApplyReviewDecisionResult,
  ResumeRecoverableRunInput,
  ResumeRecoverableRunResult
} from './types';

export interface AutomaApi {
  settings: {
    get: () => Promise<AppSettings>;
    update: (partial: Partial<AppSettings>) => Promise<AppSettings>;
  };
  profile: {
    get: () => Promise<Profile>;
    save: (profile: Profile) => Promise<Profile>;
    update: (partial: ProfilePatch) => Promise<Profile>;
    addResume: (input?: AddResumeInput) => Promise<AddResumeResult | null>;
  };
  automation: {
    status: () => Promise<AutomationStatus>;
    initSession: (input?: InitAutomationSessionInput) => Promise<AutomationStatus>;
    getPortalSessions: () => Promise<PortalSessionStatus[]>;
    simulateLinkedIn: (input: LinkedInSimulationInput) => Promise<LinkedInSimulationResult>;
    runLinkedInBatch: (input: BatchLinkedInApplyInput) => Promise<BatchLinkedInApplyResult>;
  };
  llm: {
    ping: () => Promise<{ ok: boolean; provider: string; model: string; hasApiKey: boolean }>;
    evaluateJob: (jobId: string) => Promise<JobEvaluationResult>;
  };
  discover: {
    getPortalConfig: () => Promise<PortalScannerConfig>;
    scanPortals: (input?: DiscoverScanInput) => Promise<DiscoverScanResult>;
    searchJobs: (input?: DiscoverSearchInput) => Promise<JobRecord[]>;
  };
  documents: {
    generateTailored: (input: GenerateTailoredDocumentInput) => Promise<GenerateTailoredDocumentResult>;
    listForJob: (jobId: string) => Promise<GeneratedDocument[]>;
  };
  diagnostics: {
    run: () => Promise<DiagnosticsResult>;
  };
  dataContract: {
    validate: () => Promise<DataContractValidationResult>;
  };
  reliability: {
    status: () => Promise<ReliabilitySchedulerStatus>;
    updateConfig: (partial: Partial<ReliabilitySchedulerConfig>) => Promise<ReliabilitySchedulerStatus>;
    triggerJob: (job: 'diagnostics' | 'integrity' | 'data_contract') => Promise<ReliabilitySchedulerStatus>;
  };
  pipeline: {
    listJobs: (filters?: PipelineFilters) => Promise<JobRecord[]>;
    listApplications: (filters?: PipelineFilters) => Promise<ApplicationRecord[]>;
    getAnalyticsSummary: (input?: {
      filters?: PipelineFilters;
      includeLlmUsage?: boolean;
    }) => Promise<PipelineAnalyticsSummary>;
    runIntegrityJobs: (input?: PipelineIntegrityInput) => Promise<PipelineIntegrityResult>;
    listRunEvents: (input?: {
      runId?: string;
      applicationId?: string;
      limit?: number;
      timeRangeDays?: number | 'all';
    }) => Promise<RunEventRecord[]>;
    listReviewQueue: (limit?: number) => Promise<ReviewApplicationRecord[]>;
    applyReviewDecision: (input: ApplyReviewDecisionInput) => Promise<ApplyReviewDecisionResult>;
    listRecoverableRuns: (limit?: number) => Promise<RecoverableRunRecord[]>;
    resumeRecoverableRun: (input: ResumeRecoverableRunInput) => Promise<ResumeRecoverableRunResult>;
    exportData: () => Promise<PipelineExportResult>;
    importData: (input?: PipelineImportInput) => Promise<PipelineImportResult | null>;
    clearOperationalData: () => Promise<ClearOperationalDataResult>;
    createJob: (input: CreateJobInput) => Promise<JobRecord>;
    createApplication: (input: CreateApplicationInput) => Promise<ApplicationRecord>;
  };
}
