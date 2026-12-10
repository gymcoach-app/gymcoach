import { execFileSync } from 'node:child_process';
import {
  BASE_BRANCH,
  CI_APP_ID,
  LOOP_COMMIT_EMAILS,
  MAINTAINERS,
  REPO,
  REQUIRED_CHECKS,
} from '@/automation/publish/checks';
import {
  type BaseUpdateEvidence,
  type CheckRun,
  FULL_SHA,
  type GateDecision,
  type PullState,
  type RequiredCheck,
  evaluateMergeGate,
} from '@/automation/publish/gate';
import { collectBaseUpdates, runGit } from '@/automation/publish/base-update';
import {
  type IssueComment,
  type ParsedReviews,
  parseReviewComments,
} from '@/automation/review/comment';
import { trustTier } from '@/automation/review/lenses';
import { parseVetted } from '@/automation/baseline/collect';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { collectChangedPaths, sweepStaleGateRefs } from '@/automation/publish/changed-paths';
import {
  COMPARE_PAGE_SIZE,
  type CommitAuthorEvidence,
  type RawCompare,
  commitAuthorEvidence,
} from '@/automation/publish/commit-authors';
import { collectLocalGate } from '@/automation/publish/local-gate-collect';
import { describeRun } from '@/automation/publish/local-gate';
import {
  type RawIssue,
  type RequestItem,
  collectExternalRequests,
  toRequestItem,
} from '@/automation/publish/external-request-collect';
import { describeRequest } from '@/automation/publish/external-request';
import { parseAuthorizationComments } from '@/automation/review/authorization';

// Pinned merge for every PR, loop-authored or external (roadmap milestone 2).
// Fetches the live PR, its check runs for the approved SHA, the repository's
// required checks, the review records posted on the PR and the live tip of the
// base branch, proves with git (in the current tree) which base updates on the
// approved head are pure, runs the gate, and only then calls the merge
// endpoint with `sha=<approved>`, so GitHub itself also refuses if the head
// moved. For a maintainer-authored PR it also reads the local run ledger and
// refuses unless a green verify.sh run (full tier; default tier for a
// docs-only diff) checked the content of the approved head or of a head the
// review records carry from (#596, local-gate.ts); it prints the ledger line
// it accepted. No flag waives that check. It lowers the author's tier to the
// least trusted author of any commit in the approved range for lens routing,
// and refuses an external PR (by author or commit) touching a group B path
// (#521). It first deletes the refs/gymcoach-gate/ refs a killed run left. For a maintainer-authored PR it also
// follows the issues the PR body links (and their `Adopted from #n` markers)
// and refuses one that implements an external author's request on a
// hard-block path, unless an operator authorization is recorded on the PR
// (#596 part B, external-request.ts; automation/review/authorize.ts records
// one); it prints what allowed it.
//
//   npx tsx automation/publish/merge.ts <pr> --sha <approved-40-hex>        # dry run
//   npx tsx automation/publish/merge.ts <pr> --sha <sha> --merge \
//     [--method squash|merge] [--title "..."] [--message "..."] [--keep-branch]
//
// Without --merge it only prints the decision. After a merge it deletes the
// head branch when it lives in this repository (never a fork's), unless
// --keep-branch. Exit codes: 0 mergeable (or merged), 1 refused, 2 usage error,
// 3 gh or network error (the state is unknown: check the PR before retrying).
// gh runs through execFile with an argument array (no shell) and the caller's
// gh authentication. Run it from a tree of freshly fetched origin/main, never
// from the candidate's checkout (see the ship-pr skill, step 5).

export interface Args {
  pr: number;
  sha: string;
  merge: boolean;
  method: 'squash' | 'merge';
  keepBranch: boolean;
  title?: string;
  message?: string;
}

export class UsageError extends Error {}

const VALUE_FLAGS = new Set(['--sha', '--method', '--title', '--message']);
const BOOLEAN_FLAGS = new Set(['--merge', '--keep-branch']);

// Strict: the PR number comes first, every flag is known, a value flag takes
// the next argument and that value may not look like a flag, and no flag
// repeats. Anything else is a usage error rather than a silent default.
export function parseArgs(argv: string[]): Args {
  const [prArg, ...rest] = argv;
  if (!prArg || !/^[1-9][0-9]*$/.test(prArg)) {
    throw new UsageError(`the first argument must be a PR number, got ${prArg ?? 'nothing'}`);
  }
  const values = new Map<string, string>();
  const flags = new Set<string>();
  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i]!;
    if (VALUE_FLAGS.has(arg)) {
      const value = rest[i + 1];
      if (value === undefined || value.startsWith('--')) {
        throw new UsageError(`${arg} needs a value`);
      }
      if (values.has(arg)) throw new UsageError(`${arg} given twice`);
      values.set(arg, value);
      i += 1;
    } else if (BOOLEAN_FLAGS.has(arg)) {
      if (flags.has(arg)) throw new UsageError(`${arg} given twice`);
      flags.add(arg);
    } else {
      throw new UsageError(`unknown argument ${arg}`);
    }
  }
  const sha = values.get('--sha');
  if (!sha) throw new UsageError('--sha <approved-sha> is required');
  const method = values.get('--method') ?? 'squash';
  if (method !== 'squash' && method !== 'merge') {
    throw new UsageError(`--method must be squash or merge, got ${method}`);
  }
  return {
    pr: Number(prArg),
    sha,
    merge: flags.has('--merge'),
    method,
    keepBranch: flags.has('--keep-branch'),
    title: values.get('--title'),
    message: values.get('--message'),
  };
}

export class GhError extends Error {}

// `input`, when given, is sent on stdin (use with `--input -`), so a large
// request body never travels as one argv element (MAX_ARG_STRLEN).
export function gh<T>(args: string[], input?: string): T {
  let out: string;
  try {
    out = execFileSync('gh', ['api', '-H', 'Accept: application/vnd.github+json', ...args], {
      encoding: 'utf8',
      maxBuffer: 16 * 1024 * 1024,
      ...(input === undefined
        ? { stdio: ['ignore', 'pipe', 'pipe'] as const }
        : { input, stdio: ['pipe', 'pipe', 'pipe'] as const }),
    });
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr ?? '';
    const first = stderr.split('\n').find((line) => line.trim()) ?? 'gh failed';
    throw new GhError(`gh api ${args.filter((a) => !a.startsWith('-')).join(' ')}: ${first}`);
  }
  return (out.trim() ? JSON.parse(out) : {}) as T;
}

export interface RawPull {
  number: number;
  state: string;
  merged: boolean;
  draft: boolean;
  base: { ref: string; sha: string };
  head: { sha: string; ref: string; repo: { full_name: string } | null };
  mergeable_state: string | null;
  // Always present in the pulls API; optional here so a missing field fails
  // closed (an unknown author is unvetted, an unknown count refuses).
  user?: { login: string; id: number } | null;
  changed_files?: number;
  // The PR description, read for the issues it links (external-request.ts).
  body?: string | null;
}

interface RawCheckRuns {
  total_count: number;
  check_runs: {
    id: number;
    name: string;
    head_sha: string;
    status: string;
    conclusion: string | null;
    app: { id: number } | null;
    check_suite: { id: number } | null;
  }[];
}

interface RawRule {
  type: string;
  parameters?: { required_status_checks?: { context: string; integration_id?: number }[] };
}

export interface LivePull {
  pull: PullState;
  // The head branch, when it lives in this repository (null for a fork).
  sameRepoBranch: string | null;
  // The PR author and GitHub's count of changed files, for lens routing.
  author: { login: string; id: number } | null;
  changedFileCount: number | null;
  body: string;
}

export function fetchPull(pr: number): LivePull {
  return toLivePull(gh<RawPull>([`repos/${REPO}/pulls/${pr}`]));
}

// Pure mapping of the pulls API payload. The head branch is only deletable when
// its repository is this one: a fork (even with the same ref name) or a deleted
// fork (head.repo null) never qualifies.
export function toLivePull(raw: RawPull): LivePull {
  return {
    pull: {
      number: raw.number,
      state: raw.state,
      merged: raw.merged,
      draft: raw.draft,
      baseRef: raw.base.ref,
      baseSha: raw.base.sha,
      headSha: raw.head.sha,
      mergeableState: raw.mergeable_state,
    },
    sameRepoBranch: raw.head.repo?.full_name === REPO ? raw.head.ref : null,
    author: raw.user ? { login: raw.user.login, id: raw.user.id } : null,
    changedFileCount: typeof raw.changed_files === 'number' ? raw.changed_files : null,
    body: raw.body ?? '',
  };
}

interface RawPullFile {
  filename: string;
  previous_filename?: string;
}

// Pure: every path a PR changes, with the old path of a rename (moving a file
// out of a guarded directory still touches it). Null when the listing does not
// account for every file GitHub counts (the files API stops at 3000) or the
// count is unknown: the gate then refuses rather than route on a partial list.
export function changedPaths(files: RawPullFile[], expectedCount: number | null): string[] | null {
  if (expectedCount === null || files.length !== expectedCount) return null;
  const paths = new Set<string>();
  for (const f of files) {
    paths.add(f.filename);
    if (f.previous_filename) paths.add(f.previous_filename);
  }
  return [...paths];
}

// The files API lists the PR's live head, so only the lenses.ts CLI uses it,
// to plan reviews. The gate reads the approved SHA's paths with git instead
// (changed-paths.ts).
export function fetchChangedFiles(pr: number, expectedCount: number | null): string[] | null {
  const files = collectPages((page) =>
    gh<RawPullFile[]>([`repos/${REPO}/pulls/${pr}/files?per_page=${PAGE_SIZE}&page=${page}`]),
  );
  return changedPaths(files, expectedCount);
}

// The vetted logins from the policy in the tree this module was loaded from
// (the trusted origin/main worktree merge.ts runs from), whatever the cwd.
// Unreadable means none: every external author is then unvetted, which the lens
// rules treat the same way.
export const POLICY_PATH = join(__dirname, '..', '..', 'docs/loops/10-external-contributions.md');

export function readVettedLogins(path = POLICY_PATH): string[] {
  try {
    return parseVetted(readFileSync(path, 'utf8')).map((v) => v.login);
  } catch {
    return [];
  }
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// GitHub reports mergeable_state null or unknown while it computes it, usually
// on the first read after a push or a base move. Re-read a bounded number of
// times; a state still unknown after that is left to the gate, which refuses.
export async function fetchSettledPull(
  pr: number,
  read: (pr: number) => LivePull = fetchPull,
  { tries = 5, delayMs = 3000 }: { tries?: number; delayMs?: number } = {},
): Promise<LivePull> {
  let live = read(pr);
  for (let i = 1; i < tries; i += 1) {
    const state = live.pull.mergeableState;
    if (state != null && state !== 'unknown') return live;
    await sleep(delayMs);
    live = read(pr);
  }
  return live;
}

export function fetchCheckRuns(sha: string): CheckRun[] {
  const runs: CheckRun[] = [];
  for (let page = 1; ; page += 1) {
    const raw = gh<RawCheckRuns>([
      `repos/${REPO}/commits/${sha}/check-runs?filter=all&per_page=100&page=${page}`,
    ]);
    for (const r of raw.check_runs) {
      runs.push({
        id: r.id,
        name: r.name,
        headSha: r.head_sha,
        status: r.status,
        conclusion: r.conclusion,
        appId: r.app?.id ?? null,
        suiteId: r.check_suite?.id ?? null,
      });
    }
    if (raw.check_runs.length < 100) return runs;
  }
}

// The required status checks that rulesets apply to the base branch, or null
// when they cannot be read (the decision then rests on the allowlist and the
// pinned CI app, and says so).
export function fetchRequiredChecks(): RequiredCheck[] | null {
  try {
    const rules = gh<RawRule[]>([`repos/${REPO}/rules/branches/${BASE_BRANCH}`]);
    const checks = rules
      .filter((r) => r.type === 'required_status_checks')
      .flatMap((r) => r.parameters?.required_status_checks ?? []);
    return checks.map((c) => ({ context: c.context, integrationId: c.integration_id ?? null }));
  } catch {
    return null;
  }
}

// The commit the base branch points at now. The pulls API base only moves on a
// push, so this is read separately (lesson L39).
export function fetchBaseTip(): string {
  const ref = gh<{ object?: { sha?: string } }>([
    `repos/${REPO}/git/ref/heads/${encodeURIComponent(BASE_BRANCH)}`,
  ]);
  const sha = ref.object?.sha ?? '';
  if (!FULL_SHA.test(sha)) throw new GhError(`unexpected ref payload for ${BASE_BRANCH}`);
  return sha;
}

export function fetchCommitParents(sha: string): string[] {
  const commit = gh<{ parents?: { sha: string }[] }>([`repos/${REPO}/git/commits/${sha}`]);
  return (commit.parents ?? []).map((p) => p.sha);
}

// Whether git must verify base updates. Only a two-parent merge commit can be
// a pure base update, and a carry only matters when some record is for
// another head; otherwise the evidence is empty and nothing carries, so a PR
// without a base update never depends on a git fetch.
export function needsBaseUpdateCheck(
  approvedSha: string,
  recordHeads: readonly string[],
  parents: () => string[],
): boolean {
  if (!FULL_SHA.test(approvedSha)) return false;
  if (!recordHeads.some((h) => h !== approvedSha)) return false;
  return parents().length === 2;
}

// Pure: the approved head first, then the older heads of the verified hops and
// of the identical-diff proofs that carried.
export function localGateHeads(approvedSha: string, baseUpdates: BaseUpdateEvidence): string[] {
  return [
    ...new Set([
      approvedSha,
      ...baseUpdates.hops.map((h) => h.reviewedHead),
      ...(baseUpdates.identicalDiffs ?? []).filter((c) => c.carried).map((c) => c.recordHead),
    ]),
  ];
}

// Whether git must verify pure base updates for the local gate alone: only a
// two-parent merge can be one. Unlike needsBaseUpdateCheck this does not look
// at the review records, so a run made on the head before an update-branch
// counts even when the reviews were posted after it.
export function needsLocalGateHops(approvedSha: string, parents: () => string[]): boolean {
  return FULL_SHA.test(approvedSha) && parents().length === 2;
}

// One page of the commits `head` adds over its merge base with `base`.
export function fetchComparePage(base: string, head: string, page: number): RawCompare {
  return gh<RawCompare>([
    `repos/${REPO}/compare/${base}...${head}?per_page=${COMPARE_PAGE_SIZE}&page=${page}`,
  ]);
}

// Pure: the commits that lowered the tier, or why the range was unreadable.
export function commitAuthorLines(evidence: CommitAuthorEvidence): string[] {
  if (evidence.error !== null) return [`Commit authors: unreadable (${evidence.error}).`];
  if (evidence.external.length === 0) {
    return [`Commit authors: ${evidence.commitCount} commit(s), every author a maintainer.`];
  }
  return [
    `Commit authors: ${evidence.external.length} of ${evidence.commitCount} commit(s) by non-maintainers:`,
    ...evidence.external.map((c) => `  ${c.sha.slice(0, 12)} by ${c.author} (tier ${c.tier})`),
  ];
}

// One issue (or PR) a PR body links, for the external-request check.
export function fetchRequestItem(n: number): RequestItem {
  return toRequestItem(gh<RawIssue>([`repos/${REPO}/issues/${n}`]));
}

export interface RawComment {
  id: number;
  user: { login: string; id: number } | null;
  body: string | null;
  created_at: string;
  updated_at: string;
}

export const PAGE_SIZE = 100;

// Pure: reads pages until one comes back short (fewer than pageSize items),
// which GitHub's REST pagination uses as the last page.
export function collectPages<T>(fetchPage: (page: number) => T[], pageSize = PAGE_SIZE): T[] {
  const all: T[] = [];
  for (let page = 1; ; page += 1) {
    const items = fetchPage(page);
    all.push(...items);
    if (items.length < pageSize) return all;
  }
}

export function toIssueComment(c: RawComment): IssueComment {
  return {
    id: c.id,
    author: c.user?.login ?? null,
    authorId: c.user?.id ?? null,
    body: c.body ?? '',
    createdAt: c.created_at,
    updatedAt: c.updated_at,
  };
}

export function fetchIssueComments(pr: number): IssueComment[] {
  return collectPages((page) =>
    gh<RawComment[]>([`repos/${REPO}/issues/${pr}/comments?per_page=${PAGE_SIZE}&page=${page}`]),
  ).map(toIssueComment);
}

// Pure: one line per review record that counts for the approved head although
// it was posted for an older one, naming the rule and what git proved.
export function carryOverLines(decision: GateDecision): string[] {
  if (!decision.mergeable) return [];
  return decision.reviews
    .filter((r) => r.carriedFrom !== undefined)
    .map(
      (r) =>
        `Review record ${r.commentId} carried over from ${r.carriedFrom!.slice(0, 12)} to ${decision.sha.slice(0, 12)} (${r.carriedBy ?? 'carry-over'}): ${r.carriedWhy ?? ''}`,
    );
}

// Pure: the local gate run that allowed the merge (which ledger line, of which
// file, on which content), or why no local run is required.
export function localGateLines(decision: GateDecision): string[] {
  if (!decision.mergeable) return [];
  const gate = decision.localGate;
  if (gate.required === 'none') return [`Local gate: not required, ${gate.reason}.`];
  return [
    `Local gate: required ${gate.reason}. Accepted ${gate.ledgerPath} ${describeRun(gate.accepted)}.`,
  ];
}

// Pure: whether the PR implements an external request on a hard-block path,
// and what allowed it (the messages/** exception or the recorded
// authorizations, with the operator's words and date).
export function externalRequestLines(decision: GateDecision): string[] {
  if (!decision.mergeable) return [];
  const r = decision.externalRequest;
  if (r.required === 'none') return [`External request: none on a hard-block path, ${r.reason}.`];
  const requests = r.requests.map(describeRequest).join('; ');
  if (r.required === 'lenses') {
    return [
      `External request: ${requests}; messages/** only, no authorization needed (operator, 2026-11-25); security lenses required.`,
    ];
  }
  return [
    `External request: ${requests}; hard-block paths ${r.hardBlockPaths.join(', ')} authorized by:`,
    ...r.authorizations.map(
      (a) =>
        `  comment ${a.commentId}, operator on ${a.authorization.operatorDate}: "${a.authorization.operatorWords}" (paths ${a.authorization.paths.join(', ')})`,
    ),
  ];
}

function print(decision: GateDecision, reviews: ParsedReviews, commits: CommitAuthorEvidence) {
  console.log(JSON.stringify(decision, null, 2));
  for (const line of commitAuthorLines(commits)) console.log(line);
  for (const line of carryOverLines(decision)) console.log(line);
  for (const line of localGateLines(decision)) console.log(line);
  for (const line of externalRequestLines(decision)) console.log(line);
  // A maintainer comment with the marker that did not parse or was edited
  // refuses the merge (review-comment-invalid); name it so it can be fixed by
  // posting a fresh record and deleting the broken comment.
  for (const bad of reviews.invalid) {
    console.log(`Invalid review comment ${bad.commentId}: ${bad.reason}`);
  }
}

// The merge call always carries the approved SHA: GitHub refuses the merge if
// the head moved after the gate read it.
export function mergeRequestArgs(args: Args, sha: string): string[] {
  const fields = ['-f', `sha=${sha}`, '-f', `merge_method=${args.method}`];
  if (args.title) fields.push('-f', `commit_title=${args.title}`);
  if (args.message) fields.push('-f', `commit_message=${args.message}`);
  return ['-X', 'PUT', `repos/${REPO}/pulls/${args.pr}/merge`, ...fields];
}

async function run(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  // A killed run can leave its fetch refs behind, keeping a fork's objects
  // reachable in this repository: delete them before this run makes its own.
  const swept = sweepStaleGateRefs(runGit(process.cwd()));
  if (swept.deleted.length > 0) {
    console.error(`Deleted ${swept.deleted.length} stale gate ref(s) under refs/gymcoach-gate/.`);
  }
  for (const f of swept.failed) console.error(`Could not delete stale gate ref ${f}.`);
  const live = await fetchSettledPull(args.pr);
  const comments = fetchIssueComments(args.pr);
  const reviews = parseReviewComments(comments, args.pr, MAINTAINERS);
  const authorizations = parseAuthorizationComments(comments, args.pr, MAINTAINERS);
  const baseTipSha = fetchBaseTip();
  // Git runs in the current tree: the trusted origin/main worktree the skill
  // runs this from, and only when a carry could matter (needsBaseUpdateCheck).
  // When it runs, any failure refuses the merge.
  let parents: string[] | undefined;
  const approvedParents = () => (parents ??= fetchCommitParents(args.sha));
  const reviewCarry = needsBaseUpdateCheck(
    args.sha,
    reviews.records.map((r) => r.review.headSha),
    approvedParents,
  );
  const baseUpdates = reviewCarry
    ? collectBaseUpdates(
        runGit(process.cwd()),
        args.pr,
        BASE_BRANCH,
        args.sha,
        baseTipSha,
        reviews.records.map((r) => r.review.baseSha),
        reviews.records.map((r) => ({ baseSha: r.review.baseSha, headSha: r.review.headSha })),
      )
    : { hops: [], basesOnMain: [], error: null };
  // Read with git at the approved SHA, never from the live head (a push after
  // approval cannot change which lenses are required). This fetches the PR
  // head, so the local gate's tree lookups below find the commits.
  const changedFiles = collectChangedPaths(
    runGit(process.cwd()),
    args.pr,
    BASE_BRANCH,
    args.sha,
    baseTipSha,
  );
  // The heads a local gate run may have checked: the approved one, and every
  // older head git examined for a carry-over. The gate keeps only the ones its
  // own carry rules accept.
  // The local gate follows pure base updates even when every review record is
  // already on the approved head (records posted after an update-branch, the
  // run made before it): the hops are then verified for it alone, and the
  // review evidence above is untouched.
  // Never for an external author, whose PR needs no local run.
  const vetted = readVettedLogins();
  const authorTier = trustTier(live.author, MAINTAINERS, vetted);
  // Every commit author of the approved range (#521): one that is not a
  // maintainer lowers the tier for lens routing and the group B rule.
  const commitAuthors = commitAuthorEvidence(
    fetchComparePage,
    baseTipSha,
    args.sha,
    MAINTAINERS,
    vetted,
    LOOP_COMMIT_EMAILS,
  );
  const localGateBaseUpdates =
    authorTier === 'maintainer' && !reviewCarry && needsLocalGateHops(args.sha, approvedParents)
      ? collectBaseUpdates(runGit(process.cwd()), args.pr, BASE_BRANCH, args.sha, baseTipSha, [])
      : baseUpdates;
  // Only our own PRs are checked for an external request (external-request.ts).
  // A GitHub error is kept as evidence, and the gate refuses on it.
  const externalRequest =
    authorTier === 'maintainer'
      ? collectExternalRequests(args.pr, live.body, fetchRequestItem, MAINTAINERS)
      : { linked: [], external: [], unresolved: [], error: null };
  const localGate = collectLocalGate(
    runGit(process.cwd()),
    localGateHeads(args.sha, localGateBaseUpdates),
  );
  const decision = evaluateMergeGate({
    pull: live.pull,
    approvedSha: args.sha,
    // Fetch by the approved SHA: a moved head is refused by the gate, and the
    // checks that count are the ones on the commit that was reviewed.
    checkRuns: FULL_SHA.test(args.sha) ? fetchCheckRuns(args.sha) : [],
    allowlist: REQUIRED_CHECKS,
    requiredChecks: fetchRequiredChecks(),
    ciAppId: CI_APP_ID,
    baseBranch: BASE_BRANCH,
    reviews: reviews.records,
    invalidReviews: reviews.invalid,
    baseTipSha,
    baseUpdates,
    changedFiles,
    authorTier,
    commitAuthors,
    localGate,
    localGateBaseUpdates,
    externalRequest,
    authorizations,
  });
  print(decision, reviews, commitAuthors);
  if (!decision.mergeable) return 1;
  if (!args.merge) {
    console.log('Dry run: pass --merge to merge.');
    return 0;
  }
  const result = gh<{ merged: boolean; sha: string; message: string }>(
    mergeRequestArgs(args, decision.sha),
  );
  console.log(JSON.stringify(result));
  if (!result.merged) return 1;
  if (live.sameRepoBranch && !args.keepBranch) {
    // Never a fork's branch. A failure here leaves the merge in place.
    try {
      gh([
        '-X',
        'DELETE',
        `repos/${REPO}/git/refs/heads/${encodeURIComponent(live.sameRepoBranch)}`,
      ]);
      console.log(`Deleted branch ${live.sameRepoBranch}.`);
    } catch (err) {
      console.error(
        `Merged, but could not delete ${live.sameRepoBranch}: ${(err as Error).message}`,
      );
    }
  }
  return 0;
}

async function main() {
  try {
    process.exit(await run(process.argv.slice(2)));
  } catch (err) {
    if (err instanceof UsageError) {
      console.error(`Usage error: ${err.message}`);
      console.error(
        'Usage: merge.ts <pr> --sha <approved-sha> [--merge] [--method squash|merge] [--title ...] [--message ...] [--keep-branch]',
      );
      process.exit(2);
    }
    if (err instanceof GhError) {
      console.error(`${err.message}\nThe PR state is unknown: check it before any retry.`);
      process.exit(3);
    }
    // Anything else (an unexpected payload, a parse failure) is not a refusal:
    // exit 3 with one line, never a stack trace read as exit 1.
    const message = err instanceof Error ? err.message : String(err);
    console.error(
      `Unexpected error: ${message.split('\n')[0]}\nThe PR state is unknown: check it before any retry.`,
    );
    process.exit(3);
  }
}

if (process.argv[1]?.endsWith('merge.ts')) void main();
