import {
  completeChat,
  DEFAULT_CHAT_MAX_TOKENS,
  streamChat,
  type ChatCompletionsEndpoint,
} from './chat-completions';
import { resolveRequestTimeoutMs } from './timeout';
import {
  LlmError,
  type LlmCompletionRequest,
  type LlmCompletionResult,
  type LlmProvider,
} from './types';

// Generic OpenAI Chat Completions provider with a configurable base URL
// (LLM_PROVIDER=openai-compatible): a local model server (Ollama, LM Studio,
// vLLM, llama.cpp server) or any other Chat Completions gateway. Training and
// health data then go only to the host the self-hoster names.

export type BaseUrlCheck = { ok: true; url: string } | { ok: false; reason: string };

// Validates OPENAI_COMPATIBLE_BASE_URL and returns it without trailing
// slashes. The reason never repeats the value: a rejected URL may hold
// credentials, and the reason ends up in a user-facing error.
export function validateOpenAiCompatibleBaseUrl(value: string | undefined): BaseUrlCheck {
  const raw = value?.trim() ?? '';
  if (!raw) return { ok: false, reason: 'OPENAI_COMPATIBLE_BASE_URL is not configured.' };

  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return {
      ok: false,
      reason: 'OPENAI_COMPATIBLE_BASE_URL is not a valid URL. Use the form http://host:port/v1.',
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { ok: false, reason: 'OPENAI_COMPATIBLE_BASE_URL must start with http:// or https://.' };
  }
  if (parsed.username || parsed.password) {
    return {
      ok: false,
      reason:
        'OPENAI_COMPATIBLE_BASE_URL must not contain credentials. ' +
        'Put the key in OPENAI_COMPATIBLE_API_KEY instead.',
    };
  }
  if (parsed.search || parsed.hash) {
    return {
      ok: false,
      reason: 'OPENAI_COMPATIBLE_BASE_URL must not contain a query string or a fragment.',
    };
  }
  return { ok: true, url: `${parsed.origin}${parsed.pathname.replace(/\/+$/, '')}` };
}

// Below this a reply cannot hold a debrief or a program, so a smaller value is
// treated as a typo and ignored.
export const OPENAI_COMPATIBLE_MIN_MAX_TOKENS = 256;

// OPENAI_COMPATIBLE_MAX_TOKENS sets the output budget of every call exactly,
// up or down. Unlike OpenRouter's floor it can lower the budget: a local
// server has a fixed context window, vLLM answers 400 when the prompt plus
// max_tokens exceed it, and others truncate the prompt. A reasoning model
// needs it raised instead. Unset or invalid: the caller's own budget.
export function resolveOpenAiCompatibleMaxTokens(requested: number | undefined): number {
  const raw = process.env.OPENAI_COMPATIBLE_MAX_TOKENS?.trim() ?? '';
  const exact = /^\d+$/.test(raw) ? Number.parseInt(raw, 10) : Number.NaN;
  if (Number.isSafeInteger(exact) && exact >= OPENAI_COMPATIBLE_MIN_MAX_TOKENS) return exact;
  return requested ?? DEFAULT_CHAT_MAX_TOKENS;
}

// Default wait for the response headers. The provider had no timer of its
// own before issue #601, so Node's fetch cut a call at 300 seconds; the
// default keeps that. OPENAI_COMPATIBLE_TIMEOUT_MS lowers it.
export const OPENAI_COMPATIBLE_DEFAULT_TIMEOUT_MS = 300_000;

// A refused setting is logged once per reason per process, so the operator
// finds the cause in the server log without it repeating on every page
// render. The reason never holds the URL value or the key.
const loggedReasons = new Set<string>();
function logOnce(reason: string): void {
  if (loggedReasons.has(reason)) return;
  loggedReasons.add(reason);
  console.error(`[llm] openai-compatible provider is not usable: ${reason}`);
}

// Test hook: forget what was logged.
export function resetOpenAiCompatibleLogForTests(): void {
  loggedReasons.clear();
}

export class OpenAiCompatibleProvider implements LlmProvider {
  readonly id = 'openai-compatible' as const;
  readonly label = 'OpenAI-compatible endpoint';
  readonly model: string;
  // The variable the UI tells the user to set: whichever required one is
  // missing or invalid (the key is optional, local servers often need none).
  readonly apiKeyEnvVar: string;
  private readonly apiKey: string | undefined;
  private readonly baseUrl: BaseUrlCheck;
  readonly timeoutMs: number;

  constructor() {
    // Checked once per provider instance, before any request is built: a bad
    // base URL fails with a clear message instead of a fetch to a wrong host.
    this.baseUrl = validateOpenAiCompatibleBaseUrl(process.env.OPENAI_COMPATIBLE_BASE_URL);
    this.model = process.env.OPENAI_COMPATIBLE_MODEL?.trim() ?? '';
    this.apiKey = process.env.OPENAI_COMPATIBLE_API_KEY?.trim() || undefined;
    this.timeoutMs = resolveRequestTimeoutMs(
      'OPENAI_COMPATIBLE_TIMEOUT_MS',
      process.env.OPENAI_COMPATIBLE_TIMEOUT_MS,
      OPENAI_COMPATIBLE_DEFAULT_TIMEOUT_MS,
    );
    this.apiKeyEnvVar =
      this.baseUrl.ok && !this.model ? 'OPENAI_COMPATIBLE_MODEL' : 'OPENAI_COMPATIBLE_BASE_URL';
    if (!this.baseUrl.ok) logOnce(this.baseUrl.reason);
    else if (!this.model) logOnce('OPENAI_COMPATIBLE_MODEL is not configured.');
  }

  isConfigured(): boolean {
    return this.baseUrl.ok && !!this.model;
  }

  private endpoint(): ChatCompletionsEndpoint {
    if (!this.baseUrl.ok) throw new LlmError(503, this.baseUrl.reason, 'not_configured');
    if (!this.model) {
      throw new LlmError(503, 'OPENAI_COMPATIBLE_MODEL is not configured.', 'not_configured');
    }
    return {
      label: 'the model server',
      url: `${this.baseUrl.url}/chat/completions`,
      model: this.model,
      // No Authorization header without a key, and no attribution headers.
      headers: this.apiKey ? { Authorization: `Bearer ${this.apiKey}` } : {},
      resolveMaxTokens: resolveOpenAiCompatibleMaxTokens,
      maxTokensEnvVar: 'OPENAI_COMPATIBLE_MAX_TOKENS',
      secrets: [this.apiKey],
      refuseRedirects: true,
      redirectHint: 'Set OPENAI_COMPATIBLE_BASE_URL to the final address of the server.',
      timeout: { ms: this.timeoutMs, envVar: 'OPENAI_COMPATIBLE_TIMEOUT_MS' },
    };
  }

  async complete(req: LlmCompletionRequest): Promise<LlmCompletionResult> {
    return completeChat(this.endpoint(), req);
  }

  async *stream(req: LlmCompletionRequest): AsyncIterable<string> {
    yield* streamChat(this.endpoint(), req);
  }
}
