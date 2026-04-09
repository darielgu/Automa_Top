import type { ApplyRunConfig, JobContext, Profile } from '../../../shared/types';

export interface PolicyDecision {
  allowed: boolean;
  reasonCode?: string;
  message: string;
}

const DEFAULT_PER_DAY_CAP = 25;

export function evaluatePreApplyPolicy(input: {
  runConfig: ApplyRunConfig;
  job: JobContext;
  profile: Profile;
  submittedToday: number;
  submittedInRun: number;
  perDayCap?: number;
  allowAutonomousSubmissions?: boolean;
  allowAccountCreation?: boolean;
}): PolicyDecision {
  const { runConfig, job, submittedToday, submittedInRun } = input;
  const perDayCap = Math.max(1, input.perDayCap ?? DEFAULT_PER_DAY_CAP);
  const autonomousAllowed = Boolean(input.allowAutonomousSubmissions);

  if (!runConfig.dryRun && runConfig.mode !== 'review' && !autonomousAllowed) {
    return {
      allowed: false,
      reasonCode: 'AUTONOMOUS_SUBMISSION_DISABLED',
      message: 'Settings require review mode unless autonomous submissions are explicitly enabled.'
    };
  }

  if (!runConfig.dryRun && runConfig.mode !== 'review' && !runConfig.confirmNonDryRunSubmission) {
    return {
      allowed: false,
      reasonCode: 'NON_DRY_RUN_CONFIRMATION_REQUIRED',
      message: 'Non-dry-run autonomous submissions require explicit run confirmation.'
    };
  }

  if (submittedInRun >= runConfig.maxApplications) {
    return {
      allowed: false,
      reasonCode: 'PER_RUN_CAP_REACHED',
      message: 'Per-run application cap reached.'
    };
  }

  if (submittedToday >= perDayCap) {
    return {
      allowed: false,
      reasonCode: 'PER_DAY_CAP_REACHED',
      message: `Per-day application cap reached (${perDayCap}).`
    };
  }

  if (
    typeof runConfig.minScore === 'number' &&
    typeof job.score === 'number' &&
    job.score < runConfig.minScore
  ) {
    return {
      allowed: false,
      reasonCode: 'MIN_SCORE_GATE',
      message: `Job score ${job.score.toFixed(1)} is below minScore ${runConfig.minScore.toFixed(1)}.`
    };
  }

  if (/signup|register|create-account/i.test(job.url) && !input.allowAccountCreation) {
    return {
      allowed: false,
      reasonCode: 'ACCOUNT_CREATION_BLOCKED',
      message: 'Policy blocks account creation flows.'
    };
  }

  return {
    allowed: true,
    message: 'Policy checks passed.'
  };
}

export function canUseWorkdayAutoLogin(input: {
  jobUrl: string;
  runConfig: ApplyRunConfig;
  profile: Profile;
}): boolean {
  const host = (() => {
    try {
      return new URL(input.jobUrl).hostname;
    } catch {
      return '';
    }
  })();

  const isWorkday = /(^|\.)myworkdayjobs\.com$/i.test(host);
  const credentialsPresent = Boolean(
    input.profile.workday.email.trim() && input.profile.workday.password.trim()
  );

  return Boolean(
    isWorkday &&
      input.profile.workday.allowAutoLoginWorkday &&
      input.runConfig.useSavedWorkdayCredentials &&
      credentialsPresent
  );
}

export function isSensitiveQuestion(label: string): boolean {
  return /salary|compensation|ssn|social security|bank account|credit card|visa status/i.test(label);
}
