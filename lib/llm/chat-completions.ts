import { classifyProviderFailure } from './errors';
import { MAX_REQUEST_TIMEOUT_MS } from './timeout';
import { LlmError, type LlmCompletionRequest, type LlmCompletionResult } from './types';
import type { LlmFailureClass } from './error-codes';

// A fetch that rejects never got an HTTP answer, so when the error shape is
// not recognised the failure is still a network one.
function networkFailureClass(err: unknown): LlmFailureClass {
  const found = classifyProviderFailure(err).class;
  return found === 'unknown' ? 'connection' : found;
}

// Shared client for the OpenAI Chat Completions wire format (request body,
// response shape and SSE stream). OpenRouter and the generic
// openai-compatible provider both speak it; each passes its own endpoint,
// headers and wording, so neither leaks the other's settings.

export const DEFAULT_CHAT_MAX_TOKENS = 8000;

export interface ChatCompletionsEndpoint {
  // Name used in error messages ("OpenRouter", "the model server"). Its first
  // letter is capitalised where it opens a sentence.
  label: string;
  // Full URL of the chat/completions endpoint. Never put in an error message:
  // a self-hoster's base URL is theirs to disclose.
  url: string;
  model: string;
  headers: Record<string, string>;
  // Final max_tokens for a call, from the caller's requested budget.
  resolveMaxTokens: (requested: number | undefined) => number;
  // Env var named in the "cut off" hint.
  maxTokensEnvVar: string;
  // Values that must never appear in an error message (the API key). An
  // upstream that echoes the Authorization header back gets it masked.
  secrets?: readonly (string | undefined)[];
  // When true, a redirect is refused instead of followed: following one
  // would send the prompt (training data) and the key to a host the operator
  // did not name. Off for OpenRouter, whose endpoint is fixed.
  refuseRedirects?: boolean;
  // Hint appended to the redirect error (which variable to fix).
  redirectHint?: string;
  // Bounds the wait for the response headers (see ./timeout), with the
  // variable that sets it for the error message. Unset: no timer of our own.
  timeout?: { ms: number; envVar: string };
}

// Optional floor on the output budget of every call. Reasoning models spend
// thousands of tokens thinking before answering and count them against
// max_tokens, so the per-call budgets sized for plain chat models truncate
// their answers mid-JSON. The floor raises a budget, never lowers it.
export function resolveMaxTokensWithFloor(
  requested: number | undefined,
  floorValue: string | undefined,
): number {
  const base = requested ?? DEFAULT_CHAT_MAX_TOKENS;
  const floor = Number.parseInt(floorValue ?? '', 10);
  return Number.isFinite(floor) && floor > 0 ? Math.max(base, floor) : base;
}

interface ChatCompletionsResponse {
  model?: string;
  choices?: Array<{ message?: { role: string; content: string }; finish_reason?: string }>;
  error?: { message?: unknown; code?: number | string; type?: unknown };
}

// Parses one SSE line of a Chat Completions stream. Returns the text delta, or
// null for keep-alives, the [DONE] sentinel, and non-data lines.
export function extractChatCompletionsDelta(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith('data:')) return null;
  const payload = trimmed.slice(5).trim();
  if (payload === '' || payload === '[DONE]') return null;
  try {
    const json = JSON.parse(payload) as {
      choices?: Array<{ delta?: { content?: string } }>;
    };
    return json.choices?.[0]?.delta?.content ?? null;
  } catch {
    return null;
  }
}

function sentence(label: string): string {
  return label.charAt(0).toUpperCase() + label.slice(1);
}

// An upstream error message is untrusted: it may be missing, or not a string.
function errorText(value: unknown): string {
  if (typeof value === 'string' && value.trim()) return value;
  if (value == null) return 'unknown error';
  try {
    return JSON.stringify(value) ?? 'unknown error';
  } catch {
    return 'unknown error';
  }
}

function redact(text: string, secrets: ChatCompletionsEndpoint['secrets']): string {
  let out = text;
  for (const secret of secrets ?? []) {
    if (secret) out = out.split(secret).join('[redacted]');
  }
  return out;
}

async function post(
  endpoint: ChatCompletionsEndpoint,
  req: LlmCompletionRequest,
  stream: boolean,
): Promise<Response> {
  const body = {
    model: endpoint.model,
    messages: [
      { role: 'system', content: req.system },
      ...req.messages.map((m) => ({ role: m.role, content: m.content })),
    ],
    ...(req.temperature != null ? { temperature: req.temperature } : {}),
    max_tokens: endpoint.resolveMaxTokens(req.maxTokens),
    ...(stream ? { stream: true } : {}),
  };

  // Cleared once the headers arrive, so a started stream is not capped.
  const controller = endpoint.timeout ? new AbortController() : null;
  const timer =
    controller && endpoint.timeout
      ? setTimeout(() => controller.abort(), endpoint.timeout.ms)
      : null;
  let res: Response;
  try {
    res = await fetch(endpoint.url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...endpoint.headers },
      body: JSON.stringify(body),
      ...(endpoint.refuseRedirects ? { redirect: 'manual' as const } : {}),
      ...(controller ? { signal: controller.signal } : {}),
    });
  } catch (err) {
    if (controller?.signal.aborted && endpoint.timeout) {
      throw new LlmError(
        504,
        `${sentence(endpoint.label)} timed out after ${Math.round(endpoint.timeout.ms / 1000)}s ` +
          `(${endpoint.timeout.envVar}).`,
        'timeout',
        { raisableTimeout: endpoint.timeout.ms < MAX_REQUEST_TIMEOUT_MS },
      );
    }
    throw new LlmError(
      502,
      `Network failure to ${endpoint.label}: ${redact(
        err instanceof Error ? err.message : 'unknown',
        endpoint.secrets,
      )}`,
      networkFailureClass(err),
    );
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (
    endpoint.refuseRedirects &&
    (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))
  ) {
    // The Location header is not repeated: it is the upstream's to disclose.
    throw new LlmError(
      502,
      `${sentence(endpoint.label)} answered with a redirect, which is not followed.` +
        (endpoint.redirectHint ? ` ${endpoint.redirectHint}` : ''),
      'not_configured',
    );
  }

  if (!res.ok) {
    const text = await res.text();
    throw new LlmError(
      res.status,
      `${sentence(endpoint.label)} ${res.status}: ${redact(text, endpoint.secrets).slice(0, 500)}`,
      classifyProviderFailure({ status: res.status, body: text.slice(0, 2000) }).class,
      { providerStatus: res.status },
    );
  }
  return res;
}

export async function completeChat(
  endpoint: ChatCompletionsEndpoint,
  req: LlmCompletionRequest,
): Promise<LlmCompletionResult> {
  const res = await post(endpoint, req, false);

  let json: ChatCompletionsResponse;
  try {
    json = (await res.json()) as ChatCompletionsResponse;
  } catch {
    throw new LlmError(
      502,
      `${sentence(endpoint.label)} returned a response that is not JSON.`,
      'unknown',
    );
  }
  if (json.error) {
    throw new LlmError(
      502,
      `${sentence(endpoint.label)}: ${redact(errorText(json.error.message), endpoint.secrets).slice(0, 500)}`,
      // OpenRouter answers 200 with the real status in error.code.
      classifyProviderFailure({
        status: typeof json.error.code === 'number' ? json.error.code : undefined,
        code: typeof json.error.code === 'string' ? json.error.code : undefined,
        type: json.error.type,
        message: typeof json.error.message === 'string' ? json.error.message : undefined,
      }).class,
      typeof json.error.code === 'number' ? { providerStatus: json.error.code } : undefined,
    );
  }
  const choice = json.choices?.[0];
  const text = choice?.message?.content?.trim();
  if (choice?.finish_reason === 'length') {
    throw new LlmError(
      502,
      'The coach response was cut off: the model hit its output token budget ' +
        `(reasoning models count their thinking against it). Raise ${endpoint.maxTokensEnvVar} or retry.`,
      'truncated',
    );
  }
  if (!text) {
    throw new LlmError(502, 'Empty response from the coach.', 'invalid_output', { rule: 'empty' });
  }
  return { text, modelUsed: json.model ?? endpoint.model };
}

export async function* streamChat(
  endpoint: ChatCompletionsEndpoint,
  req: LlmCompletionRequest,
): AsyncIterable<string> {
  const res = await post(endpoint, req, true);
  if (!res.body) {
    throw new LlmError(502, `${sentence(endpoint.label)} returned no response body.`, 'unknown');
  }

  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      const delta = extractChatCompletionsDelta(line);
      if (delta) yield delta;
    }
  }
  const tail = extractChatCompletionsDelta(buffer);
  if (tail) yield tail;
}
