import { createHash } from 'node:crypto';
import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { McpWriteRefusal } from '@/lib/mcp/errors';
import type { McpPrincipal } from '@/lib/mcp/auth';
import type { McpScope } from '@/lib/mcp/scopes';
import { McpWriteOutcome, Prisma } from '@/prisma/generated/client';

// MCP write audit log (issue #331, step 3). Every call of an MCP write tool
// leaves exactly one McpWriteAudit row: who (user, token), what (tool, the
// scope it needs, a digest of the arguments), when, and how it ended.
//
// - OK: written in the SAME transaction as the write. This is fail-closed on
//   purpose: if the audit row cannot be written, the transaction rolls back
//   and the write does not happen, so there is never a change made through
//   MCP that the log does not show. The client then gets "Server error."
//   and nothing about the audit failure.
// - REFUSED (missing scope, write limit) and ERROR (the tool threw, nothing
//   was committed): written on their own, after the fact. Nothing changed, so
//   failing to record one is logged on the server and swallowed: the client
//   gets the original refusal or error, never an audit error.
//
// Deliberate gaps. A call whose arguments fail the tool's input schema never
// reaches the handler (the MCP SDK answers it), so no tool code ran and no
// row is written. That stays so on purpose (issue #623): such a call reads and
// changes nothing, and it is answered before the write budget is spent, so
// recording it would turn every malformed call into an unthrottled insert.
// Refusals are throttled, because a refused call never uses the write quota:
// a token over its write limit gets one REFUSED row per limit window, and a
// token missing a scope one REFUSED row per tool and
// MCP_WRITE_AUDIT_REFUSAL_WINDOW_MS. Otherwise a flooding or looping token
// would turn each refused call into an insert, which the limit exists to
// prevent. A throttled refusal is not even hashed.
//
// Dry runs (dryRun: true, lib/mcp/write-preview.ts) that run are not
// audited: this log records changes made through MCP and attempts to make
// them, and a dry run is neither (its transaction always rolls back, and it
// reads nothing a read tool cannot). Auditing previews would also let an
// agent that previews in a loop push real writes out of the per-user row cap.
// A dry run refused for a missing scope is recorded, though, as REFUSED with
// its dryRun: true in the summary (recordRefusedMcpDryRun), throttled like
// any missing-scope refusal: a narrow or read-only token probing the write
// tools leaves the same trace as one calling them. A dry run over its own
// limit is not recorded; the dry-run budget is not the write budget. The
// confirmed write that follows a preview is audited as usual; a stale preview
// ends as ERROR with code conflict.

// Retention, applied per user: the newest rows only, and none older than this.
export const MCP_WRITE_AUDIT_MAX_ROWS = 5000;
export const MCP_WRITE_AUDIT_MAX_AGE_DAYS = 180;
// Of those, at most this many REFUSED and ERROR rows (the newest). A refused or
// failing call writes nothing, so it is cheap to repeat; without this cap a
// leaked write token could follow one malicious write with MAX_ROWS failing
// calls and push its OK row out of the log (issue #623). With it, failing
// calls never evict an OK row while the user has fewer than MAX_ROWS -
// MAX_FAILURE_ROWS newer OK rows, and each of those is a write the log shows.
export const MCP_WRITE_AUDIT_MAX_FAILURE_ROWS = 1000;
// Of those, the newest failure row of each live (unrevoked) token is kept
// even past the failure cap, at most this many rows per user (issue #640). A
// user has at most 10 live tokens (app/api/mcp-tokens/route.ts); the cap is
// the backstop if that limit ever moves. Either way the spared rows can never
// grow toward MAX_ROWS and push OK rows out.
export const MCP_WRITE_AUDIT_MAX_SPARED_FAILURE_ROWS = 20;
// A user's rows are pruned at most this often (per server process), after
// any call that wrote one of their rows (OK, REFUSED or ERROR), so the prune
// costs one indexed delete pair per user and minute, not per call.
export const MCP_WRITE_AUDIT_PRUNE_INTERVAL_MS = 60_000;
// Every user's expired rows, including users who no longer use MCP, are
// swept at most this often (per server process), on the next audited call or
// audit read of anyone on the instance. Reads never show an expired row.
export const MCP_WRITE_AUDIT_SWEEP_INTERVAL_MS = 60 * 60_000;
// A token missing a tool's scope records one refusal per tool and window.
export const MCP_WRITE_AUDIT_REFUSAL_WINDOW_MS = 60_000;
// Entries the in-memory throttles (refusal windows, last prune per user) keep
// at most, per server process. Past it the expired entries go first, then the
// oldest ones: forgetting an entry early costs one more refusal row or prune,
// never a missing row.
export const MCP_WRITE_AUDIT_MAX_TRACKED = 10_000;

// Limits of the interactive transaction of the MCP writes that need longer
// than Prisma's defaults (wait 2 s for a connection, run at most 5 s): a 5 MB
// equipment image, or a whole logged session with its goal re-derivation,
// which under a busy pool would fail with P2028 and save nothing (issue #623).
// Every other MCP write keeps the defaults: longer limits on every write would
// let a burst of them hold more of the pool for longer. Still bounded, so a
// stuck write gives its connection back.
export const MCP_WRITE_TRANSACTION_MAX_WAIT_MS = 10_000;
export const MCP_WRITE_TRANSACTION_TIMEOUT_MS = 30_000;

// The options of an MCP write's (or dry run's) transaction: the longer limits
// only for a long write, the isolation level when there is one.
export function mcpWriteTransactionOptions(
  options: { isolationLevel?: Prisma.TransactionIsolationLevel; long?: boolean } = {},
): { maxWait?: number; timeout?: number; isolationLevel?: Prisma.TransactionIsolationLevel } {
  return {
    ...(options.long
      ? { maxWait: MCP_WRITE_TRANSACTION_MAX_WAIT_MS, timeout: MCP_WRITE_TRANSACTION_TIMEOUT_MS }
      : {}),
    ...(options.isolationLevel ? { isolationLevel: options.isolationLevel } : {}),
  };
}

// list_mcp_audit paging and the Settings preview.
export const MCP_WRITE_AUDIT_LIST_DEFAULT_LIMIT = 20;
export const MCP_WRITE_AUDIT_LIST_MAX_LIMIT = 100;
export const MCP_WRITE_AUDIT_RECENT_LIMIT = 10;

// Argument summary caps. A string is cut to MAX_STRING characters, an array
// to MAX_ARRAY items, nesting to MAX_DEPTH levels; a summary still longer
// than MAX_SUMMARY characters of JSON is replaced by its top-level keys.
export const MCP_WRITE_AUDIT_SUMMARY_MAX_STRING = 80;
export const MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY = 10;
export const MCP_WRITE_AUDIT_SUMMARY_MAX_DEPTH = 3;
export const MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS = 2048;

// Argument keys whose value is never summarized, only measured: an image
// upload is megabytes of base64.
const OMITTED_KEYS = new Set(['imageBase64']);
// The confirmation flag is the same on every call; it stays in the hash only.
const SKIPPED_KEYS = new Set(['confirmed']);
// Anything shaped like a GymCoach MCP token is redacted from a summary, in
// case an agent pastes one into a free-text field.
const TOKEN_PATTERN = /gmc_[A-Za-z0-9_-]+/g;

export type McpWriteErrorCode =
  | 'missing_scope'
  | 'rate_limited'
  | 'not_found'
  | 'conflict'
  | 'invalid'
  | 'rejected'
  | 'audit_failed'
  | 'server_error';

export interface McpArgumentsDigest {
  argsHash: string;
  argsSummary: Prisma.InputJsonValue;
}

// JSON with object keys sorted at every level, so two equal values always
// serialize (and hash) the same. Also used by the write preview token.
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, current: unknown) =>
    current && typeof current === 'object' && !Array.isArray(current)
      ? Object.fromEntries(
          Object.keys(current as Record<string, unknown>)
            .sort()
            .map((key) => [key, (current as Record<string, unknown>)[key]]),
        )
      : current,
  );
}

function summarizeString(value: string): string {
  const redacted = value.replace(TOKEN_PATTERN, '[redacted]');
  if (redacted.length <= MCP_WRITE_AUDIT_SUMMARY_MAX_STRING) return redacted;
  return `${redacted.slice(0, MCP_WRITE_AUDIT_SUMMARY_MAX_STRING)}... (${redacted.length} chars)`;
}

function summarizeValue(value: unknown, depth: number): Prisma.InputJsonValue | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string') return summarizeString(value);
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'boolean') return value;
  if (Array.isArray(value)) {
    if (depth >= MCP_WRITE_AUDIT_SUMMARY_MAX_DEPTH) return `[${value.length} items]`;
    const items = value
      .slice(0, MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY)
      .map((item) => summarizeValue(item, depth + 1));
    if (value.length > MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY) {
      items.push(`+${value.length - MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY} more`);
    }
    return items;
  }
  if (typeof value === 'object') {
    if (depth >= MCP_WRITE_AUDIT_SUMMARY_MAX_DEPTH) return '{...}';
    const out: Record<string, Prisma.InputJsonValue | null> = {};
    for (const [key, field] of Object.entries(value as Record<string, unknown>)) {
      if (depth === 0 && SKIPPED_KEYS.has(key)) continue;
      out[key] = OMITTED_KEYS.has(key)
        ? typeof field === 'string'
          ? `[omitted, ${field.length} chars]`
          : '[omitted]'
        : summarizeValue(field, depth + 1);
    }
    return out;
  }
  return null;
}

// A SHA-256 of the canonical JSON of the arguments (so two identical calls
// match), and a small summary for a human: ids, numbers and flags as they
// were, text cut short, image bytes left out, never longer than the cap.
export function digestMcpArguments(args: unknown): McpArgumentsDigest {
  const argsHash = createHash('sha256')
    .update(canonicalJson(args ?? {}))
    .digest('hex');
  let argsSummary = summarizeValue(args ?? {}, 0) ?? {};
  if (JSON.stringify(argsSummary).length > MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS) {
    const keys =
      args && typeof args === 'object' && !Array.isArray(args)
        ? Object.keys(args)
            .filter((key) => !SKIPPED_KEYS.has(key))
            .slice(0, 20)
            .map((key) => summarizeString(key))
        : [];
    argsSummary = { truncated: true, keys };
  }
  return { argsHash, argsSummary };
}

// The short code a REFUSED or ERROR row carries. Codes only: the message of
// the error is never stored, it can quote the arguments.
export function classifyMcpWriteError(err: unknown): McpWriteErrorCode {
  if (err instanceof McpWriteRefusal) return err.code;
  if (err instanceof McpAuditWriteError) return 'audit_failed';
  if (err instanceof ApiError) {
    if (err.status === 404) return 'not_found';
    if (err.status === 409) return 'conflict';
    if (err.status === 400 || err.status === 413 || err.status === 422) return 'invalid';
    return err.status >= 500 ? 'server_error' : 'rejected';
  }
  if (err instanceof Prisma.PrismaClientKnownRequestError) {
    if (err.code === 'P2025' || err.code === 'P2003') return 'not_found';
    if (err.code === 'P2002') return 'conflict';
    return 'server_error';
  }
  if (
    err instanceof Prisma.PrismaClientValidationError ||
    err instanceof Prisma.PrismaClientUnknownRequestError ||
    err instanceof Prisma.PrismaClientInitializationError ||
    err instanceof Prisma.PrismaClientRustPanicError
  ) {
    return 'server_error';
  }
  if (err instanceof Error) {
    // The deliberate refusals of the tools themselves ('Program not found.',
    // 'No active program.', a duplicate exercise, a bad image action).
    return /not found|no active program/i.test(err.message) ? 'not_found' : 'rejected';
  }
  return 'server_error';
}

// Thrown inside the write transaction when the success row cannot be
// written. Its message is the generic one the client may see.
class McpAuditWriteError extends Error {
  constructor() {
    super('Server error.');
    this.name = 'McpAuditWriteError';
  }
}

interface AuditContext {
  principal: McpPrincipal;
  tool: string;
  scope: McpScope;
  // Computed on first use, so a throttled refusal never hashes its arguments.
  digest: () => McpArgumentsDigest;
}

function auditRow(
  context: AuditContext,
  outcome: McpWriteOutcome,
  errorCode: McpWriteErrorCode | null,
) {
  return {
    userId: context.principal.userId,
    tokenId: context.principal.tokenId,
    tool: context.tool,
    scope: context.scope,
    outcome,
    errorCode,
    argsHash: context.digest().argsHash,
    argsSummary: context.digest().argsSummary,
  };
}

function expiryCutoff(now: Date, maxAgeDays = MCP_WRITE_AUDIT_MAX_AGE_DAYS): Date {
  return new Date(now.getTime() - maxAgeDays * 24 * 60 * 60 * 1000);
}

// Keeps a throttle map at most `max` entries: drops the expired ones, then,
// if that is not enough, the oldest inserted. Exported for its unit test.
export function boundTrackingMap(
  map: Map<string, number>,
  isExpired: (value: number) => boolean,
  max: number = MCP_WRITE_AUDIT_MAX_TRACKED,
): void {
  if (map.size < max) return;
  for (const [key, value] of map) {
    if (isExpired(value)) map.delete(key);
  }
  for (const key of map.keys()) {
    if (map.size < max) break;
    map.delete(key);
  }
}

// Throttle key -> time until which that refusal is not recorded again. A
// rate-limit refusal is keyed by token (one row per limit window), a missing
// scope by token and tool (one row per tool and refusal window).
const refusalAuditedUntil = new Map<string, number>();

// Opens the throttle window of a refusal, before its row is inserted, so that
// parallel refusals of one key write one row, not one each (a refused call
// spends no quota, so nothing else bounds them). Returns null when the error
// is not a throttled refusal, false when a row for this key was recorded (or
// is being recorded) within the window, else the window it opened. A failed
// insert closes that window again (releaseRefusalWindow), so the next refusal
// tries again (issue #623).
function claimRefusalWindow(
  context: AuditContext,
  err: unknown,
  now: number,
): { key: string; until: number } | null | false {
  if (!(err instanceof McpWriteRefusal)) return null;
  const { tokenId } = context.principal;
  const [key, window] =
    err.code === 'rate_limited'
      ? [`rate_limited:${tokenId}`, err.retryAfterMs ?? 0]
      : [`missing_scope:${tokenId}:${context.tool}`, MCP_WRITE_AUDIT_REFUSAL_WINDOW_MS];
  const until = refusalAuditedUntil.get(key);
  if (until !== undefined && now < until) return false;
  refusalAuditedUntil.delete(key);
  boundTrackingMap(refusalAuditedUntil, (value) => value <= now);
  // At least 1 ms, so a parallel refusal in the same millisecond sees it.
  const claimed = { key, until: now + Math.max(1, window) };
  refusalAuditedUntil.set(key, claimed.until);
  return claimed;
}

// Closes a window whose row could not be written, unless a later refusal has
// opened a new one meanwhile.
function releaseRefusalWindow(window: { key: string; until: number }): void {
  if (refusalAuditedUntil.get(window.key) === window.until) {
    refusalAuditedUntil.delete(window.key);
  }
}

// User id -> last prune time.
const lastPrunedAt = new Map<string, number>();

async function maybePrune(userId: string, now: number): Promise<void> {
  const last = lastPrunedAt.get(userId);
  if (last !== undefined && now - last < MCP_WRITE_AUDIT_PRUNE_INTERVAL_MS) return;
  lastPrunedAt.delete(userId);
  boundTrackingMap(lastPrunedAt, (at) => now - at >= MCP_WRITE_AUDIT_PRUNE_INTERVAL_MS);
  lastPrunedAt.set(userId, now);
  try {
    await pruneMcpWriteAudit(userId, { now: new Date(now) });
  } catch (err) {
    console.error('[mcp] write audit prune failed:', err instanceof Error ? err.name : 'unknown');
  }
}

// Last sweep of every user's expired rows, per server process.
let lastSweptAt: number | undefined;

async function maybeSweepExpired(now: number): Promise<void> {
  if (lastSweptAt !== undefined && now - lastSweptAt < MCP_WRITE_AUDIT_SWEEP_INTERVAL_MS) return;
  lastSweptAt = now;
  try {
    await sweepExpiredMcpWriteAudit({ now: new Date(now) });
  } catch (err) {
    console.error('[mcp] write audit sweep failed:', err instanceof Error ? err.name : 'unknown');
  }
}

// Deletes every user's rows older than maxAgeDays, so the age limit also holds
// for users who stopped making MCP calls. Walks the createdAt index.
export async function sweepExpiredMcpWriteAudit(
  options: { now?: Date; maxAgeDays?: number } = {},
): Promise<{ deleted: number }> {
  const cutoff = expiryCutoff(options.now ?? new Date(), options.maxAgeDays);
  const { count } = await db.mcpWriteAudit.deleteMany({ where: { createdAt: { lt: cutoff } } });
  return { deleted: count };
}

// Deletes the rows matching `where` past the newest `keep` of them, in
// (createdAt desc, id desc) order. Walks the (userId, createdAt) index.
async function deleteBeyondNewest(
  where: Prisma.McpWriteAuditWhereInput,
  keep: number,
  spare: readonly string[] = [],
): Promise<number> {
  // The oldest row to keep is the keep-th newest; everything after it in the
  // same order goes.
  const boundary = await db.mcpWriteAudit.findFirst({
    where,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    skip: keep,
    select: { id: true, createdAt: true },
  });
  if (!boundary) return 0;
  const { count } = await db.mcpWriteAudit.deleteMany({
    where: {
      ...where,
      ...(spare.length > 0 ? { id: { notIn: [...spare] } } : {}),
      OR: [
        { createdAt: { lt: boundary.createdAt } },
        { createdAt: boundary.createdAt, id: { lte: boundary.id } },
      ],
    },
  });
  return count;
}

// The ids of the newest REFUSED or ERROR row of each of the user's unrevoked
// tokens, newest first, at most `limit`. One indexed lookup per live token
// (the (tokenId, createdAt) index), so it never loads the user's failure rows.
// A revoked token's rows are not spared: it can make no more calls, and
// sparing them would let a stream of short-lived tokens grow the spared rows
// (issue #640).
async function newestFailurePerLiveToken(userId: string, limit: number): Promise<string[]> {
  if (limit <= 0) return [];
  const rows = await db.$queryRaw<Array<{ id: string }>>`
    SELECT newest.id
    FROM "McpAccessToken" AS token
    CROSS JOIN LATERAL (
      SELECT audit.id, audit."createdAt"
      FROM "McpWriteAudit" AS audit
      WHERE audit."tokenId" = token.id
        AND audit."userId" = ${userId}
        AND audit.outcome <> 'OK'
      ORDER BY audit."createdAt" DESC, audit.id DESC
      LIMIT 1
    ) AS newest
    WHERE token."userId" = ${userId} AND token."revokedAt" IS NULL
    ORDER BY newest."createdAt" DESC, newest.id DESC
    LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

// Deletes a user's rows older than maxAgeDays, the REFUSED and ERROR rows past
// the newest maxFailureRows of them, then every row past the newest maxRows.
// The failure cap is per account, so one token's flood of failing calls could
// push every other token's failures out; the newest REFUSED or ERROR row of
// each unrevoked token (at most maxSparedFailureRows of them) is therefore
// spared by that cap (review of #637, issue #640). It is still subject to the
// age limit and to the total cap.
export async function pruneMcpWriteAudit(
  userId: string,
  options: {
    now?: Date;
    maxRows?: number;
    maxFailureRows?: number;
    maxSparedFailureRows?: number;
    maxAgeDays?: number;
  } = {},
): Promise<{ deleted: number }> {
  const maxRows = options.maxRows ?? MCP_WRITE_AUDIT_MAX_ROWS;
  const maxFailureRows = options.maxFailureRows ?? MCP_WRITE_AUDIT_MAX_FAILURE_ROWS;
  const maxSpared = options.maxSparedFailureRows ?? MCP_WRITE_AUDIT_MAX_SPARED_FAILURE_ROWS;
  const cutoff = expiryCutoff(options.now ?? new Date(), options.maxAgeDays);

  const expired = await db.mcpWriteAudit.deleteMany({
    where: { userId, createdAt: { lt: cutoff } },
  });
  const failureWhere = { userId, outcome: { not: McpWriteOutcome.OK } };
  const failures = await deleteBeyondNewest(
    failureWhere,
    maxFailureRows,
    await newestFailurePerLiveToken(userId, maxSpared),
  );
  const overflow = await deleteBeyondNewest({ userId }, maxRows);
  return { deleted: expired.count + failures + overflow };
}

// Returns whether a row was written.
async function recordAfterTheFact(
  context: AuditContext,
  err: unknown,
  now: number,
): Promise<boolean> {
  const throttle = claimRefusalWindow(context, err, now);
  if (throttle === false) return false;
  const code = classifyMcpWriteError(err);
  const outcome =
    code === 'missing_scope' || code === 'rate_limited'
      ? McpWriteOutcome.REFUSED
      : McpWriteOutcome.ERROR;
  try {
    await db.mcpWriteAudit.create({ data: auditRow(context, outcome, code) });
    return true;
  } catch (auditErr) {
    if (throttle) releaseRefusalWindow(throttle);
    // Nothing was written, so the call's own answer stands; only the name of
    // the failure is logged, never the arguments.
    console.error(
      '[mcp] write audit row could not be recorded:',
      auditErr instanceof Error ? auditErr.name : 'unknown',
    );
    return false;
  }
}

// Retention after a call that wrote a row of this user, whatever its outcome.
async function applyRetention(userId: string, now: number): Promise<void> {
  await maybePrune(userId, now);
  await maybeSweepExpired(now);
}

// Records a refused or failed call, then applies retention if it wrote a row.
async function recordFailure(context: AuditContext, err: unknown): Promise<void> {
  const now = Date.now();
  if (await recordAfterTheFact(context, err, now)) {
    await applyRetention(context.principal.userId, now);
  }
}

export interface AuditedWrite<T> {
  principal: McpPrincipal;
  tool: string;
  scope: McpScope;
  args: unknown;
  // Throws an McpWriteRefusal when the call must not run (scope, limit).
  authorize: () => void;
  // The write itself, on the audit's transaction.
  run: (tx: Prisma.TransactionClient) => Promise<T>;
  // Isolation of that transaction; the database default when omitted. A
  // write confirmed with a preview token runs at REPEATABLE READ, so its
  // check and its write read one snapshot (lib/mcp/write-preview.ts).
  isolationLevel?: Prisma.TransactionIsolationLevel;
  // A write that may need longer than Prisma's default transaction limits
  // (see MCP_WRITE_TRANSACTION_TIMEOUT_MS).
  long?: boolean;
}

// Records a dry run refused for a missing scope (see the top of the file).
// Any other error is not recorded. Never throws.
export async function recordRefusedMcpDryRun(
  write: Pick<AuditedWrite<unknown>, 'principal' | 'tool' | 'scope' | 'args'>,
  err: unknown,
): Promise<void> {
  if (!(err instanceof McpWriteRefusal) || err.code !== 'missing_scope') return;
  let digest: McpArgumentsDigest | undefined;
  await recordFailure(
    {
      principal: write.principal,
      tool: write.tool,
      scope: write.scope,
      digest: () => (digest ??= digestMcpArguments(write.args)),
    },
    err,
  );
}

// Runs one MCP write tool call with its audit row (see the top of the file
// for what is written when).
export async function runAuditedMcpWrite<T>(write: AuditedWrite<T>): Promise<T> {
  let digest: McpArgumentsDigest | undefined;
  const context: AuditContext = {
    principal: write.principal,
    tool: write.tool,
    scope: write.scope,
    digest: () => (digest ??= digestMcpArguments(write.args)),
  };
  try {
    write.authorize();
  } catch (err) {
    await recordFailure(context, err);
    throw err;
  }

  let output: T;
  try {
    output = await db.$transaction(
      async (tx) => {
        const result = await write.run(tx);
        try {
          await tx.mcpWriteAudit.create({ data: auditRow(context, McpWriteOutcome.OK, null) });
        } catch (auditErr) {
          console.error(
            '[mcp] write audit row failed, rolling the write back:',
            auditErr instanceof Error ? auditErr.name : 'unknown',
          );
          throw new McpAuditWriteError();
        }
        return result;
      },
      mcpWriteTransactionOptions({ isolationLevel: write.isolationLevel, long: write.long }),
    );
  } catch (err) {
    await recordFailure(context, err);
    throw err;
  }
  await applyRetention(write.principal.userId, Date.now());
  return output;
}

export interface ListMcpWriteAuditInput {
  tokenId?: string;
  limit?: number;
  cursor?: string;
}

const auditListSelect = {
  id: true,
  tokenId: true,
  tool: true,
  scope: true,
  outcome: true,
  errorCode: true,
  argsHash: true,
  argsSummary: true,
  createdAt: true,
} as const;

// The caller's own audit rows, newest first, one page at a time, optionally
// for one connection. Writes no row; it may start the hourly sweep of expired
// rows, and never returns a row past the age limit.
export async function listMcpWriteAudit(userId: string, input: ListMcpWriteAuditInput = {}) {
  const limit = Math.max(
    1,
    Math.min(MCP_WRITE_AUDIT_LIST_MAX_LIMIT, input.limit ?? MCP_WRITE_AUDIT_LIST_DEFAULT_LIMIT),
  );
  const now = Date.now();
  await maybeSweepExpired(now);
  const where = {
    userId,
    createdAt: { gte: expiryCutoff(new Date(now)) },
    ...(input.tokenId ? { tokenId: input.tokenId } : {}),
  };

  // Same rule as list_sessions: the cursor must be a row of the list being
  // paged (the owner's, same filter), or Prisma would position the page from
  // a row the caller cannot see.
  if (input.cursor) {
    const anchor = await db.mcpWriteAudit.findFirst({
      where: { ...where, id: input.cursor },
      select: { id: true },
    });
    if (!anchor) {
      throw new Error(
        'Unknown cursor for this filter. Repeat the tokenId of the previous page, or call list_mcp_audit again without a cursor.',
      );
    }
  }

  const [rows, tokens] = await Promise.all([
    db.mcpWriteAudit.findMany({
      where,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
      ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
      select: auditListSelect,
    }),
    db.mcpAccessToken.findMany({
      where: { userId },
      select: { id: true, name: true, revokedAt: true },
    }),
  ]);
  const page = rows.slice(0, limit);
  const tokenById = new Map(tokens.map((token) => [token.id, token]));

  return {
    entries: page.map((row) => {
      const token = tokenById.get(row.tokenId);
      return {
        id: row.id,
        createdAt: row.createdAt,
        tool: row.tool,
        scope: row.scope,
        outcome: row.outcome.toLowerCase() as 'ok' | 'refused' | 'error',
        errorCode: row.errorCode,
        connection: {
          tokenId: row.tokenId,
          name: token?.name ?? null,
          revoked: token ? token.revokedAt !== null : null,
        },
        argsHash: row.argsHash,
        argsSummary: row.argsSummary,
      };
    }),
    // Pass as cursor to read the next (older) page; null on the last page.
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

// Test hook: forget the in-memory throttles.
export function resetMcpWriteAuditThrottles(): void {
  refusalAuditedUntil.clear();
  lastPrunedAt.clear();
  lastSweptAt = undefined;
}
