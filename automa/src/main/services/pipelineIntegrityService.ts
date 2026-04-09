import type {
  ApplicationStatus,
  PipelineIntegrityInput,
  PipelineIntegrityResult,
  RunApplicationState
} from '../../shared/types';
import { prisma } from '../db/client';

type LinkState = 'reachable' | 'unreachable' | 'unknown';

const RUN_STATE_RANK: Record<RunApplicationState, number> = {
  pending: 1,
  in_progress: 2,
  waiting_review: 3,
  submitted: 6,
  skipped: 4,
  failed: 5
};

function normalizeUrlKey(url: string, platform: string): string {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    const pathname = parsed.pathname.replace(/\/+$/, '').toLowerCase() || '/';
    return `${platform.toLowerCase()}|${host}${pathname}`;
  } catch {
    return `${platform.toLowerCase()}|invalid|${url.trim().toLowerCase()}`;
  }
}

function canonicalRunState(value: string): RunApplicationState {
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'in_progress' || normalized === 'running') return 'in_progress';
  if (normalized === 'waiting_review' || normalized === 'review' || normalized === 'manual_review') {
    return 'waiting_review';
  }
  if (normalized === 'submitted' || normalized === 'applied' || normalized === 'success') {
    return 'submitted';
  }
  if (normalized === 'skipped' || normalized === 'skip' || normalized === 'blocked') {
    return 'skipped';
  }
  if (normalized === 'failed' || normalized === 'fail' || normalized === 'error') {
    return 'failed';
  }
  return 'pending';
}

function canonicalApplicationStatus(value: string): ApplicationStatus {
  const normalized = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (normalized === 'draft') return 'draft';
  return canonicalRunState(normalized);
}

function chooseRunState(a: string, b: string): RunApplicationState {
  const left = canonicalRunState(a);
  const right = canonicalRunState(b);
  return RUN_STATE_RANK[left] >= RUN_STATE_RANK[right] ? left : right;
}

function minDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() <= b.getTime() ? a : b;
}

function maxDate(a: Date | null, b: Date | null): Date | null {
  if (!a) return b;
  if (!b) return a;
  return a.getTime() >= b.getTime() ? a : b;
}

async function deduplicateJobs(): Promise<PipelineIntegrityResult['deduplication']> {
  const jobs = await prisma.job.findMany({
    select: {
      id: true,
      url: true,
      platform: true,
      createdAt: true
    },
    orderBy: {
      createdAt: 'asc'
    }
  });

  const grouped = new Map<string, typeof jobs>();
  for (const job of jobs) {
    const key = normalizeUrlKey(job.url, job.platform);
    const current = grouped.get(key) ?? [];
    current.push(job);
    grouped.set(key, current);
  }

  let duplicateGroupsResolved = 0;
  let duplicateJobsDeleted = 0;
  let referencesRewired = 0;

  for (const group of grouped.values()) {
    if (group.length < 2) {
      continue;
    }
    duplicateGroupsResolved += 1;
    const [canonical, ...duplicates] = group;

    for (const duplicate of duplicates) {
      await prisma.$transaction(async (tx) => {
        const [applications, questions, documents] = await Promise.all([
          tx.application.updateMany({
            where: { jobId: duplicate.id },
            data: { jobId: canonical.id }
          }),
          tx.question.updateMany({
            where: { jobId: duplicate.id },
            data: { jobId: canonical.id }
          }),
          tx.generatedDocument.updateMany({
            where: { jobId: duplicate.id },
            data: { jobId: canonical.id }
          })
        ]);

        referencesRewired += applications.count + questions.count + documents.count;

        const duplicateRunApps = await tx.runApplication.findMany({
          where: { jobId: duplicate.id }
        });

        for (const dupRunApp of duplicateRunApps) {
          const canonicalRunApp = await tx.runApplication.findUnique({
            where: {
              runId_jobId: {
                runId: dupRunApp.runId,
                jobId: canonical.id
              }
            }
          });

          if (!canonicalRunApp) {
            await tx.runApplication.update({
              where: { id: dupRunApp.id },
              data: {
                jobId: canonical.id
              }
            });
            referencesRewired += 1;
            continue;
          }

          await tx.runApplication.update({
            where: { id: canonicalRunApp.id },
            data: {
              state: chooseRunState(canonicalRunApp.state, dupRunApp.state),
              reasonCode: canonicalRunApp.reasonCode ?? dupRunApp.reasonCode,
              applicationId: canonicalRunApp.applicationId ?? dupRunApp.applicationId,
              startedAt: minDate(canonicalRunApp.startedAt, dupRunApp.startedAt),
              finishedAt: maxDate(canonicalRunApp.finishedAt, dupRunApp.finishedAt)
            }
          });
          await tx.runApplication.delete({
            where: { id: dupRunApp.id }
          });
          referencesRewired += 1;
        }

        await tx.job.delete({
          where: { id: duplicate.id }
        });
        duplicateJobsDeleted += 1;
      });
    }
  }

  return {
    duplicateGroupsResolved,
    duplicateJobsDeleted,
    referencesRewired
  };
}

async function normalizeStatuses(): Promise<PipelineIntegrityResult['normalization']> {
  const applications = await prisma.application.findMany({
    select: {
      id: true,
      status: true,
      appliedAt: true
    }
  });

  let applicationsNormalized = 0;
  for (const app of applications) {
    const normalized = canonicalApplicationStatus(app.status);
    const needsUpdate = normalized !== app.status;
    const needsAppliedAt = normalized === 'submitted' && !app.appliedAt;

    if (!needsUpdate && !needsAppliedAt) {
      continue;
    }

    await prisma.application.update({
      where: { id: app.id },
      data: {
        status: normalized,
        appliedAt: needsAppliedAt ? new Date() : app.appliedAt
      }
    });
    applicationsNormalized += 1;
  }

  const runApps = await prisma.runApplication.findMany({
    select: {
      id: true,
      state: true
    }
  });

  let runApplicationsNormalized = 0;
  for (const runApp of runApps) {
    const normalized = canonicalRunState(runApp.state);
    if (normalized === runApp.state) {
      continue;
    }
    await prisma.runApplication.update({
      where: { id: runApp.id },
      data: {
        state: normalized
      }
    });
    runApplicationsNormalized += 1;
  }

  return {
    applicationsNormalized,
    runApplicationsNormalized
  };
}

function classifyHttpStatus(status: number): LinkState {
  if ((status >= 200 && status < 400) || status === 401 || status === 403) {
    return 'reachable';
  }
  if (status === 404 || status === 410) {
    return 'unreachable';
  }
  return 'unknown';
}

async function checkUrlLiveness(url: string, timeoutMs: number): Promise<{
  state: LinkState;
  httpStatus: number | null;
  finalUrl: string | null;
}> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const headResponse = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      signal: controller.signal
    });

    if (headResponse.status === 405 || headResponse.status === 501) {
      const getResponse = await fetch(url, {
        method: 'GET',
        redirect: 'follow',
        signal: controller.signal
      });
      return {
        state: classifyHttpStatus(getResponse.status),
        httpStatus: getResponse.status,
        finalUrl: getResponse.url || null
      };
    }

    return {
      state: classifyHttpStatus(headResponse.status),
      httpStatus: headResponse.status,
      finalUrl: headResponse.url || null
    };
  } catch {
    return {
      state: 'unknown',
      httpStatus: null,
      finalUrl: null
    };
  } finally {
    clearTimeout(timeout);
  }
}

async function runLinkLivenessChecks(
  input: Required<Pick<PipelineIntegrityInput, 'timeoutMs' | 'maxJobsToCheck'>>
): Promise<PipelineIntegrityResult['linkLiveness']> {
  const jobs = await prisma.job.findMany({
    select: {
      id: true,
      url: true,
      rawJson: true,
      createdAt: true
    },
    orderBy: {
      createdAt: 'desc'
    },
    take: input.maxJobsToCheck
  });

  const counters: PipelineIntegrityResult['linkLiveness'] = {
    checked: 0,
    reachable: 0,
    unreachable: 0,
    unknown: 0
  };

  for (const job of jobs) {
    const result = await checkUrlLiveness(job.url, input.timeoutMs);
    counters.checked += 1;
    counters[result.state] += 1;

    const currentRaw =
      job.rawJson && typeof job.rawJson === 'object'
        ? (job.rawJson as Record<string, unknown>)
        : {};

    await prisma.job.update({
      where: {
        id: job.id
      },
      data: {
        rawJson: JSON.parse(
          JSON.stringify({
            ...currentRaw,
            integrity: {
              ...(currentRaw.integrity &&
              typeof currentRaw.integrity === 'object'
                ? currentRaw.integrity
                : {}),
              linkLiveness: {
                checkedAt: new Date().toISOString(),
                state: result.state,
                httpStatus: result.httpStatus,
                finalUrl: result.finalUrl
              }
            }
          })
        )
      }
    });
  }

  return counters;
}

export async function runPipelineIntegrityJobs(
  input: PipelineIntegrityInput = {}
): Promise<PipelineIntegrityResult> {
  const deduplication = await deduplicateJobs();
  const normalization = await normalizeStatuses();

  const checkLinks = input.checkLinks ?? true;
  const timeoutMs = Math.max(1000, input.timeoutMs ?? 6000);
  const maxJobsToCheck = Math.max(1, input.maxJobsToCheck ?? 150);

  const linkLiveness = checkLinks
    ? await runLinkLivenessChecks({ timeoutMs, maxJobsToCheck })
    : {
        checked: 0,
        reachable: 0,
        unreachable: 0,
        unknown: 0
      };

  const notes: string[] = [];
  if (!checkLinks) {
    notes.push('Link liveness checks were skipped by input setting.');
  } else {
    notes.push(
      `Checked ${linkLiveness.checked} job links with timeout ${timeoutMs}ms (max ${maxJobsToCheck}).`
    );
  }

  if (
    deduplication.duplicateJobsDeleted === 0 &&
    normalization.applicationsNormalized === 0 &&
    normalization.runApplicationsNormalized === 0
  ) {
    notes.push('No duplicate or normalization corrections were needed in this run.');
  }

  return {
    runAt: new Date().toISOString(),
    deduplication,
    normalization,
    linkLiveness,
    notes
  };
}
