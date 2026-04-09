import type {
  EvaluationBlocks,
  JobEvaluationResult,
  JobRecord,
  Profile
} from '../../../shared/types';
import { buildCandidateDossier } from '../../profile/candidateDossier';
import { getJobById, saveJobEvaluation } from '../pipelineService';
import { getProfile } from '../profileService';
import { scoreJobFit } from '../scoring/fitScoringService';
import { complete, getLLMRuntimeConfig } from './llmProviderAdapter';
import { createAnonymizer } from './anonymizer';
import { retrieveForEvaluation } from './ragEngine';

interface LLMEvaluationPayload {
  summary: string;
  score: number;
  rationale: string[];
  blocks?: Partial<EvaluationBlocks>;
}

function extractJsonBlock(content: string): string {
  const fenced = content.match(/```json\s*([\s\S]*?)```/i);
  if (fenced && fenced[1]) {
    return fenced[1].trim();
  }

  const firstBrace = content.indexOf('{');
  const lastBrace = content.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    return content.slice(firstBrace, lastBrace + 1);
  }

  return content.trim();
}

function clampScore(score: number): number {
  if (Number.isNaN(score) || !Number.isFinite(score)) {
    return 0;
  }
  return Math.max(0, Math.min(10, Math.round(score * 10) / 10));
}

function ensureBlocks(input: Partial<EvaluationBlocks> | undefined, summary: string): EvaluationBlocks {
  const block = input ?? {};

  return {
    roleSummary: String(block.roleSummary ?? summary ?? 'Role summary not available.').trim(),
    cvMatchAndGaps: Array.isArray(block.cvMatchAndGaps)
      ? block.cvMatchAndGaps.map((item) => String(item)).filter(Boolean).slice(0, 6)
      : ['Direct match and gap details unavailable.'],
    levelStrategy: String(block.levelStrategy ?? 'Treat as a moderate-fit role with selective tailoring.')
      .trim(),
    compensationGeography: String(
      block.compensationGeography ?? 'Compensation and geographic fit require manual verification.'
    ).trim(),
    personalizationHooks: Array.isArray(block.personalizationHooks)
      ? block.personalizationHooks.map((item) => String(item)).filter(Boolean).slice(0, 6)
      : ['No personalization hooks extracted.'],
    interviewPrep: Array.isArray(block.interviewPrep)
      ? block.interviewPrep.map((item) => String(item)).filter(Boolean).slice(0, 6)
      : ['Prepare one STAR story tied to role requirements.'],
    recommendedAction:
      block.recommendedAction === 'apply_now' ||
      block.recommendedAction === 'apply_with_tailoring' ||
      block.recommendedAction === 'stretch_apply' ||
      block.recommendedAction === 'skip'
        ? block.recommendedAction
        : 'apply_with_tailoring'
  };
}

function getFallbackEvaluation(job: JobRecord, profile: Profile): Omit<JobEvaluationResult, 'jobId'> {
  const fit = scoreJobFit(job, profile);
  const score = clampScore(fit.score);
  const summary = `Fallback estimate: fit score ${score}/10 from heuristic scoring across skills, experience, location, and seniority.`;

  return {
    score,
    summary,
    rationale: [...fit.reasons, 'Used deterministic heuristic because LLM response was unavailable.'],
    blocks: {
      roleSummary: summary,
      cvMatchAndGaps: fit.reasons,
      levelStrategy: 'Apply with tailoring if role aligns with current title trajectory.',
      compensationGeography: 'Validate compensation and location constraints manually.',
      personalizationHooks: [
        `Reference core strength: ${profile.professional.currentTitle || 'software engineering'}.`,
        'Highlight measurable outcomes that match role emphasis.'
      ],
      interviewPrep: [
        'Prepare one STAR story on impact and ownership.',
        'Prepare one STAR story on technical depth and trade-offs.'
      ],
      recommendedAction: score >= 7 ? 'apply_with_tailoring' : 'stretch_apply'
    },
    provider: 'fallback',
    model: 'heuristic-v1',
    usedFallback: true,
    fallbackReason: 'llm_unavailable_or_invalid_response',
    sources: [],
    evaluatedAt: new Date().toISOString()
  };
}

function buildPrompt(job: JobRecord, profile: Profile, ragSnippets: string): string {
  const dossier = buildCandidateDossier(profile);
  return `
Evaluate candidate-job fit and return JSON only.

Job:
- Title: ${job.title}
- Company: ${job.company}
- Platform: ${job.platform}
- Location: ${job.location ?? 'n/a'}
- URL: ${job.url}

Candidate dossier:
${JSON.stringify(dossier, null, 2)}

RAG snippets:
${ragSnippets || 'No resume snippets available.'}

Return strict JSON with this shape:
{
  "summary": "1-3 sentences",
  "score": number between 0 and 10,
  "rationale": ["bullet reason 1", "bullet reason 2", "bullet reason 3"],
  "blocks": {
    "roleSummary": "string",
    "cvMatchAndGaps": ["string"],
    "levelStrategy": "string",
    "compensationGeography": "string",
    "personalizationHooks": ["string"],
    "interviewPrep": ["string"],
    "recommendedAction": "apply_now | apply_with_tailoring | stretch_apply | skip"
  }
}
`;
}

export async function evaluateJob(jobId: string): Promise<JobEvaluationResult> {
  const job = await getJobById(jobId);
  if (!job) {
    throw new Error(`Job ${jobId} not found.`);
  }

  const profile = await getProfile();
  const snippets = await retrieveForEvaluation(job, profile);
  const ragSnippetsText = snippets
    .map((snippet, index) => `${index + 1}. [${snippet.label}] ${snippet.snippet}`)
    .join('\n');

  const runtime = await getLLMRuntimeConfig();
  const anonymizer = createAnonymizer(profile);
  const fit = scoreJobFit(job, profile);
  let result: JobEvaluationResult;

  try {
    const response = await complete(anonymizer.anonymizeText(buildPrompt(job, profile, ragSnippetsText)), {
      systemPrompt:
        'You are a recruiting analyst. Return strict JSON and avoid markdown unless explicitly requested.',
      temperature: 0.2,
      operation: 'job_evaluation'
    });

    const parsed = JSON.parse(extractJsonBlock(anonymizer.restoreText(response))) as LLMEvaluationPayload;
    const llmScore = clampScore(parsed.score);
    const blendedScore = clampScore(llmScore * 0.75 + fit.score * 0.25);
    const llmRationale =
      Array.isArray(parsed.rationale) && parsed.rationale.length > 0
        ? parsed.rationale.map((item) => String(item).trim()).filter(Boolean).slice(0, 5)
        : ['Model response did not include rationale bullets.'];

    result = {
      jobId: job.id,
      score: blendedScore,
      summary: (parsed.summary || '').trim() || 'No summary returned by model.',
      rationale: [...llmRationale, ...fit.reasons].slice(0, 7),
      blocks: ensureBlocks(parsed.blocks, parsed.summary),
      provider: runtime.provider,
      model: runtime.model,
      usedFallback: false,
      sources: snippets,
      evaluatedAt: new Date().toISOString()
    };
  } catch (error) {
    const fallback = getFallbackEvaluation(job, profile);
    result = {
      jobId: job.id,
      ...fallback,
      fallbackReason: error instanceof Error ? error.message : fallback.fallbackReason
    };
  }

  await saveJobEvaluation(job.id, result);
  return result;
}
