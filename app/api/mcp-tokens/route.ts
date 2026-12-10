import { z } from 'zod';
import { db } from '@/lib/db';
import { ApiError, handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { rateLimit } from '@/lib/rate-limit';
import { MCP_TOKEN_CREATE_LIMIT, MCP_TOKEN_CREATE_WINDOW_MS } from '@/lib/mcp/limits';
import { generateMcpToken, hashMcpToken, visibleMcpTokenPrefix } from '@/lib/mcp/auth';
import { legacyCanWriteFor, mcpScopeSetSchema, parseStoredMcpScopes } from '@/lib/mcp/scopes';
import { GYMCOACH_MCP_GRANTABLE_SCOPES } from '@/lib/mcp/server';

// A scope that enables no tool yet (sessions:write was one until log_session
// shipped) is refused, not stored:
// otherwise a token created today would gain the tools of that scope the day
// they ship, without anyone having seen what they are.
const grantableScopeSetSchema = mcpScopeSetSchema.refine(
  (scopes) => scopes.every((scope) => GYMCOACH_MCP_GRANTABLE_SCOPES.includes(scope)),
  { message: 'This scope cannot be granted yet.' },
);

// strict: an unknown key is refused instead of dropped, so a client still
// sending the retired `canWrite` flag gets a 400 rather than a token that is
// silently read-only.
const createTokenSchema = z
  .object({
    name: z.string().trim().min(1).max(80),
    // Least privilege: no scope unless the caller asks for it.
    scopes: grantableScopeSetSchema.default([]),
  })
  .strict();

const tokenSelect = {
  id: true,
  name: true,
  tokenPrefix: true,
  scopes: true,
  createdAt: true,
  lastUsedAt: true,
} as const;

function serializeToken<T extends { scopes: string[] }>(token: T) {
  return { ...token, scopes: parseStoredMcpScopes(token.scopes) };
}

export async function GET() {
  try {
    const userId = await requireApiUserId();
    const tokens = await db.mcpAccessToken.findMany({
      where: { userId, revokedAt: null },
      orderBy: { createdAt: 'desc' },
      select: tokenSelect,
    });
    return Response.json(tokens.map(serializeToken));
  } catch (err) {
    return handleApiError(err);
  }
}

export async function POST(req: Request) {
  try {
    const userId = await requireApiUserId();
    // Before any database work, so a loop of creations costs no query.
    const rl = rateLimit(
      `mcp-token-create:${userId}`,
      MCP_TOKEN_CREATE_LIMIT,
      MCP_TOKEN_CREATE_WINDOW_MS,
    );
    if (!rl.ok) {
      throw new ApiError(
        429,
        `Too many new MCP connections. Retry in ${Math.ceil(rl.retryAfterSec / 60)} min.`,
      );
    }
    const activeCount = await db.mcpAccessToken.count({ where: { userId, revokedAt: null } });
    if (activeCount >= 10) throw new ApiError(400, 'Revoke an old MCP token first.');

    const input = await parseJsonBody(req, createTokenSchema);
    const token = generateMcpToken();
    const created = await db.mcpAccessToken.create({
      data: {
        userId,
        name: input.name,
        scopes: input.scopes,
        // Deprecated column, written for rollback safety only (see the schema).
        canWrite: legacyCanWriteFor(input.scopes),
        tokenHash: hashMcpToken(token),
        tokenPrefix: visibleMcpTokenPrefix(token),
      },
      select: tokenSelect,
    });

    const configuredBase = process.env.MCP_PUBLIC_URL?.trim().replace(/\/+$/, '');
    const baseUrl = configuredBase || new URL(req.url).origin;
    const connectorUrl = `${baseUrl}/mcp?token=${encodeURIComponent(token)}`;

    return Response.json({ token: serializeToken(created), connectorUrl }, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}
