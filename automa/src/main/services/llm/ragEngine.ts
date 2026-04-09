import { parseResumeFile } from '../../profile/resumeParser';
import type { JobRecord, Profile, RAGSnippet } from '../../../shared/types';

const STOP_WORDS = new Set([
  'the',
  'and',
  'for',
  'with',
  'you',
  'your',
  'that',
  'this',
  'from',
  'are',
  'was',
  'will',
  'have',
  'has',
  'our',
  'job',
  'role',
  'team',
  'work',
  'experience'
]);

function tokenize(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .split(/\s+/)
    .map((token) => token.trim())
    .filter((token) => token.length > 2 && !STOP_WORDS.has(token));
}

function scoreOverlap(queryTokens: Set<string>, textTokens: string[]): number {
  if (queryTokens.size === 0 || textTokens.length === 0) {
    return 0;
  }
  let matches = 0;
  for (const token of textTokens) {
    if (queryTokens.has(token)) {
      matches += 1;
    }
  }
  return matches / Math.max(1, textTokens.length);
}

function snippetFromText(text: string, queryTokens: Set<string>): string {
  const lines = text
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const best = lines
    .map((line) => ({ line, score: scoreOverlap(queryTokens, tokenize(line)) }))
    .sort((a, b) => b.score - a.score)[0];

  if (best && best.score > 0) {
    return best.line.slice(0, 260);
  }

  return text.replace(/\s+/g, ' ').slice(0, 260);
}

function buildJobText(job: JobRecord): string {
  const rawText =
    job.rawJson && typeof job.rawJson === 'object'
      ? JSON.stringify(job.rawJson)
      : '';
  return `${job.title} ${job.company} ${job.location ?? ''} ${job.url} ${rawText}`;
}

export async function retrieveForEvaluation(job: JobRecord, profile: Profile): Promise<RAGSnippet[]> {
  const queryTokens = new Set([
    ...tokenize(buildJobText(job)),
    ...profile.professional.skills.map((skill) => skill.toLowerCase())
  ]);

  const snippets: RAGSnippet[] = [];
  for (const resume of profile.documents.baseResumes) {
    const parsed = await parseResumeFile(resume.storedPath);
    const tokens = tokenize(parsed.text);
    const score = scoreOverlap(queryTokens, tokens);
    snippets.push({
      resumeId: resume.id,
      label: resume.label,
      score,
      snippet: snippetFromText(parsed.text, queryTokens)
    });
  }

  return snippets.sort((a, b) => b.score - a.score).slice(0, 3);
}

export async function retrieveForQuestion(
  job: JobRecord,
  question: string,
  profile: Profile
): Promise<RAGSnippet[]> {
  const queryTokens = new Set([
    ...tokenize(buildJobText(job)),
    ...tokenize(question),
    ...profile.professional.skills.map((skill) => skill.toLowerCase())
  ]);

  const snippets: RAGSnippet[] = [];
  for (const resume of profile.documents.baseResumes) {
    const parsed = await parseResumeFile(resume.storedPath);
    const tokens = tokenize(parsed.text);
    const score = scoreOverlap(queryTokens, tokens);
    snippets.push({
      resumeId: resume.id,
      label: resume.label,
      score,
      snippet: snippetFromText(parsed.text, queryTokens)
    });
  }

  return snippets.sort((a, b) => b.score - a.score).slice(0, 3);
}

