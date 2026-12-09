// ============================================================
// LLM provider abstraction
// ============================================================
// A minimal, provider-agnostic surface for Anthropic, OpenRouter, codex-lb,
// any OpenAI-compatible Chat Completions server, and the local demo provider. The active provider is selected at runtime
// from the LLM_PROVIDER env var (see ./index).

import type { LlmFailureClass } from './error-codes';

export interface LlmMessage {
  role: 'user' | 'assistant';
  content: string;
}

export interface LlmCompletionRequest {
  // Stable instructions. Providers that support prompt caching mark this as a
  // cache breakpoint.
  system: string;
  messages: LlmMessage[];
  maxTokens?: number;
  // Honored by providers that accept sampling params (OpenRouter and
  // openai-compatible). Ignored by the Anthropic provider: Claude Opus 4.7
  // rejects temperature/top_p/top_k.
  temperature?: number;
  // What the call is for, as request metadata (issue #611). Never sent to a
  // real provider: only the demo provider reads it, to pick its canned answer
  // without matching a sentence of the system prompt, which a rewording of
  // the prompt would silently break.
  task?: LlmTask;
}

// The calls the demo provider routes on an explicit marker. Others are still
// told apart by markers in their system prompt (lib/llm/demo.ts).
export type LlmTask = 'today-workout';

export interface LlmCompletionResult {
  text: string;
  modelUsed: string;
}

// What a throw site knows beyond the class. `providerStatus` is the HTTP
// status the provider really answered with (the `status` of an LlmError may be
// one the app picked, such as 504 for its own timeout). `field` and `rule`
// say which part of a structured answer failed validation.
export interface LlmErrorDetail {
  providerStatus?: number;
  field?: string;
  rule?: string;
  // Set only where the app's own header timer aborted the call and its
  // configured value is below the ceiling: the message may then name the
  // timeout variable to raise. Never sent to the client.
  raisableTimeout?: boolean;
}

// Carries the upstream HTTP-ish status and, when the throw site knows it, the
// failure class (see ./errors) and its detail. The message is for the server side only: it
// can hold an upstream body, so routes never send it to the client. They send
// the class message built by describeLlmFailure instead.
export class LlmError extends Error {
  constructor(
    public status: number,
    message: string,
    public failure?: LlmFailureClass,
    public detail?: LlmErrorDetail,
  ) {
    super(message);
    this.name = 'LlmError';
  }
}

export interface LlmProvider {
  readonly id: 'anthropic' | 'openrouter' | 'openai-compatible' | 'codex-lb' | 'demo';
  // Human-friendly name and the env var holding the key, used by the UI to
  // tell the user what to configure when no key is present.
  readonly label: string;
  readonly apiKeyEnvVar: string;
  readonly model: string;
  isConfigured(): boolean;
  complete(req: LlmCompletionRequest): Promise<LlmCompletionResult>;
  // Streams text deltas as they arrive. Same request shape as complete().
  stream(req: LlmCompletionRequest): AsyncIterable<string>;
}
