import { getSettings } from '../settingsService';
import { logLlmEvent } from '../observability/observabilityService';

interface CompletionOptions {
  systemPrompt?: string;
  temperature?: number;
  operation?: string;
  runId?: string;
  applicationId?: string;
}

interface LLMRuntimeConfig {
  provider: string;
  model: string;
  baseUrl: string;
  temperature: number;
  apiKey: string;
  apiKeyEnvVar: string;
  timeoutMs: number;
}

function normalizeRuntimeConfig(input: {
  provider?: string;
  model?: string;
  baseUrl?: string;
  temperature?: number;
  apiKeyEnvVar?: string;
  timeoutMs?: number;
}): LLMRuntimeConfig {
  const provider = input.provider || 'openai';
  const model = input.model || 'gpt-4o-mini';
  const baseUrl = input.baseUrl || 'https://api.openai.com/v1';
  const temperature = input.temperature ?? 0.2;
  const apiKeyEnvVar = input.apiKeyEnvVar || 'OPENAI_API_KEY';
  const timeoutMs = Math.max(1000, input.timeoutMs ?? 45000);
  const apiKey = process.env[apiKeyEnvVar] || '';

  return {
    provider,
    model,
    baseUrl,
    temperature,
    apiKey,
    apiKeyEnvVar,
    timeoutMs
  };
}

export async function getLLMRuntimeConfig(): Promise<LLMRuntimeConfig> {
  const settings = await getSettings();
  return normalizeRuntimeConfig(settings.llm);
}

async function getLLMRuntimeChain(): Promise<LLMRuntimeConfig[]> {
  const settings = await getSettings();
  const primary = normalizeRuntimeConfig(settings.llm);
  const fallbacks = (settings.llm.fallbackChain ?? []).map((target) =>
    normalizeRuntimeConfig({
      provider: target.provider,
      model: target.model,
      baseUrl: target.baseUrl,
      apiKeyEnvVar: target.apiKeyEnvVar,
      timeoutMs: target.timeoutMs,
      temperature: settings.llm.temperature
    })
  );
  return [primary, ...fallbacks];
}

export async function pingProvider(): Promise<{
  ok: boolean;
  provider: string;
  model: string;
  hasApiKey: boolean;
}> {
  const config = await getLLMRuntimeConfig();
  return {
    ok: true,
    provider: config.provider,
    model: config.model,
    hasApiKey: Boolean(config.apiKey)
  };
}

async function requestCompletion(input: {
  config: LLMRuntimeConfig;
  prompt: string;
  systemPrompt: string;
  temperature: number;
}): Promise<{
  content: string;
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    total_tokens?: number;
  };
}> {
  const provider = input.config.provider.toLowerCase();
  if (provider !== 'openai' && provider !== 'openai_compatible' && provider !== 'openai-compatible') {
    throw new Error(
      `Provider "${input.config.provider}" not supported in this runtime. Use openai/openai-compatible.`
    );
  }

  if (!input.config.apiKey) {
    throw new Error(`Missing API key in env var "${input.config.apiKeyEnvVar}".`);
  }

  const controller = new AbortController();
  const timeoutHandle = setTimeout(() => controller.abort(), input.config.timeoutMs);
  try {
    const response = await fetch(`${input.config.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${input.config.apiKey}`
      },
      body: JSON.stringify({
        model: input.config.model,
        temperature: input.temperature,
        messages: [
          {
            role: 'system',
            content: input.systemPrompt
          },
          {
            role: 'user',
            content: input.prompt
          }
        ]
      }),
      signal: controller.signal
    });

    if (!response.ok) {
      const body = await response.text();
      throw new Error(`LLM request failed (${response.status}): ${body.slice(0, 300)}`);
    }

    const payload = (await response.json()) as {
      choices?: Array<{ message?: { content?: string } }>;
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        total_tokens?: number;
      };
    };
    const content = payload.choices?.[0]?.message?.content;
    if (!content) {
      throw new Error('LLM response did not include content.');
    }

    return {
      content,
      usage: payload.usage
    };
  } finally {
    clearTimeout(timeoutHandle);
  }
}

export async function complete(prompt: string, options: CompletionOptions = {}): Promise<string> {
  const runtimeChain = await getLLMRuntimeChain();
  const errors: string[] = [];

  for (let index = 0; index < runtimeChain.length; index += 1) {
    const runtime = runtimeChain[index];
    try {
      const completion = await requestCompletion({
        config: runtime,
        prompt,
        systemPrompt:
          options.systemPrompt ||
          'You are an assistant that returns concise, factual responses.',
        temperature: options.temperature ?? runtime.temperature
      });

      await logLlmEvent({
        runId: options.runId,
        applicationId: options.applicationId,
        operation: options.operation ?? 'generic_completion',
        provider: runtime.provider,
        model: runtime.model,
        promptTokens: completion.usage?.prompt_tokens,
        completionTokens: completion.usage?.completion_tokens,
        totalTokens: completion.usage?.total_tokens,
        message: `LLM request complete (${options.operation ?? 'generic_completion'})${
          index > 0 ? ` after fallback #${index}` : ''
        }.`
      });

      return completion.content;
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      errors.push(`[${runtime.provider}/${runtime.model}] ${message}`);
    }
  }

  throw new Error(`All configured LLM providers failed: ${errors.join(' | ')}`);
}
