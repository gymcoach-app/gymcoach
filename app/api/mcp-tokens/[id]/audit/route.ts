import { db } from '@/lib/db';
import { ApiError, handleApiError, requireApiUserId } from '@/lib/api';
import { databaseIdSchema } from '@/lib/schemas/gym-equipment';
import { listMcpWriteAudit, MCP_WRITE_AUDIT_RECENT_LIMIT } from '@/lib/mcp/write-audit';

interface Params {
  params: Promise<{ id: string }>;
}

// Recent write tool calls of one of the user's MCP connections (issue #331),
// for the Settings section: newest first, refusals and failures included.
// Read-only. The argument digest is left out: Settings shows what was called
// and how it ended, the full digest stays in list_mcp_audit.
export async function GET(_req: Request, props: Params) {
  try {
    const userId = await requireApiUserId();
    const parsed = databaseIdSchema.safeParse((await props.params).id);
    if (!parsed.success) throw new ApiError(404, 'MCP token not found.');
    const id = parsed.data;
    // A revoked connection's history stays readable; another user's is a 404.
    const token = await db.mcpAccessToken.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!token) throw new ApiError(404, 'MCP token not found.');

    const { entries } = await listMcpWriteAudit(userId, {
      tokenId: id,
      limit: MCP_WRITE_AUDIT_RECENT_LIMIT,
    });
    return Response.json({
      entries: entries.map((entry) => ({
        id: entry.id,
        createdAt: entry.createdAt,
        tool: entry.tool,
        outcome: entry.outcome,
        errorCode: entry.errorCode,
      })),
    });
  } catch (err) {
    return handleApiError(err);
  }
}
