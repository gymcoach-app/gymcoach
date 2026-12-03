import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CodexLbProvider, extractCodexLbDelta, extractCodexLbText } from './codex-lb';
import { resetRequestTimeoutWarningsForTests } from './timeout';
import { LlmError } from './types';

const ENV_KEYS = [
  'CODEX_LB_API_KEY',
  'CODEX_LB_BASE_URL',
  'CODEX_LB_MODEL',
  'CODEX_LB_TIMEOUT_MS',
] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
  for (const key of ENV_KEYS) delete process.env[key];
});

afterEach(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  resetRequestTimeoutWarningsForTests();
});

// A fetch that never resolves on its own and only rejects when the provider's
// timeout fires its abort signal.
function hangingFetch() {
  return vi.fn(
    (_url: string, init: RequestInit) =>
      new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () =>
          reject(new DOMException('This operation was aborted', 'AbortError')),
        );
      }),
  );
}

// Advances fake time until just before and then just after `ms`, and returns
// whether the call had settled at each point.
async function settledAround(pending: Promise<unknown>, ms: number): Promise<[boolean, boolean]> {
  let settled = false;
  pending.then(
    () => (settled = true),
    () => (settled = true),
  );
  await vi.advanceTimersByTimeAsync(ms - 1);
  const before = settled;
  await vi.advanceTimersByTimeAsync(1);
  return [before, settled];
}

describe('CodexLbProvider', () => {
  it('reports not configured and throws 503 without a key', async () => {
    const provider = new CodexLbProvider();
    expect(provider.isConfigured()).toBe(false);
    await expect(
      provider.complete({ system: 'S', messages: [{ role: 'user', content: 'hi' }] }),
    ).rejects.toMatchObject({ status: 503 });
  });

  it('uses configurable endpoint and parses Responses API output', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    process.env.CODEX_LB_BASE_URL = 'http://codex-lb.test/v1/';
    process.env.CODEX_LB_MODEL = 'gpt-test';
    const fetchMock = vi.fn(
      async (_url: string, _init: RequestInit) =>
        new Response(
          JSON.stringify({
            model: 'gpt-test',
            output: [{ content: [{ type: 'output_text', text: '  Hello coach  ' }] }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const provider = new CodexLbProvider();
    const result = await provider.complete({
      system: 'SYSTEM',
      messages: [{ role: 'user', content: 'payload' }],
      maxTokens: 1234,
      temperature: 0.4,
    });

    expect(result).toEqual({ text: 'Hello coach', modelUsed: 'gpt-test' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://codex-lb.test/v1/responses');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer test-key');
    const body = JSON.parse(init?.body as string);
    expect(body).toEqual({
      model: 'gpt-test',
      instructions: 'SYSTEM',
      input: [{ type: 'message', role: 'user', content: 'payload' }],
      max_output_tokens: 1234,
      stream: false,
    });
  });

  it('maps an upstream HTTP error to LlmError', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response('quota exhausted', { status: 429 })),
    );

    await expect(
      new CodexLbProvider().complete({
        system: 'S',
        messages: [{ role: 'user', content: 'x' }],
      }),
    ).rejects.toMatchObject({ status: 429 });
  });

  it('aborts a hung upstream after the timeout and maps it to a 504', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    vi.useFakeTimers();
    try {
      // A fetch that never resolves on its own and only rejects when the
      // provider's timeout fires its abort signal.
      const fetchMock = vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init.signal?.addEventListener('abort', () =>
              reject(new DOMException('This operation was aborted', 'AbortError')),
            );
          }),
      );
      vi.stubGlobal('fetch', fetchMock);

      const pending = new CodexLbProvider().complete({
        system: 'S',
        messages: [{ role: 'user', content: 'x' }],
      });
      const assertion = expect(pending).rejects.toMatchObject({ status: 504 });
      await vi.advanceTimersByTimeAsync(120_000);
      await assertion;
      expect((fetchMock.mock.calls[0]![1] as RequestInit).signal).toBeInstanceOf(AbortSignal);
    } finally {
      vi.useRealTimers();
    }
  });

  it('sends every history item with its explicit message type (issue #601)', async () => {
    // llama.cpp answers 400 "Cannot determine type of 'item'" for an assistant
    // item without `type`, so the user and assistant turns both carry it.
    process.env.CODEX_LB_API_KEY = 'test-key';
    const fetchMock = vi.fn(async (_url: string, _init: RequestInit) =>
      Response.json({ output_text: 'ok' }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const messages = [
      { role: 'user' as const, content: 'first question' },
      { role: 'assistant' as const, content: 'first answer' },
      { role: 'user' as const, content: 'follow-up' },
    ];
    const provider = new CodexLbProvider();
    await provider.complete({ system: 'S', messages });
    const streamFetch = vi.fn(async (_url: string, _init: RequestInit) => new Response('data: [DONE]\n'));
    vi.stubGlobal('fetch', streamFetch);
    for await (const chunk of provider.stream({ system: 'S', messages })) void chunk;

    for (const call of [fetchMock.mock.calls[0]!, streamFetch.mock.calls[0]!]) {
      const body = JSON.parse(call[1].body as string);
      expect(body.input).toEqual([
        { type: 'message', role: 'user', content: 'first question' },
        { type: 'message', role: 'assistant', content: 'first answer' },
        { type: 'message', role: 'user', content: 'follow-up' },
      ]);
    }
  });

  it('waits CODEX_LB_TIMEOUT_MS when it is set (issue #601)', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    process.env.CODEX_LB_TIMEOUT_MS = '300000';
    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', hangingFetch());
      const provider = new CodexLbProvider();
      expect(provider.timeoutMs).toBe(300_000);
      const pending = provider.complete({ system: 'S', messages: [{ role: 'user', content: 'x' }] });
      // At the 300 s ceiling: nothing left to raise, so no variable is named.
      const assertion = expect(pending).rejects.toMatchObject({
        status: 504,
        failure: 'timeout',
        detail: { raisableTimeout: false },
      });
      // Still waiting past the old hard-coded 120 s, aborted at 300 s.
      expect(await settledAround(pending, 300_000)).toEqual([false, true]);
      await assertion;
      await expect(pending).rejects.toThrow('CODEX_LB_TIMEOUT_MS');
    } finally {
      vi.useRealTimers();
    }
  });

  it('keeps the 120 s default, with one warning, for an invalid CODEX_LB_TIMEOUT_MS', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const value of ['abc', '0', '-5', '120', '1e6', '900000', '12.5']) {
      process.env.CODEX_LB_TIMEOUT_MS = value;
      expect(new CodexLbProvider().timeoutMs, value).toBe(120_000);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0]![0])).toContain('CODEX_LB_TIMEOUT_MS');

    vi.useFakeTimers();
    try {
      vi.stubGlobal('fetch', hangingFetch());
      const pending = new CodexLbProvider().complete({
        system: 'S',
        messages: [{ role: 'user', content: 'x' }],
      });
      const assertion = expect(pending).rejects.toMatchObject({
        status: 504,
        detail: { raisableTimeout: true },
      });
      expect(await settledAround(pending, 120_000)).toEqual([false, true]);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('throws on an empty successful response', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response(JSON.stringify({ output: [] }), { status: 200 })),
    );

    await expect(
      new CodexLbProvider().complete({
        system: 'S',
        messages: [{ role: 'user', content: 'x' }],
      }),
    ).rejects.toBeInstanceOf(LlmError);
  });

  it('tags a rejected request with the provider status and an empty answer as invalid output', async () => {
    process.env.CODEX_LB_API_KEY = 'test-key';
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => new Response("Cannot determine type of 'item'", { status: 400 })),
    );
    const request = { system: 'S', messages: [{ role: 'user' as const, content: 'x' }] };
    await expect(new CodexLbProvider().complete(request)).rejects.toMatchObject({
      failure: 'model',
      detail: { providerStatus: 400 },
    });

    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ output: [] })));
    await expect(new CodexLbProvider().complete(request)).rejects.toMatchObject({
      failure: 'invalid_output',
      detail: { rule: 'empty' },
    });
  });
});

describe('Responses API parsing', () => {
  it('extracts top-level and nested text', () => {
    expect(extractCodexLbText({ output_text: ' direct ' })).toBe('direct');
    expect(
      extractCodexLbText({
        output: [
          { content: [{ type: 'reasoning', text: 'hidden' }] },
          { content: [{ type: 'output_text', text: 'visible' }] },
        ],
      }),
    ).toBe('visible');
  });

  it('extracts streaming text deltas and ignores other events', () => {
    expect(extractCodexLbDelta('data: {"type":"response.output_text.delta","delta":"hello"}')).toBe(
      'hello',
    );
    expect(extractCodexLbDelta('data: {"type":"response.completed"}')).toBeNull();
    expect(extractCodexLbDelta('data: [DONE]')).toBeNull();
  });
});
