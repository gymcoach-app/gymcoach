import { FULL_SHA } from '@/automation/publish/gate';
import { type ExternalCommit, type TrustTier, trustTier } from '@/automation/review/lenses';

// The authors of every commit in the approved range (#521): the commits the
// approved head adds over its merge base with the live tip of the base branch,
// the same range changed-paths.ts diffs. A maintainer-authored PR that carries
// an external contributor's commits (an integration or fixup branch) must not
// get the maintainer tier for lens routing or the group B rule, so the gate
// lowers the tier to the least trusted commit author.
//
// Read from GitHub's compare API, which attributes each commit to an account
// (by its author email, as GitHub does everywhere). That attribution is not
// proof of identity: a commit can claim a maintainer's email. It is a safety
// net for honest integration branches; the PR author's own tier still applies
// in full, so a spoofed commit can only bring the gate back to the PR author's
// tier, never above it. Any read failure is an error, and the gate refuses.

export interface CommitAuthor {
  sha: string;
  // The account GitHub attributes the commit to, null when none is linked.
  login: string | null;
  id: number | null;
  email: string;
}

export type CommitAuthorEvidence =
  | { external: ExternalCommit[]; commitCount: number; error: null }
  | { external: null; commitCount: null; error: string };

export interface RawCompare {
  total_commits?: number;
  commits?: {
    sha: string;
    author: { login: string; id: number } | null;
    commit: { author: { email?: string | null } | null } | null;
  }[];
}

export const COMPARE_PAGE_SIZE = 100;
// 3000 commits: far past any PR this repository merges. A longer range refuses.
export const MAX_COMPARE_PAGES = 30;

// Reads every commit of the range, page by page, and checks the listing
// accounts for exactly the number GitHub counts. Throws on anything else.
export function collectCommitAuthors(fetchPage: (page: number) => RawCompare): CommitAuthor[] {
  const bySha = new Map<string, CommitAuthor>();
  let total: number | null = null;
  for (let page = 1; ; page += 1) {
    if (page > MAX_COMPARE_PAGES) {
      throw new Error(`more than ${MAX_COMPARE_PAGES * COMPARE_PAGE_SIZE} commits in the range`);
    }
    const raw = fetchPage(page);
    if (typeof raw.total_commits !== 'number' || !Array.isArray(raw.commits)) {
      throw new Error('unexpected compare payload');
    }
    if (total !== null && raw.total_commits !== total) {
      throw new Error('the commit count changed while reading the range');
    }
    total = raw.total_commits;
    for (const c of raw.commits) {
      if (!FULL_SHA.test(c.sha)) throw new Error(`unexpected commit SHA ${JSON.stringify(c.sha)}`);
      bySha.set(c.sha, {
        sha: c.sha,
        login: c.author?.login ?? null,
        id: typeof c.author?.id === 'number' ? c.author.id : null,
        email: c.commit?.author?.email ?? '',
      });
    }
    if (bySha.size >= total || raw.commits.length < COMPARE_PAGE_SIZE) break;
  }
  if (bySha.size !== total) {
    throw new Error(`read ${bySha.size} commit(s) of the ${total} GitHub counts in the range`);
  }
  return [...bySha.values()];
}

// The tier of one commit author. A maintainer account (matched on the numeric
// id, as for the PR author) or one of the loop's own commit emails is a
// maintainer; any other linked account is vetted or unvetted by its login; a
// commit GitHub links to no account is unvetted.
export function commitTier(
  c: CommitAuthor,
  maintainers: readonly { id: number }[],
  vetted: readonly string[],
  loopEmails: readonly string[],
): TrustTier {
  if (c.id !== null && maintainers.some((m) => m.id === c.id)) return 'maintainer';
  const email = c.email.trim().toLowerCase();
  if (email !== '' && loopEmails.some((e) => e.toLowerCase() === email)) return 'maintainer';
  return trustTier(
    c.login !== null && c.id !== null ? { login: c.login, id: c.id } : null,
    maintainers,
    vetted,
  );
}

// The commits whose author is not a maintainer.
export function externalCommits(
  commits: readonly CommitAuthor[],
  maintainers: readonly { id: number }[],
  vetted: readonly string[],
  loopEmails: readonly string[],
): ExternalCommit[] {
  return commits.flatMap((c) => {
    const tier = commitTier(c, maintainers, vetted, loopEmails);
    if (tier === 'maintainer') return [];
    return [{ sha: c.sha, author: c.login ?? (c.email || 'an unknown author'), tier }];
  });
}

// The evidence for the gate: the range baseTip...approvedSha (three dots: from
// their merge base), read through `fetchPage`. Any failure is kept as the
// error, and the gate refuses on it.
export function commitAuthorEvidence(
  fetchPage: (base: string, head: string, page: number) => RawCompare,
  baseTip: string,
  approvedSha: string,
  maintainers: readonly { id: number }[],
  vetted: readonly string[],
  loopEmails: readonly string[],
): CommitAuthorEvidence {
  try {
    if (!FULL_SHA.test(baseTip) || !FULL_SHA.test(approvedSha)) {
      throw new Error('approved head and base tip must be full SHAs');
    }
    const commits = collectCommitAuthors((page) => fetchPage(baseTip, approvedSha, page));
    return {
      external: externalCommits(commits, maintainers, vetted, loopEmails),
      commitCount: commits.length,
      error: null,
    };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { external: null, commitCount: null, error: message.split('\n')[0]! };
  }
}
