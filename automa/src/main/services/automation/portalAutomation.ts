import type {
  ApplyRunConfig,
  JobContext,
  LinkedInSimulationResult,
  Profile
} from '../../../shared/types';
import { ashbyAdapter } from './adapters/ashbyAdapter';
import { greenhouseAdapter } from './adapters/greenhouseAdapter';
import { leverAdapter } from './adapters/leverAdapter';
import { linkedinAdapter } from './adapters/linkedinAdapter';
import { otherAtsAdapter } from './adapters/otherAtsAdapter';
import { workdayAdapter } from './adapters/workdayAdapter';
import type {
  AnswerPersistenceContext,
  PortalAutomationAdapter,
  ResumeDescriptor,
  WorkdayLoginOptions
} from './adapters/shared/adapterContract';

interface ApplyToPortalJobInput {
  job: JobContext;
  profile: Profile;
  runConfig: ApplyRunConfig;
  resumePath?: string;
  headless?: boolean;
  cdpEndpoint?: string;
  persistence: AnswerPersistenceContext;
  resumeDescriptor?: ResumeDescriptor;
  workdayLogin: WorkdayLoginOptions;
}

const adapterRegistry: Partial<Record<JobContext['platform'], PortalAutomationAdapter>> = {
  linkedin: linkedinAdapter,
  greenhouse: greenhouseAdapter,
  ashby: ashbyAdapter,
  lever: leverAdapter,
  workday: workdayAdapter,
  other: otherAtsAdapter
};

function resolveAdapter(platform: JobContext['platform']): PortalAutomationAdapter {
  return adapterRegistry[platform] ?? otherAtsAdapter;
}

export async function applyToPortalJob(input: ApplyToPortalJobInput): Promise<LinkedInSimulationResult> {
  const adapter = resolveAdapter(input.job.platform);
  return adapter.apply({
    ...input,
    headless: input.headless ?? false
  });
}

export type { AnswerPersistenceContext, ResumeDescriptor, WorkdayLoginOptions };
