// Request timeouts of the providers whose HTTP client the app runs itself
// (codex-lb, openai-compatible), configurable per provider (issue #601): a
// local model can need more than two minutes for a whole program.
//
// The timer bounds the wait for the response headers only. A non-streamed
// answer sends its headers after the whole generation, so the value must
// cover one; a streamed answer sends them at once, and the stream itself is
// not capped.

// Floor of an accepted value. Below it the value is almost surely seconds
// typed as milliseconds ("120"), which would fail every call.
export const MIN_REQUEST_TIMEOUT_MS = 1_000;

// Ceiling of an accepted value: Node's built-in fetch gives up waiting for
// response headers after 300 seconds on its own (undici's headersTimeout), so
// a larger value would promise a wait that never happens.
export const MAX_REQUEST_TIMEOUT_MS = 300_000;

const warned = new Set<string>();

// Parses the value of `variable`, which the caller reads itself from the
// environment with a literal property access, so lib/selfhost-compose.test.ts
// sees which variables the code reads. Unset or empty: `fallback`. Anything
// that is not a whole number of milliseconds between the bounds also gives
// `fallback`, with one warning per variable per process, never a crash.
export function resolveRequestTimeoutMs(
  variable: string,
  value: string | undefined,
  fallback: number,
): number {
  const raw = value?.trim() ?? '';
  if (!raw) return fallback;
  const ms = /^\d+$/.test(raw) ? Number(raw) : Number.NaN;
  if (Number.isSafeInteger(ms) && ms >= MIN_REQUEST_TIMEOUT_MS && ms <= MAX_REQUEST_TIMEOUT_MS) {
    return ms;
  }
  if (!warned.has(variable)) {
    warned.add(variable);
    // The value is not repeated: it is a number or a typo, but the log line
    // stays the same shape whatever was typed.
    console.warn(
      `[llm] ${variable} must be a whole number of milliseconds between ` +
        `${MIN_REQUEST_TIMEOUT_MS} and ${MAX_REQUEST_TIMEOUT_MS}; using the default ${fallback}.`,
    );
  }
  return fallback;
}

// Test hook: forget which variables were warned about.
export function resetRequestTimeoutWarningsForTests(): void {
  warned.clear();
}
