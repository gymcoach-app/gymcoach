// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import { resetRateLimits } from '@/lib/rate-limit';
import {
  MCP_LOG_SESSION_DAILY_LIMIT,
  MCP_LOG_SESSION_DAILY_WINDOW_MS,
  MCP_LOG_SESSION_MAX_SETS,
  MCP_LOG_SESSION_RATE_LIMIT,
  MCP_LOG_SESSION_RATE_WINDOW_MS,
  MCP_LOG_SESSION_USER_DAILY_LIMIT,
  MCP_MAX_BODY_BYTES,
  MCP_WRITE_RATE_LIMIT,
  MCP_WRITE_RATE_WINDOW_MS,
  consumeMcpLogSessionQuota,
  consumeMcpLogSessionUserQuota,
  consumeMcpWriteQuota,
  readMcpBody,
} from './limits';

beforeEach(() => resetRateLimits());

function streamRequest(stream: ReadableStream<Uint8Array>, headers?: HeadersInit): Request {
  return new Request('http://test.local/mcp', {
    method: 'POST',
    headers,
    body: stream,
    duplex: 'half',
  } as RequestInit & { duplex: 'half' });
}

// A body streamed in chunks with no Content-Length, as a chunked upload would be.
function chunkedRequest(chunks: number[], headers?: HeadersInit): Request {
  return streamRequest(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (const size of chunks) controller.enqueue(new Uint8Array(size));
        controller.close();
      },
    }),
    headers,
  );
}

describe('readMcpBody', () => {
  it('returns the body bytes when it fits', async () => {
    const req = new Request('http://test.local/mcp', { method: 'POST', body: '{"a":1}' });
    const read = await readMcpBody(req, 100);
    expect(read.ok && new TextDecoder().decode(read.body)).toBe('{"a":1}');
  });

  it('accepts a body of exactly the cap', async () => {
    const read = await readMcpBody(chunkedRequest([60, 40]), 100);
    expect(read.ok && read.body.byteLength).toBe(100);
  });

  it('refuses a declared Content-Length above the cap without reading the body', async () => {
    let pulled = false;
    const req = streamRequest(
      // highWaterMark 0: pull runs only when someone reads.
      new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            pulled = true;
            controller.close();
          },
        },
        { highWaterMark: 0 },
      ),
      { 'content-length': String(MCP_MAX_BODY_BYTES + 1) },
    );
    expect(await readMcpBody(req, MCP_MAX_BODY_BYTES)).toEqual({ ok: false, status: 413 });
    expect(pulled).toBe(false);
  });

  it('counts streamed bytes when there is no Content-Length', async () => {
    const req = chunkedRequest([60, 60]);
    expect(req.headers.get('content-length')).toBeNull();
    expect(await readMcpBody(req, 100)).toEqual({ ok: false, status: 413 });
  });

  it('counts streamed bytes when the Content-Length understates the body', async () => {
    const req = chunkedRequest([150], { 'content-length': '10' });
    expect(await readMcpBody(req, 100)).toEqual({ ok: false, status: 413 });
  });

  it('answers 400 when the body stream fails mid-read', async () => {
    let sent = false;
    const req = streamRequest(
      new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent) {
            controller.error(new Error('client aborted'));
            return;
          }
          sent = true;
          controller.enqueue(new Uint8Array(10));
        },
      }),
    );
    expect(await readMcpBody(req, 100)).toEqual({ ok: false, status: 400 });
  });

  it('caps at 8 MiB, which leaves room for the largest equipment image the schema accepts', () => {
    expect(MCP_MAX_BODY_BYTES).toBe(8 * 1024 * 1024);
    // set_gym_equipment_image allows 7,100,000 base64 characters.
    expect(MCP_MAX_BODY_BYTES).toBeGreaterThan(7_100_000 + 512 * 1024);
  });
});

describe('consumeMcpWriteQuota', () => {
  it('allows the limit within a window and refuses the next call with a retry hint', () => {
    const now = 1_000_000;
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) {
      expect(() => consumeMcpWriteQuota('token-a', now)).not.toThrow();
    }
    expect(() => consumeMcpWriteQuota('token-a', now)).toThrow(
      'Too many write calls for this GymCoach MCP token. Retry in 60s.',
    );
  });

  it('keeps a separate window per token', () => {
    const now = 1_000_000;
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) consumeMcpWriteQuota('token-a', now);
    expect(() => consumeMcpWriteQuota('token-b', now)).not.toThrow();
  });

  it('allows writes again once the window has passed', () => {
    const now = 1_000_000;
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) consumeMcpWriteQuota('token-a', now);
    expect(() => consumeMcpWriteQuota('token-a', now + MCP_WRITE_RATE_WINDOW_MS)).not.toThrow();
  });
});

// Issue #632: log_session has its own, tighter budget, per minute and per day.
describe('consumeMcpLogSessionQuota', () => {
  it('is far tighter than the shared write budget, per minute and per day', () => {
    expect(MCP_LOG_SESSION_RATE_LIMIT).toBeLessThan(MCP_WRITE_RATE_LIMIT);
    // A leaked token writes at most this many sets a day through log_session.
    expect(MCP_LOG_SESSION_DAILY_LIMIT * MCP_LOG_SESSION_MAX_SETS).toBeLessThanOrEqual(10_000);
  });

  it('refuses the call past the minute limit with a retry hint', () => {
    const now = 1_000_000;
    for (let i = 0; i < MCP_LOG_SESSION_RATE_LIMIT; i++) {
      expect(() => consumeMcpLogSessionQuota('token-a', now)).not.toThrow();
    }
    expect(() => consumeMcpLogSessionQuota('token-a', now)).toThrow(
      `Too many log_session calls for this GymCoach MCP token (at most ${MCP_LOG_SESSION_RATE_LIMIT} per minute). Retry in 60s.`,
    );
    expect(() => consumeMcpLogSessionQuota('token-b', now)).not.toThrow();
  });

  it('refuses the call past the day limit even when each minute stays under its own', () => {
    let now = 1_000_000;
    for (let i = 0; i < MCP_LOG_SESSION_DAILY_LIMIT; i++) {
      if (i > 0 && i % MCP_LOG_SESSION_RATE_LIMIT === 0) now += MCP_LOG_SESSION_RATE_WINDOW_MS;
      expect(() => consumeMcpLogSessionQuota('token-a', now)).not.toThrow();
    }
    now += MCP_LOG_SESSION_RATE_WINDOW_MS;
    expect(() => consumeMcpLogSessionQuota('token-a', now)).toThrow(
      new RegExp(`at most ${MCP_LOG_SESSION_DAILY_LIMIT} per day`),
    );
    expect(() =>
      consumeMcpLogSessionQuota('token-a', 1_000_000 + MCP_LOG_SESSION_DAILY_WINDOW_MS),
    ).not.toThrow();
  });

  it('does not spend the day budget on a call the minute limit refuses', () => {
    const now = 1_000_000;
    for (let i = 0; i < MCP_LOG_SESSION_RATE_LIMIT; i++) consumeMcpLogSessionQuota('token-a', now);
    for (let i = 0; i < 100; i++) {
      expect(() => consumeMcpLogSessionQuota('token-a', now)).toThrow(/per minute/);
    }
    // The day still holds every call but the first minute's.
    let later = now;
    for (let i = MCP_LOG_SESSION_RATE_LIMIT; i < MCP_LOG_SESSION_DAILY_LIMIT; i++) {
      if (i % MCP_LOG_SESSION_RATE_LIMIT === 0) later += MCP_LOG_SESSION_RATE_WINDOW_MS;
      expect(() => consumeMcpLogSessionQuota('token-a', later)).not.toThrow();
    }
  });
});

// Issue #636: the day budget also holds per account, so a user with many
// sessions:write tokens does not get one day budget per token.
describe('consumeMcpLogSessionUserQuota', () => {
  it('keeps an account under 10,000 logged sets a day, above one token day', () => {
    expect(MCP_LOG_SESSION_USER_DAILY_LIMIT).toBeGreaterThanOrEqual(MCP_LOG_SESSION_DAILY_LIMIT);
    expect(MCP_LOG_SESSION_USER_DAILY_LIMIT * MCP_LOG_SESSION_MAX_SETS).toBeLessThanOrEqual(10_000);
  });

  it('refuses the account past its day limit, whatever token the calls came from', () => {
    let now = 1_000_000;
    for (let i = 0; i < MCP_LOG_SESSION_USER_DAILY_LIMIT; i++) {
      // A new token every few calls: each stays far under its own budgets.
      const token = `token-${Math.floor(i / 5)}`;
      if (i > 0 && i % MCP_LOG_SESSION_RATE_LIMIT === 0) now += MCP_LOG_SESSION_RATE_WINDOW_MS;
      expect(() => consumeMcpLogSessionQuota(token, now)).not.toThrow();
      expect(() => consumeMcpLogSessionUserQuota('user-a', now)).not.toThrow();
    }
    expect(() => consumeMcpLogSessionQuota('token-fresh', now)).not.toThrow();
    expect(() => consumeMcpLogSessionUserQuota('user-a', now)).toThrow(
      new RegExp(
        `GymCoach account \\(at most ${MCP_LOG_SESSION_USER_DAILY_LIMIT} per day, all MCP connections together\\)`,
      ),
    );
    // Another account has its own day; the window renews after a day.
    expect(() => consumeMcpLogSessionUserQuota('user-b', now)).not.toThrow();
    expect(() =>
      consumeMcpLogSessionUserQuota('user-a', 1_000_000 + MCP_LOG_SESSION_DAILY_WINDOW_MS),
    ).not.toThrow();
  });
});
