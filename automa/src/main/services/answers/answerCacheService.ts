import { prisma } from '../../db/client';

import type { FormQuestionType } from '../../../shared/types';

export function normalizeQuestionKey(input: string): string {
  return input
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export async function getCachedAnswer(
  questionKey: string,
  type: FormQuestionType
): Promise<string | null> {
  const record = await prisma.answerCache.findUnique({
    where: {
      questionKey_questionType: {
        questionKey,
        questionType: type
      }
    }
  });

  return record?.answerText ?? null;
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
