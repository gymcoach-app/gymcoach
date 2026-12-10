import { readFileSync } from 'node:fs';
import { MAINTAINERS, type Maintainer, REPO } from '@/automation/publish/checks';
import type { PullState } from '@/automation/publish/gate';
import { GhError, fetchPull, gh } from '@/automation/publish/merge';
import { formatReviewComment } from '@/automation/review/comment';
import { type StructuredReview, structuredReviewSchema } from '@/automation/review/schema';

// Posts a structured review record on a PR as the comment the merge gate reads
// (roadmap milestones 2 and 4).
//
//   npx tsx automation/review/record.ts <pr> --file review.json [--dry-run] [--head-moved]
//
// It validates the record, refuses when its head or base SHA is not the PR's
// live head and base (the reviewer read something else), refuses when the gh
// account is not a maintainer (the gate would ignore the comment), and only
// then posts. `--head-moved` is for a review that finished after the branch
// was updated: the record is posted as it is, pinned to the head and base the
// reviewer read, and the merge gate decides with git whether it carries over
// to the live head (base-update.ts). Never rewrite a record's SHAs instead.
// It also refuses a record whose createdAt is later than the local clock plus
// a small skew (lesson L68: a placeholder like 12:00:00Z posted at 10:44).
// That check lives here, on the posting path only, not in the schema: the
// merge gate and the carry-over still read records posted before it.
// Exit codes: 0 posted (or valid on --dry-run), 1 refused,
// 2 usage error, 3 gh or network error.

export class UsageError extends Error {}

export interface RecordArgs {
  pr: number;
  file: string;
  dryRun: boolean;
  headMoved: boolean;
}

export function parseRecordArgs(argv: string[]): RecordArgs {
  const [prArg, ...rest] = argv;
  if (!prArg || !/^[1-9][0-9]*$/.test(prArg)) {
    throw new UsageError(`the first argument must be a PR number, got ${prArg ?? 'nothing'}`);
  }
  let file: string | undefined;
  let dryRun = false;
  let headMoved = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (arg === '--file') {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new UsageError('--file needs a path');
      if (file !== undefined) throw new UsageError('--file given twice');
      file = value;
      i += 1;
    } else if (arg === '--dry-run') {
      if (dryRun) throw new UsageError('--dry-run given twice');
      dryRun = true;
    } else if (arg === '--head-moved') {
      if (headMoved) throw new UsageError('--head-moved given twice');
      headMoved = true;
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  if (!file) throw new UsageError('--file <review.json> is required');
  return { pr: Number(prArg), file, dryRun, headMoved };
}

export type RecordRefusal =
  | 'invalid-record'
  | 'wrong-pr'
  | 'pr-not-open'
  | 'head-mismatch'
  | 'base-mismatch'
  | 'not-maintainer'
  | 'created-in-future'
  | 'created-at-unreadable';

// How far a record's createdAt may run ahead of the local clock: room for
// clock skew between the reviewer's machine and this one, not for a guess.
export const CREATED_AT_SKEW_MS = 5 * 60 * 1000;

// Pure: whether a validated record may be posted on the live PR by the
// authenticated gh account (matched by numeric user id, like the gate). With
// `headMoved`, a head or base that is no longer live is not a refusal: the
// gate, not this CLI, decides whether such a record counts.
export function checkRecord(
  review: StructuredReview,
  pr: number,
  live: PullState,
  account: { login: string; id: number },
  maintainers: readonly Maintainer[],
  { headMoved = false, now = Date.now() }: { headMoved?: boolean; now?: number } = {},
): { code: RecordRefusal; detail: string }[] {
  const refusals: { code: RecordRefusal; detail: string }[] = [];
  const created = Date.parse(review.createdAt);
  const fromClock = 'set it from the clock when the record is written: date -u +%Y-%m-%dT%H:%M:%SZ (lesson L68)';
  if (Number.isNaN(created)) {
    // Fail closed: the schema's datetime check should rule this out, but a
    // value Date.parse cannot read would otherwise skip the clock check.
    refusals.push({
      code: 'created-at-unreadable',
      detail: `createdAt ${review.createdAt} cannot be read as a time; ${fromClock}`,
    });
  } else if (created > now + CREATED_AT_SKEW_MS) {
    refusals.push({
      code: 'created-in-future',
      detail: `createdAt ${review.createdAt} is ${Math.round((created - now) / 60000)} min ahead of the clock (${new Date(now).toISOString()}); ${fromClock}`,
    });
  }
  if (review.pr !== pr) {
    refusals.push({ code: 'wrong-pr', detail: `record is for PR #${review.pr}, not #${pr}` });
  }
  if (live.state !== 'open' || live.merged) {
    refusals.push({ code: 'pr-not-open', detail: `PR #${pr} is not open` });
  }
  if (!headMoved && review.headSha !== live.headSha) {
    refusals.push({
      code: 'head-mismatch',
      detail: `record head ${review.headSha}, live head ${live.headSha}`,
    });
  }
  if (!headMoved && review.baseSha !== live.baseSha) {
    refusals.push({
      code: 'base-mismatch',
      detail: `record base ${review.baseSha}, live base ${live.baseSha}`,
    });
  }
  if (!maintainers.some((m) => m.id === account.id)) {
    refusals.push({
      code: 'not-maintainer',
      detail: `gh is authenticated as ${account.login}; the gate only counts records from ${maintainers.map((m) => m.login).join(', ')}`,
    });
  }
  return refusals;
}

function run(argv: string[]): number {
  const args = parseRecordArgs(argv);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(args.file, 'utf8'));
  } catch (err) {
    throw new UsageError(`cannot read ${args.file} as JSON: ${(err as Error).message}`);
  }
  const parsed = structuredReviewSchema.safeParse(json);
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      console.error(`invalid-record: ${issue.path.join('.') || '(root)'} ${issue.message}`);
    }
    return 1;
  }
  const live = fetchPull(args.pr).pull;
  const account = gh<{ login: string; id: number }>(['user']);
  const refusals = checkRecord(parsed.data, args.pr, live, account, MAINTAINERS, {
    headMoved: args.headMoved,
  });
  for (const r of refusals) console.error(`${r.code}: ${r.detail}`);
  if (refusals.length) return 1;
  if (parsed.data.headSha !== live.headSha || parsed.data.baseSha !== live.baseSha) {
    console.log(
      `Record pinned to head ${parsed.data.headSha} and base ${parsed.data.baseSha}; the live head is ${live.headSha}. It counts only if the merge gate proves a carry-over.`,
    );
  }
  const body = formatReviewComment(parsed.data);
  if (args.dryRun) {
    console.log(body);
    console.log('Dry run: not posted.');
    return 0;
  }
  // The body goes on stdin as JSON, never as one argv element.
  const posted = gh<{ id: number; html_url: string }>(
    ['-X', 'POST', `repos/${REPO}/issues/${args.pr}/comments`, '--input', '-'],
    JSON.stringify({ body }),
  );
  console.log(`Posted review record ${posted.id}: ${posted.html_url}`);
  return 0;
}

function main() {
  try {
    process.exit(run(process.argv.slice(2)));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`Usage error: ${err.message}`);
      console.error('Usage: record.ts <pr> --file <review.json> [--dry-run] [--head-moved]');
      process.exit(2);
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`${err instanceof GhError ? '' : 'Unexpected error: '}${message.split('\n')[0]}`);
    process.exit(3);
  }
}

if (process.argv[1]?.endsWith('record.ts')) main();
