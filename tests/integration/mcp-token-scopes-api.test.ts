import { readFileSync } from 'node:fs';
import path from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

import { GET as listTokens, POST as createToken } from '@/app/api/mcp-tokens/route';
import { GET as health } from '@/app/mcp/health/route';
import { authenticateMcpRequest, generateMcpToken, hashMcpToken } from '@/lib/mcp/auth';
import { MCP_TOKEN_CREATE_LIMIT } from '@/lib/mcp/limits';
import { MCP_SCOPES } from '@/lib/mcp/scopes';
import { GYMCOACH_MCP_GRANTABLE_SCOPES } from '@/lib/mcp/server';

// Issue #331, token scopes: the token API validates the scope set, the stored
// scopes (not the deprecated canWrite flag) are what a request is authorized
// with, and the migration backfill gives old write tokens what they had.

function post(body: unknown): Request {
  return new Request('http://test.local/api/mcp-tokens', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function makeUser(email: string) {
  return db.user.create({ data: { email, passwordHash: 'x' } });
}

// A token row written the way a given version of the app would have.
async function storeToken(
  userId: string,
  data: { canWrite?: boolean; scopes?: string[]; revokedAt?: Date },
) {
  const token = generateMcpToken();
  const row = await db.mcpAccessToken.create({
    data: {
      userId,
      name: 'stored',
      tokenHash: hashMcpToken(token),
      tokenPrefix: 'gmc_test...',
      ...data,
    },
  });
  return { token, id: row.id };
}

const bearer = (token: string) =>
  new Request('http://test.local/mcp', { headers: { authorization: `Bearer ${token}` } });

beforeEach(() => {
  mockUserId.mockReset();
});

// Issue #636: creating connections is rate-limited per user, before any
// database work, on top of the cap of ten active ones.
describe('POST /api/mcp-tokens rate limit', () => {
  it('refuses a creation past the hourly limit, even when old tokens were revoked', async () => {
    const user = await makeUser('scopes-create-limit@test.dev');
    const other = await makeUser('scopes-create-limit-other@test.dev');
    mockUserId.mockResolvedValue(user.id);
    for (let i = 0; i < MCP_TOKEN_CREATE_LIMIT; i++) {
      const res = await createToken(post({ name: `Agent ${i}` }));
      expect(res.status, `creation ${i}`).toBe(201);
      // Revoked at once, so the cap of active tokens never answers first.
      await db.mcpAccessToken.updateMany({
        where: { userId: user.id, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }
    const refused = await createToken(post({ name: 'One too many' }));
    expect(refused.status).toBe(429);
    expect((await refused.json()).error).toMatch(/Too many new MCP connections/);
    expect(await db.mcpAccessToken.count({ where: { userId: user.id } })).toBe(
      MCP_TOKEN_CREATE_LIMIT,
    );

    // Another user has their own budget.
    mockUserId.mockResolvedValue(other.id);
    expect((await createToken(post({ name: 'Mine' }))).status).toBe(201);
  });
});

describe('POST /api/mcp-tokens scopes', () => {
  it('creates a read-only token when no scope is asked for', async () => {
    const user = await makeUser('scopes-default@test.dev');
    mockUserId.mockResolvedValue(user.id);

    const res = await createToken(post({ name: 'Reader' }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: Record<string, unknown> };
    expect(body.token.scopes).toEqual([]);
    // The deprecated flag is no longer part of the API.
    expect(body.token).not.toHaveProperty('canWrite');

    const row = await db.mcpAccessToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.scopes).toEqual([]);
    expect(row.canWrite).toBe(false);
  });

  it('stores exactly the requested scopes, in canonical order', async () => {
    const user = await makeUser('scopes-some@test.dev');
    mockUserId.mockResolvedValue(user.id);

    const res = await createToken(
      post({ name: 'Equipment and programs', scopes: ['equipment:write', 'programs:write'] }),
    );
    expect(res.status).toBe(201);
    const body = (await res.json()) as { token: { scopes: string[] } };
    expect(body.token.scopes).toEqual(['programs:write', 'equipment:write']);

    const row = await db.mcpAccessToken.findFirstOrThrow({ where: { userId: user.id } });
    expect(row.scopes).toEqual(['programs:write', 'equipment:write']);
    // Not every scope the old flag stood for: a rollback must not widen it.
    expect(row.canWrite).toBe(false);
  });

  it('keeps the deprecated flag true only for a token holding every pre-scope write', async () => {
    const user = await makeUser('scopes-legacy-flag@test.dev');
    mockUserId.mockResolvedValue(user.id);

    await createToken(
      post({ name: 'All', scopes: ['programs:write', 'equipment:write', 'profile:write'] }),
    );
    await createToken(post({ name: 'Two', scopes: ['programs:write', 'profile:write'] }));

    const rows = await db.mcpAccessToken.findMany({ where: { userId: user.id } });
    const byName = new Map(rows.map((row) => [row.name, row]));
    expect(byName.get('All')?.canWrite).toBe(true);
    expect(byName.get('Two')?.canWrite).toBe(false);
  });

  it.each([
    ['an unknown scope', { name: 'x', scopes: ['programs:write', 'admin:write'] }],
    [
      'an unknown scope next to every grantable one',
      {
        name: 'x',
        scopes: ['programs:write', 'equipment:write', 'profile:write', 'sessions:write', 'x:write'],
      },
    ],
    ['a wildcard', { name: 'x', scopes: ['*'] }],
    ['a duplicate scope', { name: 'x', scopes: ['programs:write', 'programs:write'] }],
    ['a scope string instead of a list', { name: 'x', scopes: 'programs:write' }],
    ['a null scope list', { name: 'x', scopes: null }],
    ['the retired canWrite flag', { name: 'x', canWrite: true }],
  ])('rejects %s with 400 and creates nothing', async (_label, body) => {
    const user = await makeUser('scopes-invalid@test.dev');
    mockUserId.mockResolvedValue(user.id);

    const res = await createToken(post(body));
    expect(res.status).toBe(400);
    expect(await db.mcpAccessToken.count({ where: { userId: user.id } })).toBe(0);
  });

  it('accepts every grantable scope, sessions:write included now that log_session uses it', async () => {
    const user = await makeUser('scopes-grantable@test.dev');
    mockUserId.mockResolvedValue(user.id);

    // Every scope enables a tool since session writes shipped (issue #331,
    // step 6): none is reserved any more.
    expect(GYMCOACH_MCP_GRANTABLE_SCOPES).toEqual([...MCP_SCOPES]);
    for (const scope of GYMCOACH_MCP_GRANTABLE_SCOPES) {
      const res = await createToken(post({ name: scope, scopes: [scope] }));
      expect(res.status, scope).toBe(201);
    }
    const all = await createToken(post({ name: 'all', scopes: GYMCOACH_MCP_GRANTABLE_SCOPES }));
    expect(all.status).toBe(201);

    const rows = await db.mcpAccessToken.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(GYMCOACH_MCP_GRANTABLE_SCOPES.length + 1);
    const sessionsOnly = rows.find((row) => row.name === 'sessions:write');
    expect(sessionsOnly?.scopes).toEqual(['sessions:write']);
    // Holding sessions:write never sets the deprecated flag, so a rollback to
    // a version that reads it cannot widen the token.
    expect(sessionsOnly?.canWrite).toBe(false);
    expect(rows.find((row) => row.name === 'all')?.scopes).toEqual([...MCP_SCOPES]);
  });

  it('refuses an unauthenticated caller', async () => {
    mockUserId.mockResolvedValue(null);
    const res = await createToken(post({ name: 'x', scopes: ['programs:write'] }));
    expect(res.status).toBe(401);
    expect(await db.mcpAccessToken.count()).toBe(0);
  });
});

describe('GET /api/mcp-tokens scopes', () => {
  it("lists the caller's active tokens with their scopes and nobody else's", async () => {
    const owner = await makeUser('scopes-list-owner@test.dev');
    const stranger = await makeUser('scopes-list-stranger@test.dev');
    const mine = await storeToken(owner.id, { scopes: ['equipment:write'] });
    await storeToken(owner.id, { scopes: ['programs:write'], revokedAt: new Date() });
    await storeToken(stranger.id, { scopes: ['programs:write', 'profile:write'] });

    mockUserId.mockResolvedValue(owner.id);
    const res = await listTokens();
    expect(res.status).toBe(200);
    const tokens = (await res.json()) as Array<Record<string, unknown>>;
    expect(tokens).toHaveLength(1);
    expect(tokens[0]).toMatchObject({ id: mine.id, scopes: ['equipment:write'] });
    expect(tokens[0]).not.toHaveProperty('canWrite');
    expect(tokens[0]).not.toHaveProperty('tokenHash');
  });
});

describe('MCP authentication reads scopes, not canWrite', () => {
  it('gives the principal the stored scopes', async () => {
    const user = await makeUser('scopes-auth@test.dev');
    const { token } = await storeToken(user.id, { scopes: ['profile:write'] });

    const principal = await authenticateMcpRequest(bearer(token));
    expect(principal).toMatchObject({ userId: user.id, scopes: ['profile:write'] });
    expect(principal).not.toHaveProperty('canWrite');
  });

  it('treats a row with canWrite but no scope as read-only', async () => {
    // What the previous version writes if it runs against the new schema.
    const user = await makeUser('scopes-auth-flag-only@test.dev');
    const { token } = await storeToken(user.id, { canWrite: true });

    expect((await authenticateMcpRequest(bearer(token)))?.scopes).toEqual([]);
    const res = await health(bearer(token));
    expect(await res.json()).toMatchObject({ status: 'ok', canWrite: false, scopes: [] });
  });

  it('reports write access for a token that only holds sessions:write', async () => {
    const user = await makeUser('scopes-auth-sessions@test.dev');
    const { token } = await storeToken(user.id, { scopes: ['sessions:write'] });

    const res = await health(bearer(token));
    expect(await res.json()).toMatchObject({
      status: 'ok',
      canWrite: true,
      scopes: ['sessions:write'],
    });
  });

  it('drops a stored scope this version does not know', async () => {
    const user = await makeUser('scopes-auth-unknown@test.dev');
    const { token } = await storeToken(user.id, {
      scopes: ['everything:write', 'equipment:write', '*'],
    });

    expect((await authenticateMcpRequest(bearer(token)))?.scopes).toEqual(['equipment:write']);
  });
});

describe('20261208120000_add_mcp_token_scopes backfill', () => {
  const sql = readFileSync(
    path.join(process.cwd(), 'prisma/migrations/20261208120000_add_mcp_token_scopes/migration.sql'),
    'utf8',
  );
  const statements = sql
    .split('\n')
    .filter((line) => !line.trimStart().startsWith('--'))
    .join('\n')
    .split(';')
    .map((statement) => statement.trim())
    .filter(Boolean);
  const backfill = statements.filter((statement) => statement.startsWith('UPDATE'));

  it('is one additive column and one backfill, and never drops canWrite', () => {
    expect(statements).toHaveLength(2);
    expect(statements[0]).toMatch(
      /^ALTER TABLE "McpAccessToken" ADD COLUMN\s+"scopes" TEXT\[\] NOT NULL DEFAULT/,
    );
    expect(backfill).toHaveLength(1);
    expect(sql).not.toMatch(/^\s*(ALTER TABLE .* )?DROP /m);
  });

  it('left the column NOT NULL in the migrated database', async () => {
    const columns = await db.$queryRaw<Array<{ is_nullable: string; column_default: string }>>`
      SELECT is_nullable, column_default FROM information_schema.columns
      WHERE table_name = 'McpAccessToken' AND column_name = 'scopes'`;
    expect(columns).toHaveLength(1);
    expect(columns[0]?.is_nullable).toBe('NO');
    expect(columns[0]?.column_default).toContain('ARRAY[]');
  });

  it('gives a pre-scope write token its three scopes, a read-only token none, and nobody sessions:write', async () => {
    const user = await makeUser('scopes-backfill@test.dev');
    // Rows as they are right after ADD COLUMN: the flag set, scopes empty.
    const writer = await storeToken(user.id, { canWrite: true });
    const reader = await storeToken(user.id, { canWrite: false });
    const revokedWriter = await storeToken(user.id, { canWrite: true, revokedAt: new Date() });

    await db.$executeRawUnsafe(backfill[0]!);

    const scopesOf = async (id: string) =>
      (await db.mcpAccessToken.findUniqueOrThrow({ where: { id } })).scopes;
    expect(await scopesOf(writer.id)).toEqual([
      'programs:write',
      'equipment:write',
      'profile:write',
    ]);
    expect(await scopesOf(reader.id)).toEqual([]);
    expect(await scopesOf(revokedWriter.id)).toEqual([
      'programs:write',
      'equipment:write',
      'profile:write',
    ]);
    expect(await db.mcpAccessToken.count({ where: { scopes: { has: 'sessions:write' } } })).toBe(0);

    // The backfilled token authenticates with exactly those scopes.
    expect((await authenticateMcpRequest(bearer(writer.token)))?.scopes).toEqual([
      'programs:write',
      'equipment:write',
      'profile:write',
    ]);
    expect((await authenticateMcpRequest(bearer(reader.token)))?.scopes).toEqual([]);
  });
});
