import { MAINTAINERS, type Maintainer, REPO } from '@/automation/publish/checks';
import type { PullState } from '@/automation/publish/gate';
import { GhError, fetchPull, gh } from '@/automation/publish/merge';
import {
  AUTHORIZATION_SCHEMA_VERSION,
  type Authorization,
  authorizationSchema,
  formatAuthorizationComment,
} from '@/automation/review/authorization';
import { isHardBlock } from '@/automation/review/lenses';

// Records the operator's authorization for hard-block paths on a PR of ours
// that implements an external request (#596 part B, rule 2 of "External
// issues" in docs/loops/10-external-contributions.md), as the comment the
// merge gate reads (review/authorization.ts).
//
//   npx tsx automation/review/authorize.ts <pr> --paths 'prisma/schema.prisma,prisma/migrations/**' \
//     --words "<the operator's words, verbatim>" --date <YYYY-MM-DD> [--dry-run]
//
// Run it only after the operator said yes, in their words, for this PR and
// these paths: quote them as written, in their language, with the day they
// said it. Never paraphrase a broader answer into one, and never run it on
// the loop's own initiative. It validates the record, refuses a path that is
// not a hard-block path (a typo would authorize nothing), a date in the
// future, a closed PR, and a gh account that is not a maintainer (the gate
// would ignore the comment), and only then posts. The loop and the operator
// share that account: the record prevents slips, not forgery.
// Exit codes: 0 posted (or valid on --dry-run), 1 refused, 2 usage error,
// 3 gh or network error.

export class UsageError extends Error {}

export interface AuthorizeArgs {
  pr: number;
  paths: string[];
  words: string;
  date: string;
  dryRun: boolean;
}

const VALUE_FLAGS = new Set(['--paths', '--words', '--date']);

export function parseAuthorizeArgs(argv: string[]): AuthorizeArgs {
  const [prArg, ...rest] = argv;
  if (!prArg || !/^[1-9][0-9]*$/.test(prArg)) {
    throw new UsageError(`the first argument must be a PR number, got ${prArg ?? 'nothing'}`);
  }
  const values = new Map<string, string>();
  let dryRun = false;
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (VALUE_FLAGS.has(arg)) {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--'))
        throw new UsageError(`${arg} needs a value`);
      if (values.has(arg)) throw new UsageError(`${arg} given twice`);
      values.set(arg, value);
      i += 1;
    } else if (arg === '--dry-run') {
      if (dryRun) throw new UsageError('--dry-run given twice');
      dryRun = true;
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  for (const flag of VALUE_FLAGS) {
    if (!values.get(flag)?.trim()) throw new UsageError(`${flag} is required`);
  }
  const paths = values
    .get('--paths')!
    .split(',')
    .map((p) => p.trim())
    .filter((p) => p !== '');
  return {
    pr: Number(prArg),
    paths,
    words: values.get('--words')!,
    date: values.get('--date')!,
    dryRun,
  };
}

export type AuthorizeRefusal =
  | 'invalid-record'
  | 'not-hard-block'
  | 'date-in-future'
  | 'pr-not-open'
  | 'not-maintainer';

// Pure: the record to post, or why not. `today` is the UTC date (YYYY-MM-DD).
export function checkAuthorization(
  args: AuthorizeArgs,
  live: PullState,
  account: { login: string; id: number },
  maintainers: readonly Maintainer[],
  now: Date,
): { record: Authorization | null; refusals: { code: AuthorizeRefusal; detail: string }[] } {
  const refusals: { code: AuthorizeRefusal; detail: string }[] = [];
  const parsed = authorizationSchema.safeParse({
    schemaVersion: AUTHORIZATION_SCHEMA_VERSION,
    pr: args.pr,
    paths: [...new Set(args.paths)],
    operatorWords: args.words,
    operatorDate: args.date,
    recordedAt: now.toISOString(),
  });
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      refusals.push({
        code: 'invalid-record',
        detail: `${issue.path.join('.') || '(root)'} ${issue.message}`,
      });
    }
  }
  for (const p of args.paths) {
    // A `dir/**` pattern is a hard-block one when any file under it would be.
    const probe = p.endsWith('/**') ? `${p.slice(0, -2)}x` : p;
    if (!isHardBlock(probe)) {
      refusals.push({
        code: 'not-hard-block',
        detail: `${p} is not a hard-block path: the gate never asks to authorize it`,
      });
    }
  }
  if (args.date > now.toISOString().slice(0, 10)) {
    refusals.push({ code: 'date-in-future', detail: `${args.date} is after today` });
  }
  if (live.state !== 'open' || live.merged) {
    refusals.push({ code: 'pr-not-open', detail: `PR #${args.pr} is not open` });
  }
  if (!maintainers.some((m) => m.id === account.id)) {
    refusals.push({
      code: 'not-maintainer',
      detail: `gh is authenticated as ${account.login}; the gate only counts authorizations from ${maintainers.map((m) => m.login).join(', ')}`,
    });
  }
  return { record: refusals.length === 0 && parsed.success ? parsed.data : null, refusals };
}

function run(argv: string[]): number {
  const args = parseAuthorizeArgs(argv);
  const live = fetchPull(args.pr).pull;
  const account = gh<{ login: string; id: number }>(['user']);
  const { record, refusals } = checkAuthorization(args, live, account, MAINTAINERS, new Date());
  for (const r of refusals) console.error(`${r.code}: ${r.detail}`);
  if (!record) return 1;
  const body = formatAuthorizationComment(record);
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
  console.log(`Posted authorization ${posted.id}: ${posted.html_url}`);
  return 0;
}

function main() {
  try {
    process.exit(run(process.argv.slice(2)));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`Usage error: ${err.message}`);
      console.error(
        "Usage: authorize.ts <pr> --paths 'a,dir/**' --words '<operator, verbatim>' --date YYYY-MM-DD [--dry-run]",
      );
      process.exit(2);
    }
    const message = err instanceof Error ? err.message : String(err);
    console.error(`${err instanceof GhError ? '' : 'Unexpected error: '}${message.split('\n')[0]}`);
    process.exit(3);
  }
}

if (process.argv[1]?.endsWith('authorize.ts')) main();
