import { Prisma } from '@prisma/client';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ApplyMode,
  ApplyRunConfig,
  ApplyReviewDecisionInput,
  ApplyReviewDecisionResult,
  AnswerSource,
  ApplicationRecord,
  ApplicationStatus,
  AutomationPlatform,
  ClearOperationalDataResult,
  CreateApplicationInput,
  CreateJobInput,
  EvaluationBlocks,
  FormQuestionType,
  GeneratedDocument,
  JobEvaluationResult,
  JobRecord,
  PipelineAnalyticsSummary,
  PipelineExportResult,
  PipelineFilters,
  PipelineImportInput,
  PipelineImportResult,
  RecoverableRunRecord,
  ResumeRecoverableRunInput,
  ResumeRecoverableRunResult,
  ReviewApplicationRecord,
  RunEventRecord,
  RunApplicationRecord,
  RunApplicationState,
  RunConfig
} from '../../shared/types';
import { prisma } from '../db/client';
import { createDefaultProfile } from './profileService';
import { cacheApprovedAnswersForApplication } from './answers/answerCacheService';

const DEFAULT_PROFILE_ID = 'default-profile';
const EXPORTS_DIR = join(process.cwd(), 'exports');

function toInputJson(
  value?: Record<string, unknown> | null
): Prisma.InputJsonValue | Prisma.NullableJsonNullValueInput {
  if (!value) {
    return Prisma.JsonNull;
  }

  return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
}

function mapJobRecord(job: {
  id: string;
  url: string;
  title: string;
  company: string;
  platform: string;
  location: string | null;
  score: number | null;
  scoreReasons: unknown;
  evaluationJson: unknown;
  evaluationModel: string | null;
  evaluationProv: string | null;
  rawJson: unknown;
  createdAt: Date;
}): JobRecord {
  const scoreReasons = Array.isArray(job.scoreReasons)
    ? job.scoreReasons.map((item) => String(item))
    : undefined;
  const evaluationSummary =
    job.evaluationJson && typeof job.evaluationJson === 'object'
      ? String((job.evaluationJson as Record<string, unknown>).summary ?? '') || undefined
      : undefined;
  const evaluationBlocks =
    job.evaluationJson && typeof job.evaluationJson === 'object'
      ? ((job.evaluationJson as Record<string, unknown>).blocks as EvaluationBlocks | undefined)
      : undefined;

  return {
    id: job.id,
    url: job.url,
    title: job.title,
    company: job.company,
    platform: job.platform as AutomationPlatform,
    location: job.location,
    score: job.score,
    scoreReasons,
    evaluationSummary,
    evaluationBlocks,
    evaluationProvider: job.evaluationProv ?? undefined,
    evaluationModel: job.evaluationModel ?? undefined,
    rawJson: (job.rawJson as Record<string, unknown> | null) ?? null,
    createdAt: job.createdAt.toISOString()
  };
}

function mapScoreReasons(value: unknown): string[] | undefined {
  return Array.isArray(value) ? value.map((item) => String(item)) : undefined;
}

function mapDocumentRef(record: {
  id: string;
  kind: string;
  title: string;
  templateName: string;
  validationStatus: string;
  createdAt: Date;
}): ApplicationRecord['documents'][number] {
  return {
    id: record.id,
    kind: record.kind as GeneratedDocument['kind'],
    title: record.title,
    templateName: record.templateName,
    validationStatus: record.validationStatus as GeneratedDocument['validationStatus'],
    createdAt: record.createdAt.toISOString()
  };
}

function mapApplicationRecord(application: {
  id: string;
  jobId: string;
  profileId: string;
  runId: string | null;
  status: string;
  mode: string;
  reasonCode: string | null;
  appliedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  job: {
    id: string;
    title: string;
    company: string;
    platform: string;
    url: string;
    location: string | null;
    score: number | null;
    scoreReasons: unknown;
    generatedDocuments: Array<{
      id: string;
      kind: string;
      title: string;
      templateName: string;
      validationStatus: string;
      createdAt: Date;
    }>;
  };
  generatedDocuments: Array<{
    id: string;
    kind: string;
    title: string;
    templateName: string;
    validationStatus: string;
    createdAt: Date;
  }>;
}): ApplicationRecord {
  const documentsById = new Map<string, ApplicationRecord['documents'][number]>();
  for (const doc of [...application.generatedDocuments, ...application.job.generatedDocuments]) {
    if (!documentsById.has(doc.id)) {
      documentsById.set(doc.id, mapDocumentRef(doc));
    }
  }

  const documents = [...documentsById.values()]
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt))
    .slice(0, 6);

  return {
    id: application.id,
    jobId: application.jobId,
    profileId: application.profileId,
    runId: application.runId,
    status: application.status as ApplicationStatus,
    mode: application.mode as ApplicationRecord['mode'],
    reasonCode: application.reasonCode,
    appliedAt: application.appliedAt?.toISOString() ?? null,
    createdAt: application.createdAt.toISOString(),
    updatedAt: application.updatedAt.toISOString(),
    job: {
      id: application.job.id,
      title: application.job.title,
      company: application.job.company,
      platform: application.job.platform as AutomationPlatform,
      url: application.job.url,
      location: application.job.location,
      score: application.job.score,
      scoreReasons: mapScoreReasons(application.job.scoreReasons)
    },
    documents
  };
}

function mapRunApplication(record: {
  id: string;
  runId: string;
  jobId: string;
  applicationId: string | null;
  state: string;
  reasonCode: string | null;
  startedAt: Date | null;
  finishedAt: Date | null;
  updatedAt: Date;
}): RunApplicationRecord {
  return {
    id: record.id,
    runId: record.runId,
    jobId: record.jobId,
    applicationId: record.applicationId,
    state: record.state as RunApplicationState,
    reasonCode: record.reasonCode,
    startedAt: record.startedAt?.toISOString() ?? null,
    finishedAt: record.finishedAt?.toISOString() ?? null,
    updatedAt: record.updatedAt.toISOString()
  };
}

function parseAnswerMetadata(raw: string | null): {
  confidence?: number;
  action?: 'filled' | 'skipped' | 'needs_review';
  reason?: string;
  fieldClassifier?: string;
  selectionMethod?: string;
  matchConfidence?: number;
} {
  if (!raw) {
    return {};
  }
  try {
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    return {
      confidence:
        typeof parsed.confidence === 'number' && Number.isFinite(parsed.confidence)
          ? parsed.confidence
          : undefined,
      action:
        parsed.action === 'filled' || parsed.action === 'skipped' || parsed.action === 'needs_review'
          ? parsed.action
          : undefined,
      reason: typeof parsed.reason === 'string' ? parsed.reason : undefined,
      fieldClassifier: typeof parsed.fieldClassifier === 'string' ? parsed.fieldClassifier : undefined,
      selectionMethod: typeof parsed.selectionMethod === 'string' ? parsed.selectionMethod : undefined,
      matchConfidence:
        typeof parsed.matchConfidence === 'number' && Number.isFinite(parsed.matchConfidence)
          ? parsed.matchConfidence
          : undefined
    };
  } catch {
    return {};
  }
}

function mapGeneratedDocument(record: {
  id: string;
  kind: string;
  title: string;
  templateName: string;
  profileId: string;
  jobId: string | null;
  runId: string | null;
  applicationId: string | null;
  baseResumeId: string | null;
  htmlPath: string;
  pdfPath: string;
  provider: string | null;
  model: string | null;
  validationStatus: string;
  metadataJson: unknown;
  createdAt: Date;
  updatedAt: Date;
}): GeneratedDocument {
  return {
    id: record.id,
    kind: record.kind as GeneratedDocument['kind'],
    title: record.title,
    templateName: record.templateName,
    profileId: record.profileId,
    jobId: record.jobId,
    runId: record.runId,
    applicationId: record.applicationId,
    baseResumeId: record.baseResumeId,
    htmlPath: record.htmlPath,
    pdfPath: record.pdfPath,
    provider: record.provider,
    model: record.model,
    validationStatus: record.validationStatus as GeneratedDocument['validationStatus'],
    metadata: (record.metadataJson as Record<string, unknown> | null) ?? null,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString()
  };
}

function mapRunEvent(record: {
  id: string;
  runId: string | null;
  applicationId: string | null;
  stage: string;
  eventType: string;
  message: string;
  detailsJson: unknown;
  createdAt: Date;
}): RunEventRecord {
  return {
    id: record.id,
    runId: record.runId,
    applicationId: record.applicationId,
    stage: record.stage,
    eventType: record.eventType,
    message: record.message,
    details: (record.detailsJson as Record<string, unknown> | null) ?? null,
    createdAt: record.createdAt.toISOString()
  };
}

function buildApplicationWhere(filters: PipelineFilters = {}): Prisma.ApplicationWhereInput {
  const where: Prisma.ApplicationWhereInput = {};
  const jobWhere: Prisma.JobWhereInput = {};

  if (filters.status && filters.status !== 'all') {
    where.status = filters.status;
  }

  if (filters.mode && filters.mode !== 'all') {
    where.mode = filters.mode;
  }

  if (filters.platform && filters.platform !== 'all') {
    jobWhere.platform = filters.platform;
  }

  if (typeof filters.minScore === 'number' || typeof filters.maxScore === 'number') {
    jobWhere.score = {
      gte: typeof filters.minScore === 'number' ? filters.minScore : undefined,
      lte: typeof filters.maxScore === 'number' ? filters.maxScore : undefined
    };
  }

  if (Object.keys(jobWhere).length > 0) {
    where.job = { is: jobWhere };
  }

  if (
    typeof filters.timeRangeDays === 'number' &&
    Number.isFinite(filters.timeRangeDays) &&
    filters.timeRangeDays > 0
  ) {
    const since = new Date(Date.now() - filters.timeRangeDays * 24 * 60 * 60 * 1000);
    where.OR = [{ createdAt: { gte: since } }, { appliedAt: { gte: since } }];
  }

  return where;
}

async function ensureProfile(profileId: string): Promise<void> {
  const existing = await prisma.profile.findUnique({ where: { id: profileId } });
  if (existing) {
    return;
  }

  await prisma.profile.create({
    data: {
      id: profileId,
      profileJson: JSON.parse(
        JSON.stringify(createDefaultProfile(profileId))
      ) as Prisma.InputJsonValue
    }
  });
}

export async function listJobs(filters: PipelineFilters = {}): Promise<JobRecord[]> {
  const where: Prisma.JobWhereInput = {};
  if (filters.platform && filters.platform !== 'all') {
    where.platform = filters.platform;
  }
  if (typeof filters.minScore === 'number' || typeof filters.maxScore === 'number') {
    where.score = {
      gte: typeof filters.minScore === 'number' ? filters.minScore : undefined,
      lte: typeof filters.maxScore === 'number' ? filters.maxScore : undefined
    };
  }
  if (
    typeof filters.timeRangeDays === 'number' &&
    Number.isFinite(filters.timeRangeDays) &&
    filters.timeRangeDays > 0
  ) {
    where.createdAt = {
      gte: new Date(Date.now() - filters.timeRangeDays * 24 * 60 * 60 * 1000)
    };
  }

  const jobs = await prisma.job.findMany({
    where,
    orderBy: {
      createdAt: 'desc'
    }
  });

  return jobs.map(mapJobRecord);
}

export async function listApplications(filters: PipelineFilters = {}): Promise<ApplicationRecord[]> {
  const applications = await prisma.application.findMany({
    where: buildApplicationWhere(filters),
    include: {
      generatedDocuments: {
        orderBy: {
          createdAt: 'desc'
        },
        take: 4
      },
      job: {
        include: {
          generatedDocuments: {
            orderBy: {
              createdAt: 'desc'
            },
            take: 4
          }
        }
      }
    },
    orderBy: {
      createdAt: 'desc'
    }
  });

  return applications.map(mapApplicationRecord);
}

function toDayKey(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function toPlatform(value: string): AutomationPlatform {
  if (
    value === 'linkedin' ||
    value === 'greenhouse' ||
    value === 'ashby' ||
    value === 'lever' ||
    value === 'workday' ||
    value === 'other'
  ) {
    return value;
  }
  return 'other';
}

function toApplyMode(value: string | null | undefined): ApplyMode | 'unknown' {
  if (value === 'review' || value === 'autonomous' || value === 'batch') {
    return value;
  }
  return 'unknown';
}

function toQuestionType(value: string): FormQuestionType {
  if (
    value === 'boolean' ||
    value === 'numeric_value' ||
    value === 'numeric_range' ||
    value === 'currency' ||
    value === 'single_select' ||
    value === 'multi_select' ||
    value === 'free_text_short' ||
    value === 'free_text_long'
  ) {
    return value;
  }
  return 'free_text_short';
}

function parseRunConfig(value: unknown): Partial<ApplyRunConfig> {
  if (!value || typeof value !== 'object') {
    return {};
  }
  const config = value as Record<string, unknown>;
  return {
    mode: toApplyMode(typeof config.mode === 'string' ? config.mode : null) === 'unknown'
      ? undefined
      : (config.mode as ApplyMode),
    dryRun: typeof config.dryRun === 'boolean' ? config.dryRun : undefined,
    maxApplications: typeof config.maxApplications === 'number' ? config.maxApplications : undefined,
    minScore:
      typeof config.minScore === 'number'
        ? config.minScore
        : config.minScore === null
          ? null
          : undefined,
    useSavedWorkdayCredentials:
      typeof config.useSavedWorkdayCredentials === 'boolean'
        ? config.useSavedWorkdayCredentials
        : undefined,
    confirmNonDryRunSubmission:
      typeof config.confirmNonDryRunSubmission === 'boolean'
        ? config.confirmNonDryRunSubmission
        : undefined
  };
}

export async function getAnalyticsSummary(input?: {
  filters?: PipelineFilters;
  includeLlmUsage?: boolean;
}): Promise<PipelineAnalyticsSummary> {
  const filters = input?.filters ?? {};
  const includeLlmUsage = Boolean(input?.includeLlmUsage);
  const where = buildApplicationWhere(filters);
  const applications = await prisma.application.findMany({
    where,
    include: {
      job: true
    },
    orderBy: {
      createdAt: 'asc'
    }
  });

  const totals = {
    applications: applications.length,
    submitted: applications.filter((app) => app.status === 'submitted').length,
    waitingReview: applications.filter((app) => app.status === 'waiting_review').length,
    skipped: applications.filter((app) => app.status === 'skipped').length,
    failed: applications.filter((app) => app.status === 'failed').length
  };

  const daysWindow =
    typeof filters.timeRangeDays === 'number' && filters.timeRangeDays > 0
      ? Math.round(filters.timeRangeDays)
      : 14;
  const startDay = new Date();
  startDay.setHours(0, 0, 0, 0);
  startDay.setDate(startDay.getDate() - Math.max(0, daysWindow - 1));

  const byDay = new Map<string, number>();
  for (const app of applications) {
    const timestamp = app.appliedAt ?? app.createdAt;
    if (timestamp < startDay) {
      continue;
    }
    const key = toDayKey(timestamp);
    byDay.set(key, (byDay.get(key) ?? 0) + 1);
  }

  const applicationsOverTime: PipelineAnalyticsSummary['applicationsOverTime'] = [];
  for (let offset = 0; offset < daysWindow; offset += 1) {
    const day = new Date(startDay);
    day.setDate(startDay.getDate() + offset);
    const key = toDayKey(day);
    applicationsOverTime.push({
      date: key,
      count: byDay.get(key) ?? 0
    });
  }

  const platformMap = new Map<AutomationPlatform, number>();
  for (const app of applications) {
    const platform = toPlatform(app.job.platform);
    platformMap.set(platform, (platformMap.get(platform) ?? 0) + 1);
  }
  const applicationsByPlatform = [...platformMap.entries()]
    .map(([platform, count]) => ({ platform, count }))
    .sort((a, b) => b.count - a.count);

  const scoreBuckets: PipelineAnalyticsSummary['scoreDistribution'] = [
    { bucket: '0-2', count: 0 },
    { bucket: '2-4', count: 0 },
    { bucket: '4-6', count: 0 },
    { bucket: '6-8', count: 0 },
    { bucket: '8-10', count: 0 }
  ];
  for (const app of applications) {
    if (app.status !== 'submitted' || typeof app.job.score !== 'number') {
      continue;
    }
    const score = Math.max(0, Math.min(10, app.job.score));
    const index = score >= 8 ? 4 : score >= 6 ? 3 : score >= 4 ? 2 : score >= 2 ? 1 : 0;
    scoreBuckets[index].count += 1;
  }

  let llmUsage: PipelineAnalyticsSummary['llmUsage'];
  if (includeLlmUsage) {
    const llmWhere: Prisma.LlmUsageWhereInput = {};
    if (
      typeof filters.timeRangeDays === 'number' &&
      Number.isFinite(filters.timeRangeDays) &&
      filters.timeRangeDays > 0
    ) {
      llmWhere.createdAt = {
        gte: new Date(Date.now() - filters.timeRangeDays * 24 * 60 * 60 * 1000)
      };
    }
    const usage = await prisma.llmUsage.findMany({
      where: llmWhere
    });
    const providerMap = new Map<string, { calls: number; totalTokens: number }>();
    let totalTokens = 0;
    for (const item of usage) {
      const tokens = item.totalTokens ?? 0;
      totalTokens += tokens;
      const current = providerMap.get(item.provider) ?? { calls: 0, totalTokens: 0 };
      current.calls += 1;
      current.totalTokens += tokens;
      providerMap.set(item.provider, current);
    }

    llmUsage = {
      totalCalls: usage.length,
      totalTokens,
      byProvider: [...providerMap.entries()]
        .map(([provider, value]) => ({
          provider,
          calls: value.calls,
          totalTokens: value.totalTokens
        }))
        .sort((a, b) => b.calls - a.calls)
    };
  }

  return {
    applicationsOverTime,
    applicationsByPlatform,
    scoreDistribution: scoreBuckets,
    totals,
    llmUsage
  };
}

export async function createRun(runConfig: RunConfig): Promise<{ id: string }> {
  const run = await prisma.run.create({
    data: {
      mode: runConfig.mode,
      status: 'pending',
      configJson: JSON.parse(JSON.stringify(runConfig)) as Prisma.InputJsonValue,
      statsJson: Prisma.JsonNull
    },
    select: {
      id: true
    }
  });

  return run;
}

export async function finishRun(runId: string): Promise<void> {
  await prisma.run.update({
    where: { id: runId },
    data: {
      status: 'finished',
      finishedAt: new Date()
    }
  });
}

export async function createJob(input: CreateJobInput): Promise<JobRecord> {
  const record = await prisma.job.upsert({
    where: {
      url: input.url
    },
    update: {
      title: input.title,
      company: input.company,
      platform: input.platform,
      location: input.location ?? null,
      score: input.score ?? null,
      scoreReasons: input.scoreReasons
        ? (JSON.parse(JSON.stringify(input.scoreReasons)) as Prisma.InputJsonValue)
        : undefined,
      rawJson: toInputJson(input.rawJson)
    },
    create: {
      url: input.url,
      title: input.title,
      company: input.company,
      platform: input.platform,
      location: input.location ?? null,
      score: input.score ?? null,
      scoreReasons: input.scoreReasons
        ? (JSON.parse(JSON.stringify(input.scoreReasons)) as Prisma.InputJsonValue)
        : Prisma.JsonNull,
      rawJson: toInputJson(input.rawJson)
    }
  });

  return mapJobRecord(record);
}

export async function createApplication(input: CreateApplicationInput): Promise<ApplicationRecord> {
  const run = await createRun(input.runConfig);
  return createApplicationForRun({
    ...input,
    runId: run.id
  });
}

export async function createApplicationForRun(input: {
  jobId: string;
  profileId?: string;
  runId: string;
  runConfig: RunConfig;
  status?: ApplicationStatus;
  reasonCode?: string;
}): Promise<ApplicationRecord> {
  const job = await prisma.job.findUnique({
    where: { id: input.jobId }
  });

  if (!job) {
    throw new Error(`Job ${input.jobId} does not exist.`);
  }

  const profileId = input.profileId ?? DEFAULT_PROFILE_ID;
  await ensureProfile(profileId);

  const application = await prisma.application.create({
    data: {
      jobId: input.jobId,
      profileId,
      runId: input.runId,
      status: input.status ?? 'pending',
      mode: input.runConfig.mode,
      reasonCode: input.reasonCode ?? null,
      appliedAt: null
    },
    include: {
      generatedDocuments: {
        orderBy: {
          createdAt: 'desc'
        },
        take: 4
      },
      job: {
        include: {
          generatedDocuments: {
            orderBy: {
              createdAt: 'desc'
            },
            take: 4
          }
        }
      }
    }
  });

  await prisma.runApplication.upsert({
    where: {
      runId_jobId: {
        runId: input.runId,
        jobId: input.jobId
      }
    },
    update: {
      applicationId: application.id,
      state: 'pending',
      reasonCode: null,
      startedAt: null,
      finishedAt: null
    },
    create: {
      runId: input.runId,
      jobId: input.jobId,
      applicationId: application.id,
      state: 'pending'
    }
  });

  return mapApplicationRecord(application);
}

export async function transitionRunApplicationState(input: {
  runId: string;
  jobId: string;
  state: RunApplicationState;
  reasonCode?: string;
}): Promise<RunApplicationRecord> {
  const now = new Date();
  const updated = await prisma.runApplication.upsert({
    where: {
      runId_jobId: {
        runId: input.runId,
        jobId: input.jobId
      }
    },
    update: {
      state: input.state,
      reasonCode: input.reasonCode ?? null,
      startedAt: input.state === 'in_progress' ? now : undefined,
      finishedAt: ['submitted', 'skipped', 'failed'].includes(input.state) ? now : null
    },
    create: {
      runId: input.runId,
      jobId: input.jobId,
      state: input.state,
      reasonCode: input.reasonCode ?? null,
      startedAt: input.state === 'in_progress' ? now : null,
      finishedAt: ['submitted', 'skipped', 'failed'].includes(input.state) ? now : null
    }
  });

  const app = await prisma.application.findFirst({
    where: {
      runId: input.runId,
      jobId: input.jobId
    }
  });

  if (app) {
    await prisma.application.update({
      where: { id: app.id },
      data: {
        status: input.state,
        reasonCode: input.reasonCode ?? null,
        appliedAt: input.state === 'submitted' ? now : app.appliedAt
      }
    });
    if (input.state === 'submitted') {
      await cacheApprovedAnswersForApplication(app.id);
    }
  }

  return mapRunApplication(updated);
}

export async function listRunApplications(runId: string): Promise<RunApplicationRecord[]> {
  const records = await prisma.runApplication.findMany({
    where: { runId },
    orderBy: {
      updatedAt: 'desc'
    }
  });

  return records.map(mapRunApplication);
}

export async function listRunEvents(input?: {
  runId?: string;
  applicationId?: string;
  limit?: number;
  timeRangeDays?: number | 'all';
}): Promise<RunEventRecord[]> {
  const where: Prisma.RunEventWhereInput = {};
  if (input?.runId) {
    where.runId = input.runId;
  }
  if (input?.applicationId) {
    where.applicationId = input.applicationId;
  }
  if (
    typeof input?.timeRangeDays === 'number' &&
    Number.isFinite(input.timeRangeDays) &&
    input.timeRangeDays > 0
  ) {
    where.createdAt = {
      gte: new Date(Date.now() - input.timeRangeDays * 24 * 60 * 60 * 1000)
    };
  }

  const records = await prisma.runEvent.findMany({
    where,
    orderBy: {
      createdAt: 'desc'
    },
    take: Math.min(500, Math.max(1, input?.limit ?? 120))
  });

  return records.map(mapRunEvent);
}

export async function listReviewQueue(limit = 40): Promise<ReviewApplicationRecord[]> {
  const applications = await prisma.application.findMany({
    where: {
      status: 'waiting_review'
    },
    include: {
      job: {
        select: {
          title: true,
          company: true,
          platform: true,
          url: true
        }
      },
      questions: {
        orderBy: {
          createdAt: 'asc'
        },
        include: {
          answers: {
            orderBy: {
              createdAt: 'desc'
            },
            take: 1
          }
        }
      }
    },
    orderBy: {
      createdAt: 'desc'
    },
    take: Math.min(200, Math.max(1, limit))
  });

  return applications.map((application) => ({
    applicationId: application.id,
    runId: application.runId,
    jobId: application.jobId,
    status: application.status as ApplicationStatus,
    mode: toApplyMode(application.mode) === 'unknown' ? 'review' : (application.mode as ApplyMode),
    reasonCode: application.reasonCode,
    createdAt: application.createdAt.toISOString(),
    job: {
      title: application.job.title,
      company: application.job.company,
      platform: toPlatform(application.job.platform),
      url: application.job.url
    },
    questionAnswers: application.questions.flatMap((question) => {
        const answer = question.answers[0];
        if (!answer) {
          return [];
        }
        const metadata = parseAnswerMetadata(answer.rawLlmOutput);
        return [{
          questionId: question.id,
          answerId: answer.id,
          rawLabel: question.rawLabel,
          normalizedLabel: question.normalizedLabel,
          fieldType: toQuestionType(question.fieldType),
          answerType: toQuestionType(answer.answerType),
          answerText: answer.answerText,
          source: answer.source as AnswerSource,
          fieldClassifier: metadata.fieldClassifier,
          selectionMethod: metadata.selectionMethod,
          matchConfidence: metadata.matchConfidence,
          createdAt: answer.createdAt.toISOString()
        }];
      })
  }));
}

export async function applyReviewDecision(
  input: ApplyReviewDecisionInput
): Promise<ApplyReviewDecisionResult> {
  const application = await prisma.application.findUnique({
    where: {
      id: input.applicationId
    }
  });

  if (!application) {
    throw new Error(`Application ${input.applicationId} does not exist.`);
  }

  if (!['waiting_review', 'in_progress', 'pending'].includes(application.status)) {
    throw new Error(`Application ${input.applicationId} is not in a reviewable state.`);
  }

  const now = new Date();
  const newState: RunApplicationState = input.action === 'submit' ? 'submitted' : 'skipped';
  const edits = (input.edits ?? []).filter((edit) => typeof edit.answerText === 'string');
  let updatedAnswers = 0;

  await prisma.$transaction(async (tx) => {
    for (const edit of edits) {
      const existing = await tx.answer.findFirst({
        where: {
          id: edit.answerId,
          applicationId: application.id
        }
      });
      if (!existing) {
        continue;
      }

      await tx.answer.update({
        where: {
          id: existing.id
        },
        data: {
          answerText: edit.answerText.trim(),
          source: 'manual_edit'
        }
      });
      updatedAnswers += 1;
    }

    await tx.application.update({
      where: {
        id: application.id
      },
      data: {
        status: newState,
        reasonCode: input.reasonCode ?? null,
        appliedAt: newState === 'submitted' ? now : application.appliedAt
      }
    });

    if (application.runId) {
      await tx.runApplication.updateMany({
        where: {
          runId: application.runId,
          jobId: application.jobId
        },
        data: {
          state: newState,
          reasonCode: input.reasonCode ?? null,
          finishedAt: now
        }
      });
    }

    await tx.runEvent.create({
      data: {
        runId: application.runId,
        applicationId: application.id,
        stage: 'pipeline',
        eventType: 'review_decision',
        message:
          input.action === 'submit'
            ? 'Application marked submitted from review queue.'
            : 'Application skipped from review queue.',
        detailsJson: JSON.parse(
          JSON.stringify({
            action: input.action,
            reasonCode: input.reasonCode ?? null,
            updatedAnswers
          })
        ) as Prisma.InputJsonValue
      }
    });
  });

  if (newState === 'submitted') {
    await cacheApprovedAnswersForApplication(application.id);
  }

  return {
    applicationId: application.id,
    runId: application.runId,
    jobId: application.jobId,
    newState,
    updatedAnswers,
    reasonCode: input.reasonCode ?? null,
    message:
      input.action === 'submit'
        ? 'Review decision saved: submitted.'
        : 'Review decision saved: skipped.'
  };
}

export async function listRecoverableRuns(limit = 30): Promise<RecoverableRunRecord[]> {
  const runs = await prisma.run.findMany({
    where: {
      OR: [
        {
          status: {
            not: 'finished'
          }
        },
        {
          runApplications: {
            some: {
              state: {
                in: ['pending', 'in_progress', 'waiting_review']
              }
            }
          }
        }
      ]
    },
    include: {
      runApplications: {
        select: {
          state: true
        }
      }
    },
    orderBy: {
      startedAt: 'desc'
    },
    take: Math.min(100, Math.max(1, limit))
  });

  return runs
    .map((run) => {
      const pending = run.runApplications.filter((item) => item.state === 'pending').length;
      const inProgress = run.runApplications.filter((item) => item.state === 'in_progress').length;
      const waitingReview = run.runApplications.filter((item) => item.state === 'waiting_review').length;
      const openJobs = pending + inProgress + waitingReview;
      return {
        runId: run.id,
        mode: toApplyMode(run.mode),
        status: run.status,
        startedAt: run.startedAt.toISOString(),
        openJobs,
        pending,
        inProgress,
        waitingReview
      };
    })
    .filter((run) => run.openJobs > 0 || run.status !== 'finished');
}

export async function resumeRecoverableRun(
  input: ResumeRecoverableRunInput
): Promise<ResumeRecoverableRunResult> {
  const sourceRun = await prisma.run.findUnique({
    where: {
      id: input.sourceRunId
    },
    include: {
      runApplications: true
    }
  });

  if (!sourceRun) {
    throw new Error(`Run ${input.sourceRunId} does not exist.`);
  }

  const resumable = sourceRun.runApplications.filter(
    (record) => record.state === 'pending' || record.state === 'in_progress'
  );
  const waitingReview = sourceRun.runApplications.filter(
    (record) => record.state === 'waiting_review'
  ).length;

  if (resumable.length === 0) {
    return {
      sourceRunId: sourceRun.id,
      resumedRunId: sourceRun.id,
      selectedJobs: 0,
      processed: 0,
      submitted: 0,
      waitingReview,
      skipped: 0,
      failed: 0,
      notes: ['No interrupted jobs were found for this run.']
    };
  }

  const config = parseRunConfig(sourceRun.configJson);
  const sourceMode = toApplyMode(sourceRun.mode);
  const mode: ApplyMode = config.mode ?? (sourceMode === 'unknown' ? 'batch' : sourceMode);
  const runConfig: Partial<ApplyRunConfig> = {
    mode,
    dryRun: config.dryRun ?? true,
    maxApplications: resumable.length,
    minScore: config.minScore ?? null,
    useSavedWorkdayCredentials: config.useSavedWorkdayCredentials ?? false,
    confirmNonDryRunSubmission: config.confirmNonDryRunSubmission ?? false
  };

  const { runLinkedInBatchApply } = await import('./automation/autoApplyService');
  const resumed = await runLinkedInBatchApply({
    jobIds: resumable.map((record) => record.jobId),
    headless: input.headless,
    cdpEndpoint: input.cdpEndpoint,
    documentMode: input.documentMode,
    retryLimit: input.retryLimit,
    runConfig
  });

  const now = new Date();
  await prisma.$transaction([
    prisma.runApplication.updateMany({
      where: {
        runId: sourceRun.id,
        state: {
          in: ['pending', 'in_progress']
        }
      },
      data: {
        state: 'skipped',
        reasonCode: 'RESUMED_IN_NEW_RUN',
        finishedAt: now
      }
    }),
    prisma.application.updateMany({
      where: {
        runId: sourceRun.id,
        status: {
          in: ['pending', 'in_progress']
        }
      },
      data: {
        status: 'skipped',
        reasonCode: 'RESUMED_IN_NEW_RUN'
      }
    }),
    prisma.run.update({
      where: {
        id: sourceRun.id
      },
      data: {
        status: 'interrupted_recovered',
        finishedAt: sourceRun.finishedAt ?? now
      }
    }),
    prisma.runEvent.create({
      data: {
        runId: sourceRun.id,
        stage: 'pipeline',
        eventType: 'run_resumed',
        message: `Run resumed into ${resumed.runId}.`,
        detailsJson: JSON.parse(
          JSON.stringify({
            sourceRunId: sourceRun.id,
            resumedRunId: resumed.runId,
            resumedJobs: resumable.length,
            waitingReview
          })
        ) as Prisma.InputJsonValue
      }
    })
  ]);

  return {
    sourceRunId: sourceRun.id,
    resumedRunId: resumed.runId,
    selectedJobs: resumable.length,
    processed: resumed.processed,
    submitted: resumed.submitted,
    waitingReview: resumed.waitingReview,
    skipped: resumed.skipped,
    failed: resumed.failed,
    notes: [
      ...resumed.notes,
      `Resumed ${resumable.length} interrupted jobs from source run ${sourceRun.id}.`,
      waitingReview > 0
        ? `${waitingReview} job(s) from source run are still waiting review.`
        : 'No source-run jobs remain in waiting review.'
    ]
  };
}

export async function logQuestionAnswer(input: {
  applicationId: string;
  runId?: string;
  jobId?: string;
  rawLabel: string;
  normalizedLabel: string;
  fieldType: FormQuestionType;
  options?: string[];
  answerText: string;
  source: AnswerSource;
  rawLlmOutput?: string;
  confidence?: number;
  action?: 'filled' | 'skipped' | 'needs_review';
  reason?: string;
  fieldClassifier?: string;
  selectionMethod?: string;
  matchConfidence?: number;
}): Promise<void> {
  const question = await prisma.question.create({
    data: {
      applicationId: input.applicationId,
      runId: input.runId ?? null,
      jobId: input.jobId ?? null,
      rawLabel: input.rawLabel,
      normalizedLabel: input.normalizedLabel,
      fieldType: input.fieldType,
      optionsJson: input.options?.length
        ? (JSON.parse(JSON.stringify(input.options)) as Prisma.InputJsonValue)
        : Prisma.JsonNull
    }
  });

  const numericValue = input.fieldType === 'numeric_value' || input.fieldType === 'currency'
    ? Number.parseFloat(input.answerText.replace(/[^\d.-]/g, ''))
    : Number.NaN;

  await prisma.answer.create({
    data: {
      questionId: question.id,
      applicationId: input.applicationId,
      answerType: input.fieldType,
      source: input.source,
      answerText: input.answerText,
      numericValue: Number.isFinite(numericValue) ? numericValue : null,
      currencyCode: input.fieldType === 'currency' ? 'USD' : null,
      selectedOptionsJson:
        input.fieldType === 'multi_select'
          ? (JSON.parse(JSON.stringify(input.answerText.split(',').map((item) => item.trim()).filter(Boolean))) as Prisma.InputJsonValue)
          : Prisma.JsonNull,
      rawLlmOutput:
        input.rawLlmOutput ||
        input.reason ||
        typeof input.confidence === 'number' ||
        input.action ||
        input.fieldClassifier ||
        input.selectionMethod ||
        typeof input.matchConfidence === 'number'
          ? JSON.stringify({
              raw: input.rawLlmOutput ?? null,
              confidence: typeof input.confidence === 'number' ? input.confidence : null,
              action: input.action ?? null,
              reason: input.reason ?? null,
              fieldClassifier: input.fieldClassifier ?? null,
              selectionMethod: input.selectionMethod ?? null,
              matchConfidence: typeof input.matchConfidence === 'number' ? input.matchConfidence : null
            })
          : null
    }
  });
}

export async function recordRunEvent(input: {
  runId?: string;
  applicationId?: string;
  stage: string;
  eventType: string;
  message: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await prisma.runEvent.create({
    data: {
      runId: input.runId ?? null,
      applicationId: input.applicationId ?? null,
      stage: input.stage,
      eventType: input.eventType,
      message: input.message,
      detailsJson: input.details
        ? (JSON.parse(JSON.stringify(input.details)) as Prisma.InputJsonValue)
        : Prisma.JsonNull
    }
  });
}

export async function recordLlmUsage(input: {
  runId?: string;
  applicationId?: string;
  operation: string;
  provider: string;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}): Promise<void> {
  await prisma.llmUsage.create({
    data: {
      runId: input.runId ?? null,
      applicationId: input.applicationId ?? null,
      operation: input.operation,
      provider: input.provider,
      model: input.model,
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      totalTokens: input.totalTokens ?? null
    }
  });
}

export async function getTodaySubmittedCount(): Promise<number> {
  const start = new Date();
  start.setHours(0, 0, 0, 0);
  const end = new Date();
  end.setHours(23, 59, 59, 999);

  return prisma.application.count({
    where: {
      status: 'submitted',
      appliedAt: {
        gte: start,
        lte: end
      }
    }
  });
}

export async function getJobById(jobId: string): Promise<JobRecord | null> {
  const job = await prisma.job.findUnique({
    where: { id: jobId }
  });
  if (!job) {
    return null;
  }
  return mapJobRecord(job);
}

export async function saveJobEvaluation(
  jobId: string,
  evaluation: JobEvaluationResult
): Promise<JobRecord> {
  const existing = await prisma.job.findUnique({
    where: { id: jobId }
  });

  if (!existing) {
    throw new Error(`Job ${jobId} does not exist.`);
  }

  const existingRaw =
    existing.rawJson && typeof existing.rawJson === 'object'
      ? (existing.rawJson as Record<string, unknown>)
      : {};

  const updated = await prisma.job.update({
    where: { id: jobId },
    data: {
      score: evaluation.score,
      scoreReasons: JSON.parse(JSON.stringify(evaluation.rationale)) as Prisma.InputJsonValue,
      evaluationJson: JSON.parse(JSON.stringify(evaluation)) as Prisma.InputJsonValue,
      evaluationAt: new Date(evaluation.evaluatedAt),
      evaluationModel: evaluation.model,
      evaluationProv: evaluation.provider,
      rawJson: JSON.parse(
        JSON.stringify({
          ...existingRaw,
          evaluation
        })
      ) as Prisma.InputJsonValue
    }
  });

  return mapJobRecord(updated);
}

export async function saveGeneratedDocument(input: {
  kind: GeneratedDocument['kind'];
  title: string;
  templateName: string;
  profileId: string;
  jobId?: string;
  runId?: string;
  applicationId?: string;
  baseResumeId?: string;
  htmlPath: string;
  pdfPath: string;
  provider?: string;
  model?: string;
  validationStatus: GeneratedDocument['validationStatus'];
  metadata?: Record<string, unknown>;
}): Promise<GeneratedDocument> {
  const saved = await prisma.generatedDocument.create({
    data: {
      kind: input.kind,
      title: input.title,
      templateName: input.templateName,
      profileId: input.profileId,
      jobId: input.jobId ?? null,
      runId: input.runId ?? null,
      applicationId: input.applicationId ?? null,
      baseResumeId: input.baseResumeId ?? null,
      htmlPath: input.htmlPath,
      pdfPath: input.pdfPath,
      provider: input.provider ?? null,
      model: input.model ?? null,
      validationStatus: input.validationStatus,
      metadataJson: input.metadata
        ? (JSON.parse(JSON.stringify(input.metadata)) as Prisma.InputJsonValue)
        : Prisma.JsonNull
    }
  });

  return mapGeneratedDocument(saved);
}

export async function listGeneratedDocumentsForJob(jobId: string): Promise<GeneratedDocument[]> {
  const docs = await prisma.generatedDocument.findMany({
    where: {
      jobId
    },
    orderBy: {
      createdAt: 'desc'
    }
  });

  return docs.map(mapGeneratedDocument);
}

export async function getLatestGeneratedDocumentForJob(input: {
  jobId: string;
  kind?: GeneratedDocument['kind'];
}): Promise<GeneratedDocument | null> {
  const doc = await prisma.generatedDocument.findFirst({
    where: {
      jobId: input.jobId,
      kind: input.kind ?? 'resume'
    },
    orderBy: {
      createdAt: 'desc'
    }
  });

  return doc ? mapGeneratedDocument(doc) : null;
}

export async function exportPipelineData(): Promise<PipelineExportResult> {
  const [
    profiles,
    stories,
    answerCache,
    jobs,
    applications,
    runs,
    runApplications,
    questions,
    answers,
    runEvents,
    llmUsage,
    generatedDocuments
  ] = await Promise.all([
    prisma.profile.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.story.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.answerCache.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.job.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.application.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.run.findMany({ orderBy: { startedAt: 'asc' } }),
    prisma.runApplication.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.question.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.answer.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.runEvent.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.llmUsage.findMany({ orderBy: { createdAt: 'asc' } }),
    prisma.generatedDocument.findMany({ orderBy: { createdAt: 'asc' } })
  ]);

  await mkdir(EXPORTS_DIR, { recursive: true });
  const exportedAt = new Date().toISOString();
  const filePath = join(EXPORTS_DIR, `pipeline-export-${exportedAt.replace(/[:.]/g, '-')}.json`);

  const payload = {
    exportedAt,
    profiles,
    stories,
    answerCache,
    jobs,
    applications,
    runs,
    runApplications,
    questions,
    answers,
    runEvents,
    llmUsage,
    generatedDocuments
  };

  await writeFile(filePath, JSON.stringify(payload, null, 2), 'utf-8');

  return {
    filePath,
    exportedAt,
    counts: {
      profiles: profiles.length,
      stories: stories.length,
      answerCache: answerCache.length,
      jobs: jobs.length,
      applications: applications.length,
      runs: runs.length,
      runApplications: runApplications.length,
      questions: questions.length,
      answers: answers.length,
      runEvents: runEvents.length,
      llmUsage: llmUsage.length,
      generatedDocuments: generatedDocuments.length
    }
  };
}

function parseArray<T>(raw: unknown, key: string): T[] {
  if (!Array.isArray(raw)) {
    throw new Error(`Backup file is missing required array: ${key}`);
  }
  return raw as T[];
}

export async function importPipelineData(
  input: PipelineImportInput
): Promise<PipelineImportResult> {
  if (!input.filePath) {
    throw new Error('Backup file path is required.');
  }

  const raw = await readFile(input.filePath, 'utf-8');
  const parsed = JSON.parse(raw) as Record<string, unknown>;

  const profiles = parseArray<Record<string, unknown>>(parsed.profiles ?? [], 'profiles');
  const stories = parseArray<Record<string, unknown>>(parsed.stories ?? [], 'stories');
  const answerCache = parseArray<Record<string, unknown>>(parsed.answerCache ?? [], 'answerCache');
  const jobs = parseArray<Record<string, unknown>>(parsed.jobs, 'jobs');
  const applications = parseArray<Record<string, unknown>>(parsed.applications, 'applications');
  const runs = parseArray<Record<string, unknown>>(parsed.runs, 'runs');
  const runApplications = parseArray<Record<string, unknown>>(
    parsed.runApplications,
    'runApplications'
  );
  const questions = parseArray<Record<string, unknown>>(parsed.questions ?? [], 'questions');
  const answers = parseArray<Record<string, unknown>>(parsed.answers ?? [], 'answers');
  const runEvents = parseArray<Record<string, unknown>>(parsed.runEvents, 'runEvents');
  const llmUsage = parseArray<Record<string, unknown>>(parsed.llmUsage, 'llmUsage');
  const generatedDocuments = parseArray<Record<string, unknown>>(
    parsed.generatedDocuments,
    'generatedDocuments'
  );

  const replaceExisting = Boolean(input.replaceExisting);
  if (replaceExisting) {
    await prisma.$transaction([
      prisma.answer.deleteMany(),
      prisma.question.deleteMany(),
      prisma.generatedDocument.deleteMany(),
      prisma.runEvent.deleteMany(),
      prisma.llmUsage.deleteMany(),
      prisma.runApplication.deleteMany(),
      prisma.application.deleteMany(),
      prisma.story.deleteMany(),
      prisma.answerCache.deleteMany(),
      prisma.run.deleteMany(),
      prisma.job.deleteMany(),
      prisma.profile.deleteMany()
    ]);
  }

  for (const record of profiles) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.profile.upsert({
      where: { id },
      update: {
        profileJson: (record.profileJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      },
      create: {
        id,
        profileJson: (record.profileJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      }
    });
  }

  for (const record of jobs) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.job.upsert({
      where: { id },
      update: {
        url: String(record.url ?? ''),
        title: String(record.title ?? ''),
        company: String(record.company ?? ''),
        platform: String(record.platform ?? 'other'),
        location: record.location == null ? null : String(record.location),
        score: typeof record.score === 'number' ? record.score : null,
        scoreReasons: (record.scoreReasons ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        evaluationJson: (record.evaluationJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        evaluationAt: record.evaluationAt ? new Date(String(record.evaluationAt)) : null,
        evaluationModel: record.evaluationModel == null ? null : String(record.evaluationModel),
        evaluationProv: record.evaluationProv == null ? null : String(record.evaluationProv),
        rawJson: (record.rawJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      },
      create: {
        id,
        url: String(record.url ?? ''),
        title: String(record.title ?? ''),
        company: String(record.company ?? ''),
        platform: String(record.platform ?? 'other'),
        location: record.location == null ? null : String(record.location),
        score: typeof record.score === 'number' ? record.score : null,
        scoreReasons: (record.scoreReasons ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        evaluationJson: (record.evaluationJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        evaluationAt: record.evaluationAt ? new Date(String(record.evaluationAt)) : null,
        evaluationModel: record.evaluationModel == null ? null : String(record.evaluationModel),
        evaluationProv: record.evaluationProv == null ? null : String(record.evaluationProv),
        rawJson: (record.rawJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      }
    });
  }

  for (const record of runs) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.run.upsert({
      where: { id },
      update: {
        startedAt: record.startedAt ? new Date(String(record.startedAt)) : undefined,
        finishedAt: record.finishedAt ? new Date(String(record.finishedAt)) : null,
        status: String(record.status ?? 'pending'),
        mode: record.mode == null ? null : String(record.mode),
        configJson: (record.configJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        statsJson: (record.statsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue
      },
      create: {
        id,
        startedAt: record.startedAt ? new Date(String(record.startedAt)) : undefined,
        finishedAt: record.finishedAt ? new Date(String(record.finishedAt)) : null,
        status: String(record.status ?? 'pending'),
        mode: record.mode == null ? null : String(record.mode),
        configJson: (record.configJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        statsJson: (record.statsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue
      }
    });
  }

  for (const record of applications) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.application.upsert({
      where: { id },
      update: {
        jobId: String(record.jobId ?? ''),
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        runId: record.runId == null ? null : String(record.runId),
        status: String(record.status ?? 'pending'),
        mode: String(record.mode ?? 'review'),
        reasonCode: record.reasonCode == null ? null : String(record.reasonCode),
        notes: record.notes == null ? null : String(record.notes),
        appliedAt: record.appliedAt ? new Date(String(record.appliedAt)) : null,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      },
      create: {
        id,
        jobId: String(record.jobId ?? ''),
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        runId: record.runId == null ? null : String(record.runId),
        status: String(record.status ?? 'pending'),
        mode: String(record.mode ?? 'review'),
        reasonCode: record.reasonCode == null ? null : String(record.reasonCode),
        notes: record.notes == null ? null : String(record.notes),
        appliedAt: record.appliedAt ? new Date(String(record.appliedAt)) : null,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      }
    });
  }

  for (const record of runApplications) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.runApplication.upsert({
      where: { id },
      update: {
        runId: String(record.runId ?? ''),
        jobId: String(record.jobId ?? ''),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        state: String(record.state ?? 'pending'),
        reasonCode: record.reasonCode == null ? null : String(record.reasonCode),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined,
        startedAt: record.startedAt ? new Date(String(record.startedAt)) : null,
        finishedAt: record.finishedAt ? new Date(String(record.finishedAt)) : null
      },
      create: {
        id,
        runId: String(record.runId ?? ''),
        jobId: String(record.jobId ?? ''),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        state: String(record.state ?? 'pending'),
        reasonCode: record.reasonCode == null ? null : String(record.reasonCode),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined,
        startedAt: record.startedAt ? new Date(String(record.startedAt)) : null,
        finishedAt: record.finishedAt ? new Date(String(record.finishedAt)) : null
      }
    });
  }

  for (const record of questions) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.question.upsert({
      where: { id },
      update: {
        applicationId: String(record.applicationId ?? ''),
        runId: record.runId == null ? null : String(record.runId),
        jobId: record.jobId == null ? null : String(record.jobId),
        rawLabel: String(record.rawLabel ?? ''),
        normalizedLabel: String(record.normalizedLabel ?? ''),
        fieldType: String(record.fieldType ?? 'free_text_short'),
        optionsJson: (record.optionsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      },
      create: {
        id,
        applicationId: String(record.applicationId ?? ''),
        runId: record.runId == null ? null : String(record.runId),
        jobId: record.jobId == null ? null : String(record.jobId),
        rawLabel: String(record.rawLabel ?? ''),
        normalizedLabel: String(record.normalizedLabel ?? ''),
        fieldType: String(record.fieldType ?? 'free_text_short'),
        optionsJson: (record.optionsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      }
    });
  }

  for (const record of answers) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.answer.upsert({
      where: { id },
      update: {
        questionId: String(record.questionId ?? ''),
        applicationId: String(record.applicationId ?? ''),
        answerType: String(record.answerType ?? 'free_text_short'),
        source: String(record.source ?? 'fallback'),
        answerText: String(record.answerText ?? ''),
        numericValue: typeof record.numericValue === 'number' ? record.numericValue : null,
        currencyCode: record.currencyCode == null ? null : String(record.currencyCode),
        selectedOptionsJson: (record.selectedOptionsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        rawLlmOutput: record.rawLlmOutput == null ? null : String(record.rawLlmOutput),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      },
      create: {
        id,
        questionId: String(record.questionId ?? ''),
        applicationId: String(record.applicationId ?? ''),
        answerType: String(record.answerType ?? 'free_text_short'),
        source: String(record.source ?? 'fallback'),
        answerText: String(record.answerText ?? ''),
        numericValue: typeof record.numericValue === 'number' ? record.numericValue : null,
        currencyCode: record.currencyCode == null ? null : String(record.currencyCode),
        selectedOptionsJson: (record.selectedOptionsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        rawLlmOutput: record.rawLlmOutput == null ? null : String(record.rawLlmOutput),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      }
    });
  }

  for (const record of runEvents) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.runEvent.upsert({
      where: { id },
      update: {
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        stage: String(record.stage ?? 'pipeline'),
        eventType: String(record.eventType ?? 'imported'),
        message: String(record.message ?? ''),
        detailsJson: (record.detailsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      },
      create: {
        id,
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        stage: String(record.stage ?? 'pipeline'),
        eventType: String(record.eventType ?? 'imported'),
        message: String(record.message ?? ''),
        detailsJson: (record.detailsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      }
    });
  }

  for (const record of llmUsage) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.llmUsage.upsert({
      where: { id },
      update: {
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        operation: String(record.operation ?? 'unknown'),
        provider: String(record.provider ?? 'unknown'),
        model: String(record.model ?? 'unknown'),
        promptTokens: typeof record.promptTokens === 'number' ? record.promptTokens : null,
        completionTokens: typeof record.completionTokens === 'number' ? record.completionTokens : null,
        totalTokens: typeof record.totalTokens === 'number' ? record.totalTokens : null,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      },
      create: {
        id,
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        operation: String(record.operation ?? 'unknown'),
        provider: String(record.provider ?? 'unknown'),
        model: String(record.model ?? 'unknown'),
        promptTokens: typeof record.promptTokens === 'number' ? record.promptTokens : null,
        completionTokens: typeof record.completionTokens === 'number' ? record.completionTokens : null,
        totalTokens: typeof record.totalTokens === 'number' ? record.totalTokens : null,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined
      }
    });
  }

  for (const record of generatedDocuments) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.generatedDocument.upsert({
      where: { id },
      update: {
        kind: String(record.kind ?? 'resume'),
        title: String(record.title ?? ''),
        templateName: String(record.templateName ?? ''),
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        jobId: record.jobId == null ? null : String(record.jobId),
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        baseResumeId: record.baseResumeId == null ? null : String(record.baseResumeId),
        htmlPath: String(record.htmlPath ?? ''),
        pdfPath: String(record.pdfPath ?? ''),
        provider: record.provider == null ? null : String(record.provider),
        model: record.model == null ? null : String(record.model),
        validationStatus: String(record.validationStatus ?? 'fallback'),
        metadataJson: (record.metadataJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      },
      create: {
        id,
        kind: String(record.kind ?? 'resume'),
        title: String(record.title ?? ''),
        templateName: String(record.templateName ?? ''),
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        jobId: record.jobId == null ? null : String(record.jobId),
        runId: record.runId == null ? null : String(record.runId),
        applicationId: record.applicationId == null ? null : String(record.applicationId),
        baseResumeId: record.baseResumeId == null ? null : String(record.baseResumeId),
        htmlPath: String(record.htmlPath ?? ''),
        pdfPath: String(record.pdfPath ?? ''),
        provider: record.provider == null ? null : String(record.provider),
        model: record.model == null ? null : String(record.model),
        validationStatus: String(record.validationStatus ?? 'fallback'),
        metadataJson: (record.metadataJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      }
    });
  }

  for (const record of answerCache) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.answerCache.upsert({
      where: { id },
      update: {
        questionKey: String(record.questionKey ?? ''),
        questionType: String(record.questionType ?? ''),
        answerText: String(record.answerText ?? ''),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        lastUsedAt: record.lastUsedAt ? new Date(String(record.lastUsedAt)) : undefined
      },
      create: {
        id,
        questionKey: String(record.questionKey ?? ''),
        questionType: String(record.questionType ?? ''),
        answerText: String(record.answerText ?? ''),
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        lastUsedAt: record.lastUsedAt ? new Date(String(record.lastUsedAt)) : undefined
      }
    });
  }

  for (const record of stories) {
    const id = String(record.id ?? '');
    if (!id) continue;
    await prisma.story.upsert({
      where: { id },
      update: {
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        title: String(record.title ?? ''),
        situation: record.situation == null ? null : String(record.situation),
        task: record.task == null ? null : String(record.task),
        action: record.action == null ? null : String(record.action),
        result: record.result == null ? null : String(record.result),
        tagsJson: (record.tagsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      },
      create: {
        id,
        profileId: String(record.profileId ?? DEFAULT_PROFILE_ID),
        title: String(record.title ?? ''),
        situation: record.situation == null ? null : String(record.situation),
        task: record.task == null ? null : String(record.task),
        action: record.action == null ? null : String(record.action),
        result: record.result == null ? null : String(record.result),
        tagsJson: (record.tagsJson ?? Prisma.JsonNull) as Prisma.InputJsonValue,
        createdAt: record.createdAt ? new Date(String(record.createdAt)) : undefined,
        updatedAt: record.updatedAt ? new Date(String(record.updatedAt)) : undefined
      }
    });
  }

  return {
    filePath: input.filePath,
    importedAt: new Date().toISOString(),
    mode: replaceExisting ? 'replace' : 'merge',
    counts: {
      profiles: profiles.length,
      stories: stories.length,
      answerCache: answerCache.length,
      jobs: jobs.length,
      applications: applications.length,
      runs: runs.length,
      runApplications: runApplications.length,
      questions: questions.length,
      answers: answers.length,
      runEvents: runEvents.length,
      llmUsage: llmUsage.length,
      generatedDocuments: generatedDocuments.length
    }
  };
}

export async function clearOperationalData(): Promise<ClearOperationalDataResult> {
  const [answerCache, runEvents, llmUsage] = await prisma.$transaction([
    prisma.answerCache.deleteMany(),
    prisma.runEvent.deleteMany(),
    prisma.llmUsage.deleteMany()
  ]);

  return {
    clearedAnswerCache: answerCache.count,
    clearedRunEvents: runEvents.count,
    clearedLlmUsage: llmUsage.count
  };
}
