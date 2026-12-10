import { ApiError, readBodyBytesWithCap } from '@/lib/api';
import { rateLimit } from '@/lib/rate-limit';
import { McpWriteRefusal } from '@/lib/mcp/errors';

// Request body cap for /mcp (issue #376). The largest legitimate call is
// set_gym_equipment_image: its imageBase64 field accepts up to 7,100,000
// characters (a 5 MB image in base64, see MAX_GYM_EQUIPMENT_IMAGE_BYTES), and
// the JSON-RPC envelope adds well under 1 MB, so 8 MiB leaves headroom without
// letting a caller hand the transport an unbounded body.
export const MCP_MAX_BODY_BYTES = 8 * 1024 * 1024;

// Largest number of array elements plus object members one tools/call
// arguments payload may hold, counted by the MCP SDK before schema validation.
// The byte cap alone does not bound this: 8 MiB of `[0,0,0,...]` is millions of
// elements, and validating them could exhaust memory (GHSA advisory fixed in
// @modelcontextprotocol/sdk 1.32). The largest legitimate inputs are a
// generated program (7 workouts of up to 15 exercises, about 1,200 members),
// a historical backfill (500 set ids) and the gym free weights (3 lists of up
// to 200), so 10,000 leaves ample headroom.
export const MCP_MAX_TOOL_INPUT_ELEMENTS = 10_000;

// New MCP connections (tokens) per user and hour, POST /api/mcp-tokens (issue
// #636). Ten can be active at once; this bounds the churn of creating and
// revoking them, since each new token comes with fresh per-token budgets.
export const MCP_TOKEN_CREATE_LIMIT = 20;
export const MCP_TOKEN_CREATE_WINDOW_MS = 60 * 60_000;

// Write tools per token: 60 calls per minute. Enough for an agent building a
// program or a gym inventory call by call, low enough that a leaked token
// cannot hammer the database (or upload equipment images) without pause.
export const MCP_WRITE_RATE_LIMIT = 60;
export const MCP_WRITE_RATE_WINDOW_MS = 60_000;

// Session reads (issue #331). list_sessions returns compact summaries one
// page at a time; get_session returns one session with its sets. A session
// logged in the app holds a few dozen sets, but an import can write far more
// into one session, so the set list is capped and the result says when it was
// cut (truncated: true, next to the full count).
export const MCP_SESSION_LIST_DEFAULT_LIMIT = 20;
export const MCP_SESSION_LIST_MAX_LIMIT = 50;
export const MCP_SESSION_MAX_SETS = 300;
// Free text in a session read is cut to what the app's forms accept (2000 for
// session notes, 500 for set notes, 120 for a name): a CSV import writes notes
// and names of any length.
export const MCP_SESSION_NOTES_MAX_CHARS = 2000;
export const MCP_SET_NOTES_MAX_CHARS = 500;
export const MCP_NAME_MAX_CHARS = 120;

// Session writes (issue #331). log_session writes exactly one session per
// call (no batch: one confirmation covers one workout), with at most this
// many exercises and sets. A long session logged in the app holds a few dozen
// sets; 150 leaves room for a full paper sheet without letting one call write
// an unbounded history. An exercise holds at most 50 sets, the bound of a set
// number everywhere else in the app (setInputSchema).
export const MCP_LOG_SESSION_MAX_EXERCISES = 30;
export const MCP_LOG_SESSION_MAX_SETS = 150;
export const MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE = 50;
export const MCP_IMPORT_KEY_MAX_CHARS = 100;
// The characters of an importKey; the backup restore checks the same bounds.
export const IMPORT_KEY_PATTERN = /^[A-Za-z0-9._:/-]+$/;

export type McpBodyResult =
  | { ok: true; body: Uint8Array<ArrayBuffer> }
  | { ok: false; status: 400 | 413 };

// Reads the body with the shared capped reader (lib/api.ts), which counts the
// bytes received, so a missing or understated Content-Length does not get past
// the cap. A declared length over the cap is refused without reading. A body
// that cannot be read (the client aborted mid-upload) is a 400, not a 500.
export async function readMcpBody(req: Request, maxBytes: number): Promise<McpBodyResult> {
  const declared = req.headers.get('content-length');
  if (declared !== null && Number(declared) > maxBytes) return { ok: false, status: 413 };
  try {
    return { ok: true, body: await readBodyBytesWithCap(req, maxBytes) };
  } catch (err) {
    if (err instanceof ApiError && err.status === 413) return { ok: false, status: 413 };
    return { ok: false, status: 400 };
  }
}

// Consumes one write call from the token's window, or throws the error the
// tool returns to the client. Keyed by token id, not user, as each token is a
// separate credential that can leak on its own.
export function consumeMcpWriteQuota(tokenId: string, now: number = Date.now()): void {
  const { ok, retryAfterSec } = rateLimit(
    `mcp-write:${tokenId}`,
    MCP_WRITE_RATE_LIMIT,
    MCP_WRITE_RATE_WINDOW_MS,
    now,
  );
  if (!ok) {
    throw new McpWriteRefusal(
      'rate_limited',
      `Too many write calls for this GymCoach MCP token. Retry in ${retryAfterSec}s.`,
      retryAfterSec * 1000,
    );
  }
}

// log_session per token (issue #632): its own, tighter budget on top of the
// shared write budget, as one call can write a whole session of up to
// MCP_LOG_SESSION_MAX_SETS sets. A lifter logs a few workouts a day; an agent
// importing a notebook of paper sheets (and correcting a refused call or two)
// is still served at 10 a minute and 50 a day, while a leaked sessions:write
// token can no longer append tens of thousands of fake sessions a day (at most
// 50 sessions, 7,500 sets). Every log_session call that is not a dry run
// spends a unit, before its arguments are checked against the database: a
// call refused for a missing confirmed: true or an unknown exercise, and a
// retry of a saved importKey, count like a call that saves (issue #636). A
// dry run spends the dry-run budget instead.
export const MCP_LOG_SESSION_RATE_LIMIT = 10;
export const MCP_LOG_SESSION_RATE_WINDOW_MS = 60_000;
export const MCP_LOG_SESSION_DAILY_LIMIT = 50;
export const MCP_LOG_SESSION_DAILY_WINDOW_MS = 24 * 60 * 60_000;
// The same day, per account, whatever the number of tokens (issue #636): ten
// sessions:write tokens no longer give a user ten day budgets. One token's day
// plus room for a second connection's few calls, and still under 10,000 sets
// a day for the account. It is shared by every token of the account, so a
// leaked sessions:write token can spend it and block log_session from the
// trainee's other connections until the window ends; revoking that token
// does not reset it (the bucket is in memory and per account; a reset on
// revoke would hand a second leaked token a fresh day). Read and other write
// tools are not affected.
export const MCP_LOG_SESSION_USER_DAILY_LIMIT = 60;

// Consumes one log_session call from the token's minute and day windows, or
// throws the refusal the tool returns to the client. The minute window is
// checked first, so an agent retrying too fast does not burn the day budget.
export function consumeMcpLogSessionQuota(tokenId: string, now: number = Date.now()): void {
  const windows = [
    [
      `mcp-log-session:${tokenId}`,
      MCP_LOG_SESSION_RATE_LIMIT,
      MCP_LOG_SESSION_RATE_WINDOW_MS,
      'per minute',
    ],
    [
      `mcp-log-session-day:${tokenId}`,
      MCP_LOG_SESSION_DAILY_LIMIT,
      MCP_LOG_SESSION_DAILY_WINDOW_MS,
      'per day',
    ],
  ] as const;
  for (const [key, limit, windowMs, period] of windows) {
    const { ok, retryAfterSec } = rateLimit(key, limit, windowMs, now);
    if (!ok) {
      throw new McpWriteRefusal(
        'rate_limited',
        `Too many log_session calls for this GymCoach MCP token (at most ${limit} ${period}). Retry in ${retryAfterSec}s.`,
        retryAfterSec * 1000,
      );
    }
  }
}

// Consumes one log_session call from the account's day window (all of its
// tokens together), or throws the refusal the tool returns to the client.
// Checked after the token's own windows.
export function consumeMcpLogSessionUserQuota(userId: string, now: number = Date.now()): void {
  const { ok, retryAfterSec } = rateLimit(
    `mcp-log-session-user-day:${userId}`,
    MCP_LOG_SESSION_USER_DAILY_LIMIT,
    MCP_LOG_SESSION_DAILY_WINDOW_MS,
    now,
  );
  if (!ok) {
    throw new McpWriteRefusal(
      'rate_limited',
      `Too many log_session calls for this GymCoach account (at most ${MCP_LOG_SESSION_USER_DAILY_LIMIT} per day, all MCP connections together). Retry in ${retryAfterSec}s.`,
      retryAfterSec * 1000,
    );
  }
}

// Dry runs (dryRun: true on a write tool, issue #331) per token: their own
// budget, so previewing never spends the write budget, and a lighter one: 120
// per minute, twice the write limit, since an agent may preview a change a few
// times while the trainee adjusts it. Still bounded, because a dry run does the
// database work of the write it previews before rolling it back.
export const MCP_DRY_RUN_RATE_LIMIT = 120;
export const MCP_DRY_RUN_RATE_WINDOW_MS = 60_000;

// Consumes one dry run from the token's window, or throws the refusal the
// tool returns to the client.
export function consumeMcpDryRunQuota(tokenId: string, now: number = Date.now()): void {
  const { ok, retryAfterSec } = rateLimit(
    `mcp-dry-run:${tokenId}`,
    MCP_DRY_RUN_RATE_LIMIT,
    MCP_DRY_RUN_RATE_WINDOW_MS,
    now,
  );
  if (!ok) {
    throw new McpWriteRefusal(
      'rate_limited',
      `Too many dry runs for this GymCoach MCP token. Retry in ${retryAfterSec}s.`,
      retryAfterSec * 1000,
    );
  }
}
