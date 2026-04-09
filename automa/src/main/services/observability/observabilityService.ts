import { recordLlmUsage, recordRunEvent } from '../pipelineService';

export async function logAutomationEvent(input: {
  runId?: string;
  applicationId?: string;
  eventType: string;
  message: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await recordRunEvent({
    ...input,
    stage: 'automation'
  });
}

export async function logPipelineEvent(input: {
  runId?: string;
  applicationId?: string;
  eventType: string;
  message: string;
  details?: Record<string, unknown>;
}): Promise<void> {
  await recordRunEvent({
    ...input,
    stage: 'pipeline'
  });
}

export async function logLlmEvent(input: {
  runId?: string;
  applicationId?: string;
  operation: string;
  provider: string;
  model: string;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  message?: string;
}): Promise<void> {
  await recordLlmUsage(input);
  await recordRunEvent({
    runId: input.runId,
    applicationId: input.applicationId,
    stage: 'llm',
    eventType: input.operation,
    message: input.message ?? 'LLM call completed',
    details: {
      provider: input.provider,
      model: input.model,
      promptTokens: input.promptTokens ?? null,
      completionTokens: input.completionTokens ?? null,
      totalTokens: input.totalTokens ?? null
    }
  });
}
