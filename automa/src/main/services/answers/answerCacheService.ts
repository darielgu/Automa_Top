import { prisma } from '../../db/client';

import type { FormQuestionType } from '../../../shared/types';

export function normalizeQuestionKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function scoreQuestionKeySimilarity(a: string, b: string): number {
  if (!a || !b) {
    return 0;
  }
  if (a === b) {
    return 100;
  }
  if (a.includes(b) || b.includes(a)) {
    return 80;
  }

  const aTokens = a.split(' ').filter(Boolean);
  const bTokens = b.split(' ').filter(Boolean);
  if (aTokens.length === 0 || bTokens.length === 0) {
    return 0;
  }

  let overlap = 0;
  for (const token of aTokens) {
    if (bTokens.includes(token)) {
      overlap += 1;
    }
  }
  if (overlap === 0) {
    return 0;
  }
  return Math.floor((overlap / Math.max(aTokens.length, bTokens.length)) * 60);
}

export async function getCachedAnswer(
  questionKey: string,
  type: FormQuestionType,
  options?: {
    allowSubstringMatch?: boolean;
  }
): Promise<string | null> {
  const record = await prisma.answerCache.findUnique({
    where: {
      questionKey_questionType: {
        questionKey,
        questionType: type
      }
    }
  });

  if (record?.answerText) {
    return record.answerText;
  }

  const allowSubstringMatch = Boolean(options?.allowSubstringMatch);
  const optionLikeType = type === 'single_select' || type === 'multi_select' || type === 'boolean';
  if (!allowSubstringMatch || !optionLikeType || !questionKey) {
    return null;
  }

  const candidates = await prisma.answerCache.findMany({
    where: {
      questionType: type
    },
    take: 200,
    orderBy: {
      lastUsedAt: 'desc'
    }
  });

  let best: { answerText: string; score: number } | null = null;
  for (const candidate of candidates) {
    const key = candidate.questionKey || '';
    if (!key) {
      continue;
    }
    const score = scoreQuestionKeySimilarity(questionKey, key);
    if (score < 40) {
      continue;
    }
    if (!best || score > best.score) {
      best = { answerText: candidate.answerText, score };
    }
  }

  if (best) {
    return best.answerText;
  }

  return null;
}

export async function saveAnswer(
  questionKey: string,
  type: FormQuestionType,
  answerText: string
): Promise<void> {
  await prisma.answerCache.upsert({
    where: {
      questionKey_questionType: {
        questionKey,
        questionType: type
      }
    },
    update: {
      answerText,
      lastUsedAt: new Date()
    },
    create: {
      questionKey,
      questionType: type,
      answerText
    }
  });
}

function isFormQuestionType(value: string): value is FormQuestionType {
  return (
    value === 'boolean' ||
    value === 'numeric_value' ||
    value === 'numeric_range' ||
    value === 'currency' ||
    value === 'single_select' ||
    value === 'multi_select' ||
    value === 'free_text_short' ||
    value === 'free_text_long'
  );
}

function isLowSignalQuestionKey(questionKey: string): boolean {
  const lower = questionKey.toLowerCase();
  return (
    /^radio(?:[_\s-])?\d+$/.test(lower) ||
    /^select(?:[_\s-])?\d+$/.test(lower) ||
    lower.includes('urn li jobs applyform') ||
    lower.includes('text entity list form component') ||
    lower.includes('easyapplyformelement')
  );
}

export async function cacheApprovedAnswersForApplication(applicationId: string): Promise<{
  cached: number;
  skipped: number;
}> {
  const application = await prisma.application.findUnique({
    where: { id: applicationId },
    include: {
      job: {
        select: {
          company: true,
          title: true
        }
      },
      questions: {
        include: {
          answers: {
            orderBy: {
              createdAt: 'desc'
            }
          }
        }
      }
    }
  });

  if (!application) {
    return { cached: 0, skipped: 0 };
  }

  const companyKey = normalizeQuestionKey(application.job.company || '');
  const titleKey = normalizeQuestionKey(application.job.title || '');
  let cached = 0;
  let skipped = 0;

  for (const question of application.questions) {
    const latestAnswer = question.answers.find((entry) => (entry.answerText || '').trim().length > 0);
    if (!latestAnswer) {
      skipped += 1;
      continue;
    }

    if (!isFormQuestionType(latestAnswer.answerType)) {
      skipped += 1;
      continue;
    }

    const key = normalizeQuestionKey(question.normalizedLabel || question.rawLabel || '');
    const answerText = (latestAnswer.answerText || '').trim();
    if (!key || !answerText) {
      skipped += 1;
      continue;
    }
    if (isLowSignalQuestionKey(key)) {
      skipped += 1;
      continue;
    }
    if ((companyKey && key.includes(companyKey)) || (titleKey && key.includes(titleKey))) {
      skipped += 1;
      continue;
    }
    if (answerText.length > 220) {
      skipped += 1;
      continue;
    }

    await saveAnswer(key, latestAnswer.answerType, answerText);
    cached += 1;
  }

  return { cached, skipped };
}
