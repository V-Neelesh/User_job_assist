import { env } from '../config/env.ts';

const INTERACTIONS_URL =
  'https://generativelanguage.googleapis.com/v1beta/interactions';

export interface InteractionToolDeclaration {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface InteractionFunctionResultInput {
  type: 'function_result';
  call_id: string;
  name: string;
  result: string;
}

export interface InteractionThoughtStep {
  type: 'thought';
  signature?: string;
}

export interface InteractionFunctionCallStep {
  type: 'function_call';
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

export interface InteractionModelOutputStep {
  type: 'model_output';
  content: Array<{ type: string; text?: string }>;
}

export type InteractionStep =
  | InteractionThoughtStep
  | InteractionFunctionCallStep
  | InteractionModelOutputStep
  | { type: string; [key: string]: unknown };

export interface InteractionResponse {
  id: string;
  status: 'completed' | 'requires_action' | 'failed' | string;
  model: string;
  steps?: InteractionStep[];
  usage?: {
    total_tokens?: number;
    total_input_tokens?: number;
    total_output_tokens?: number;
  };
}

export interface CreateInteractionOptions {
  input: string | InteractionFunctionResultInput[];
  systemInstruction?: string;
  tools?: InteractionToolDeclaration[];
  previousInteractionId?: string;
  model?: string;
  timeoutMs?: number;
}

export function isLlmConfigured(): boolean {
  return Boolean(env.geminiApiKey);
}

export function extractInteractionText(response: InteractionResponse): string {
  if (!Array.isArray(response.steps)) return '';
  const parts: string[] = [];
  for (const step of response.steps) {
    if (step.type === 'model_output' && Array.isArray(step.content)) {
      for (const item of step.content) {
        if (item.type === 'text' && typeof item.text === 'string') {
          parts.push(item.text);
        }
      }
    }
  }
  return parts.join('\n').trim();
}

export function extractFunctionCalls(
  response: InteractionResponse,
): InteractionFunctionCallStep[] {
  if (!Array.isArray(response.steps)) return [];
  return response.steps.filter(
    (step): step is InteractionFunctionCallStep =>
      step.type === 'function_call' &&
      typeof step.id === 'string' &&
      typeof step.name === 'string',
  );
}

async function postInteraction(
  apiKey: string,
  model: string,
  options: CreateInteractionOptions,
): Promise<Response> {
  const payload: Record<string, unknown> = {
    model,
    input: options.input,
  };
  if (options.systemInstruction) {
    payload.system_instruction = options.systemInstruction;
  }
  if (options.tools && options.tools.length > 0) {
    payload.tools = options.tools;
  }
  if (options.previousInteractionId) {
    payload.previous_interaction_id = options.previousInteractionId;
  }

  return fetch(INTERACTIONS_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(options.timeoutMs ?? 20000),
  });
}

export async function createInteraction(
  options: CreateInteractionOptions,
): Promise<InteractionResponse> {
  const apiKey = env.geminiApiKey;
  if (!apiKey) {
    throw new Error('Gemini API key is not configured');
  }

  const primaryModel = options.model || env.geminiModel;
  let response = await postInteraction(apiKey, primaryModel, options);

  // If a preview model is temporarily unavailable (503/404), fall back cleanly.
  if (
    !response.ok &&
    (response.status === 503 || response.status === 404) &&
    primaryModel !== env.geminiFallbackModel
  ) {
    response = await postInteraction(apiKey, env.geminiFallbackModel, options);
  }

  if (!response.ok) {
    const errBody = await response.text().catch(() => '');
    throw new Error(
      `Gemini Interactions API error (${response.status}): ${errBody.slice(0, 300)}`,
    );
  }

  return (await response.json()) as InteractionResponse;
}

function stripJsonCodeFences(raw: string): string {
  const trimmed = raw.trim();
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced) return fenced[1].trim();
  const firstBrace = trimmed.indexOf('{');
  const lastBrace = trimmed.lastIndexOf('}');
  if (firstBrace !== -1 && lastBrace > firstBrace) {
    return trimmed.slice(firstBrace, lastBrace + 1);
  }
  return trimmed;
}

export async function generateStructuredJson<T>(
  systemInstruction: string,
  userPrompt: string,
): Promise<T | null> {
  if (!isLlmConfigured()) return null;

  try {
    const interaction = await createInteraction({
      systemInstruction: `${systemInstruction}\nReturn ONLY valid JSON with no markdown or extra commentary.`,
      input: userPrompt,
    });
    const text = extractInteractionText(interaction);
    if (!text) return null;
    return JSON.parse(stripJsonCodeFences(text)) as T;
  } catch {
    return null;
  }
}
