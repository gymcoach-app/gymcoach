import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

// Issue #632: every scope enables a tool today, so the token API's refusal of
// a scope that enables none (a reserved scope) is exercised with a stubbed
// scope-to-tools map, in which sessions:write enables nothing again.
vi.mock('@/lib/mcp/server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mcp/server')>();
  return {
    ...actual,
    GYMCOACH_MCP_GRANTABLE_SCOPES: actual.GYMCOACH_MCP_GRANTABLE_SCOPES.filter(
      (scope) => scope !== 'sessions:write',
    ),
  };
});

import { POST as createToken } from '@/app/api/mcp-tokens/route';

function post(body: unknown): Request {
  return new Request('http://test.local/api/mcp-tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  mockUserId.mockReset();
});

describe('POST /api/mcp-tokens with a scope that enables no tool', () => {
  it('refuses the scope, alone or among others, and stores no token', async () => {
    const user = await db.user.create({
      data: { email: 'scopes-reserved@test.dev', passwordHash: 'x' },
    });
    mockUserId.mockResolvedValue(user.id);

    for (const scopes of [['sessions:write'], ['programs:write', 'sessions:write']]) {
      const res = await createToken(post({ name: 'Reserved', scopes }));
      expect(res.status, scopes.join('+')).toBe(400);
      expect(JSON.stringify(await res.json())).toContain('This scope cannot be granted yet.');
    }
    expect(await db.mcpAccessToken.count({ where: { userId: user.id } })).toBe(0);

    // A scope that enables a tool is still granted.
    const granted = await createToken(post({ name: 'Programs', scopes: ['programs:write'] }));
    expect(granted.status).toBe(201);
    expect(await db.mcpAccessToken.count({ where: { userId: user.id } })).toBe(1);
  });
});
