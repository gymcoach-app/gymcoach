import { authenticateMcpRequest } from '@/lib/mcp/auth';
import { hasMcpWriteAccess } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export async function GET(req: Request) {
  const principal = await authenticateMcpRequest(req);
  if (!principal) return Response.json({ status: 'unauthorized' }, { status: 401 });
  return Response.json({
    status: 'ok',
    service: 'gymcoach-mcp',
    // Kept for existing monitors: true when the token can call a write tool.
    canWrite: hasMcpWriteAccess(principal.scopes),
    scopes: principal.scopes,
  });
}
