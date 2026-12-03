// Stable codes for a failed AI provider call. This file has no imports so a
// client component can use it without pulling a provider SDK into its bundle.
//
// The API returns the code next to the English `error` text; the UI maps it to
// a translated message (see lib/ai-error-message.ts).

export const LLM_FAILURE_CLASSES = [
  // The provider rejected the key (401/403).
  'invalid_key',
  // Rate limit or no credits left (429, 402, "credit balance too low").
  'quota',
  // The provider rejected the request: unknown model, bad request
  // (400/404/422). The upstream status travels with it.
  'model',
  // The provider answered, but the answer could not be used: empty, not JSON,
  // or structured output that failed validation (with the field and the rule).
  'invalid_output',
  // The provider is down or overloaded (5xx, 529).
  'outage',
  // No answer in time (our own timeout, or a 408/504 from upstream).
  'timeout',
  // The provider could not be reached at all (refused, DNS, reset).
  'connection',
  // The answer hit the output token budget.
  'truncated',
  // A required setting is missing or refused before any request is sent.
  'not_configured',
  'unknown',
] as const;

export type LlmFailureClass = (typeof LLM_FAILURE_CLASSES)[number];

export const AI_ERROR_CODES = {
  invalid_key: 'ai_invalid_key',
  quota: 'ai_quota',
  model: 'ai_model',
  invalid_output: 'ai_invalid_output',
  outage: 'ai_outage',
  timeout: 'ai_timeout',
  connection: 'ai_connection',
  truncated: 'ai_truncated',
  not_configured: 'ai_not_configured',
  unknown: 'ai_unknown',
} as const satisfies Record<LlmFailureClass, string>;

export type AiErrorCode = (typeof AI_ERROR_CODES)[LlmFailureClass];

// Key of the translated message under `common.aiErrors`.
export const AI_ERROR_MESSAGE_KEYS = {
  ai_invalid_key: 'invalidKey',
  ai_quota: 'quota',
  ai_model: 'model',
  ai_invalid_output: 'invalidOutput',
  ai_outage: 'outage',
  ai_timeout: 'timeout',
  ai_connection: 'connection',
  ai_truncated: 'truncated',
  ai_not_configured: 'notConfigured',
  ai_unknown: 'unknown',
} as const satisfies Record<AiErrorCode, string>;

// Codes with a second message that names an environment variable, used only
// when the provider has one (the timeout of codex-lb and openai-compatible:
// "raise CODEX_LB_TIMEOUT_MS"). Without one the plain message is shown.
export const AI_ERROR_OPTIONAL_VARIABLE_KEYS = {
  ai_timeout: 'timeoutWithVariable',
} as const satisfies Partial<Record<AiErrorCode, string>>;

// Message of an `ai_timeout` that carries a providerStatus (408/504): a
// gateway, a proxy or the provider gave up, not the app's own timer.
export const AI_ERROR_TIMEOUT_UPSTREAM_KEY = 'timeoutUpstream';

export type AiErrorMessageKey =
  | (typeof AI_ERROR_MESSAGE_KEYS)[AiErrorCode]
  | (typeof AI_ERROR_OPTIONAL_VARIABLE_KEYS)[keyof typeof AI_ERROR_OPTIONAL_VARIABLE_KEYS]
  | typeof AI_ERROR_TIMEOUT_UPSTREAM_KEY;

// Keys of the detail sentences appended to a message: the upstream HTTP status
// of a rejected request, and the field and rule of an invalid answer.
export type AiErrorDetailKey = 'detailStatus' | 'detailField' | 'detailRule';

export function hasOptionalVariable(
  code: AiErrorCode,
): code is keyof typeof AI_ERROR_OPTIONAL_VARIABLE_KEYS {
  return Object.hasOwn(AI_ERROR_OPTIONAL_VARIABLE_KEYS, code);
}

// Codes whose message names an environment variable.
export const AI_ERROR_CODES_WITH_VARIABLE: ReadonlySet<AiErrorCode> = new Set<AiErrorCode>([
  'ai_invalid_key',
  'ai_model',
  'ai_truncated',
  'ai_not_configured',
]);

export function isAiErrorCode(value: unknown): value is AiErrorCode {
  return typeof value === 'string' && Object.hasOwn(AI_ERROR_MESSAGE_KEYS, value);
}

// An environment variable NAME (never a value): upper-case letters, digits and
// underscores only, so nothing else can ride along in that field.
export function isEnvVarName(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z][A-Z0-9_]{1,63}$/.test(value);
}

// The upstream HTTP status of a rejected request, as sent to the client.
export function isProviderStatus(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= 100 && value <= 599;
}

// Path of the field that failed validation, for example
// "workouts.0.exercises.2.restSec": schema keys and array indexes only, so no
// free text from the model can ride along.
export function isOutputField(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Za-z0-9_]{1,40}(\.[A-Za-z0-9_]{1,40}){0,9}$/.test(value);
}

// Rule a field broke, for example "max:600", "min:1", "type:number",
// "required", "enum", "no_json", "invalid_json".
export function isOutputRule(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z_]{1,30}(:[A-Za-z0-9_.-]{1,30})?$/.test(value);
}

// In-band marker for a failure after a text stream has started (the status
// line is already sent by then): "\n\n[error:<code>] <English message>" or
// "\n\n[error:<code>:<VARIABLE>] <English message>" at the very end.
export function formatStreamError(
  code: AiErrorCode,
  variable: string | null,
  message: string,
): string {
  return `\n\n[error:${code}${variable ? `:${variable}` : ''}] ${message}`;
}

const STREAM_ERROR_RE = /\n\n\[error:([a-z_]+)(?::([A-Z][A-Z0-9_]{1,63}))?\] [^\n]*$/;

export interface StreamError {
  // Text before the marker.
  text: string;
  code: AiErrorCode;
  variable: string | null;
}

export function parseStreamError(content: string): StreamError | null {
  const match = STREAM_ERROR_RE.exec(content);
  const code = match?.[1];
  if (!match || !isAiErrorCode(code)) return null;
  return { text: content.slice(0, match.index), code, variable: match[2] ?? null };
}
