import { describe, expect, it } from 'vitest';
import {
  COMPARE_PAGE_SIZE,
  type CommitAuthor,
  type RawCompare,
  collectCommitAuthors,
  commitAuthorEvidence,
  commitTier,
  externalCommits,
} from './commit-authors';
import { LOOP_COMMIT_EMAILS, MAINTAINERS } from './checks';

const sha = (n: number) => n.toString(16).padStart(40, '0');
const JULIEN = { login: 'JulienAu', id: 16043912 };
const raw = (n: number, author: { login: string; id: number } | null, email = 'x@example.com') => ({
  sha: sha(n),
  author,
  commit: { author: { email } },
});

// Pages of a compare response holding `total` commits by `author`.
function pages(total: number, author = JULIEN, email = 'x@example.com') {
  return (page: number): RawCompare => {
    const start = (page - 1) * COMPARE_PAGE_SIZE;
    const end = Math.min(total, start + COMPARE_PAGE_SIZE);
    const commits = [];
    for (let i = start; i < end; i += 1) commits.push(raw(i + 1, author, email));
    return { total_commits: total, commits };
  };
}

describe('commit authors of the approved range (#521)', () => {
  it('reads every page until the listing accounts for every commit', () => {
    expect(collectCommitAuthors(pages(1))).toHaveLength(1);
    expect(collectCommitAuthors(pages(COMPARE_PAGE_SIZE))).toHaveLength(COMPARE_PAGE_SIZE);
    expect(collectCommitAuthors(pages(257))).toHaveLength(257);
    expect(collectCommitAuthors(pages(0))).toEqual([]);
  });

  it('fails closed on a short, shifting or malformed listing', () => {
    // GitHub counts 5 but lists 4.
    expect(() =>
      collectCommitAuthors(() => ({ total_commits: 5, commits: pages(4)(1).commits })),
    ).toThrow(/4 commit\(s\) of the 5/);
    // The count changes between pages.
    expect(() =>
      collectCommitAuthors((page) => ({ ...pages(150)(page), total_commits: 149 + page })),
    ).toThrow(/count changed/);
    expect(() => collectCommitAuthors(() => ({}))).toThrow(/unexpected compare payload/);
    expect(() =>
      collectCommitAuthors(() => ({
        total_commits: 1,
        commits: [{ ...raw(1, null), sha: 'abc' }],
      })),
    ).toThrow(/unexpected commit SHA/);
    // A range past the page cap refuses rather than being read in part.
    expect(() => collectCommitAuthors(pages(100_000))).toThrow(/more than/);
  });

  it('classifies each author, failing closed', () => {
    const tier = (c: Partial<CommitAuthor>) =>
      commitTier(
        { sha: sha(1), login: null, id: null, email: '', ...c },
        MAINTAINERS,
        ['Retsumdk'],
        LOOP_COMMIT_EMAILS,
      );
    expect(tier({ ...JULIEN })).toBe('maintainer');
    // The loop's own commits, whatever account GitHub links the email to.
    expect(
      tier({ login: 'GymCoach', id: 153871393, email: 'GymCoach@users.noreply.github.com' }),
    ).toBe('maintainer');
    // A maintainer login on another account id is not a maintainer.
    expect(tier({ login: 'JulienAu', id: 1 })).toBe('unvetted');
    expect(tier({ login: 'Retsumdk', id: 2 })).toBe('vetted');
    // No linked account: unvetted.
    expect(tier({ email: 'someone@example.com' })).toBe('unvetted');
    expect(tier({})).toBe('unvetted');
  });

  it('lists only the commits whose author is not a maintainer', () => {
    const commits: CommitAuthor[] = [
      { sha: sha(1), ...JULIEN, email: 'j@example.com' },
      { sha: sha(2), login: null, id: null, email: 'lukas@example.com' },
      { sha: sha(3), login: 'Retsumdk', id: 2, email: 'r@example.com' },
    ];
    expect(externalCommits(commits, MAINTAINERS, ['Retsumdk'], LOOP_COMMIT_EMAILS)).toEqual([
      { sha: sha(2), author: 'lukas@example.com', tier: 'unvetted' },
      { sha: sha(3), author: 'Retsumdk', tier: 'vetted' },
    ]);
  });

  it('builds the gate evidence for baseTip...approved, or keeps the error', () => {
    const asked: string[] = [];
    const ok = commitAuthorEvidence(
      (base, head, page) => {
        asked.push(`${base}...${head}#${page}`);
        return pages(2)(page);
      },
      'b'.repeat(40),
      'a'.repeat(40),
      MAINTAINERS,
      [],
      LOOP_COMMIT_EMAILS,
    );
    expect(ok).toEqual({ external: [], commitCount: 2, error: null });
    expect(asked).toEqual([`${'b'.repeat(40)}...${'a'.repeat(40)}#1`]);
    const failing = commitAuthorEvidence(
      () => {
        throw new Error('gh api compare: HTTP 404\nmore');
      },
      'b'.repeat(40),
      'a'.repeat(40),
      MAINTAINERS,
      [],
      LOOP_COMMIT_EMAILS,
    );
    expect(failing).toEqual({
      external: null,
      commitCount: null,
      error: 'gh api compare: HTTP 404',
    });
    expect(
      commitAuthorEvidence(
        (_b, _h, page) => pages(1)(page),
        'main',
        'a'.repeat(40),
        MAINTAINERS,
        [],
        [],
      ).error,
    ).toMatch(/full SHAs/);
  });
});
