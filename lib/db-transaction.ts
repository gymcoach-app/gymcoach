import { db } from '@/lib/db';
import type { Prisma } from '@/lib/prisma-client';

// A database handle a shared write helper can run on: the app client, or the
// transaction client of a caller that already opened a transaction. The MCP
// write tools pass their transaction in, so the write and its audit row
// commit or roll back together (issue #331, lib/mcp/write-audit.ts).
export type DbClient = typeof db | Prisma.TransactionClient;

// Runs `fn` in a transaction: a new one on the app client, or the caller's
// own when `client` already is a transaction client (Prisma cannot nest
// interactive transactions). Either way every statement of `fn` commits or
// rolls back as one.
export function inTransaction<T>(
  client: DbClient,
  fn: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return client === db ? db.$transaction(fn) : fn(client as Prisma.TransactionClient);
}
