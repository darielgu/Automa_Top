import type {
  ApplyRunConfig,
  JobContext,
  LinkedInSimulationResult,
  Profile
} from '../../../../../shared/types';

export interface ResumeDescriptor {
  id: string;
  label: string;
  source?: 'base' | 'tailored';
}

export interface AnswerPersistenceContext {
  runId?: string;
  applicationId?: string;
}

export interface WorkdayLoginOptions {
  allowed: boolean;
  allowCredentialEntry?: boolean;
  allowAccountCreation?: boolean;
  email?: string;
  password?: string;
}

export interface AutomationApplyContext {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
  workdayLogin: WorkdayLoginOptions;
}

export interface PortalAutomationAdapter {
  platform: JobContext['platform'];
  apply: (context: AutomationApplyContext) => Promise<LinkedInSimulationResult>;
}
