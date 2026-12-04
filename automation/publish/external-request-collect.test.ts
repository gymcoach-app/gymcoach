import { describe, expect, it } from 'vitest';
import { MAINTAINERS } from './checks';
import { type RawIssue, collectExternalRequests, toRequestItem } from './external-request-collect';
import { GhError } from './merge';

const JULIEN = { login: 'JulienAu', id: 16043912 };
const MATT = { login: 'mattordev', id: 101811860 };

// A mocked issues API: GET repos/<repo>/issues/<n>, through toRequestItem as
// merge.ts maps it. Unknown numbers fail like gh does.
function api(issues: RawIssue[]) {
  const calls: number[] = [];
  const fetch = (n: number) => {
    calls.push(n);
    const raw = issues.find((i) => i.number === n);
    if (!raw) throw new GhError(`gh api repos/gymcoach-app/gymcoach/issues/${n}: HTTP 404`);
    return toRequestItem(raw);
  };
  return { fetch, calls };
}

const issue = (
  number: number,
  user: RawIssue['user'],
  body = '',
  labels: string[] = [],
): RawIssue => ({
  number,
  user,
  body,
  labels: labels.map((name) => ({ name })),
});

describe('external request collection', () => {
  it('maps the issues API payload, a PR and a deleted author included', () => {
    expect(
      toRequestItem({
        number: 5,
        user: null,
        body: null,
        labels: ['adopted', { name: 'bug' }, {}],
        pull_request: { url: 'x' },
      }),
    ).toEqual({ number: 5, author: null, body: '', labels: ['adopted', 'bug'], isPull: true });
  });

  it('finds an issue by an external author linked directly', () => {
    const { fetch } = api([issue(557, MATT)]);
    expect(collectExternalRequests(565, 'Refs #557', fetch, MAINTAINERS)).toEqual({
      linked: [557],
      external: [
        { chain: [557], source: 557, sourceIsPull: false, author: 'mattordev', via: 'Refs #557' },
      ],
      unresolved: [],
      error: null,
    });
  });

  it('follows a maintainer issue to its source through Adopted from', () => {
    const { fetch } = api([
      issue(333, JULIEN, 'Adopted from #331 (proposed by @SHAREN - thanks)', ['adopted']),
      issue(331, { login: 'SHAREN', id: 6128858 }),
    ]);
    expect(collectExternalRequests(346, 'Closes #333', fetch, MAINTAINERS).external).toEqual([
      { chain: [333, 331], source: 331, sourceIsPull: false, author: 'SHAREN', via: 'Closes #333' },
    ]);
  });

  it('treats a deleted author as external and a renamed maintainer as ours (numeric id)', () => {
    const { fetch } = api([
      issue(10, null),
      issue(11, { login: 'renamed-login', id: JULIEN.id }),
      issue(12, { login: 'JulienAu', id: 999 }),
    ]);
    const e = collectExternalRequests(50, 'Refs #10, #11 and #12', fetch, MAINTAINERS);
    expect(e.external.map((x) => [x.source, x.author])).toEqual([
      [10, null],
      [12, 'JulienAu'],
    ]);
  });

  it('does not follow a maintainer issue own Refs, only its marker', () => {
    const { fetch, calls } = api([issue(576, JULIEN, 'Batch: leftovers. Refs #558')]);
    const e = collectExternalRequests(578, 'Refs #576', fetch, MAINTAINERS);
    expect(e.external).toEqual([]);
    expect(calls).toEqual([576]);
  });

  it('follows a maintainer PR to the request its own body links, one hop', () => {
    const pull = (number: number, user: RawIssue['user'], body: string): RawIssue => ({
      ...issue(number, user, body),
      pull_request: { url: 'x' },
    });
    const { fetch } = api([
      pull(606, JULIEN, 'Refs #604 (follow-up)'),
      pull(604, JULIEN, 'Refs #601 (part 1 of 2)'),
      issue(601, MATT),
      pull(544, { login: 'f1dot4', id: 7 }, 'Closes #542'),
    ]);
    expect(collectExternalRequests(607, 'Refs #604', fetch, MAINTAINERS).external).toEqual([
      {
        chain: [604, 601],
        source: 601,
        sourceIsPull: false,
        author: 'mattordev',
        via: 'Refs #604',
      },
    ]);
    // One hop only: a PR linked by a PR is not followed further.
    expect(collectExternalRequests(607, 'Refs #606', fetch, MAINTAINERS)).toMatchObject({
      external: [],
      unresolved: [],
      error: null,
    });
    // A contributor's PR is itself the request, marked as a PR.
    expect(collectExternalRequests(548, 'Refs #544', fetch, MAINTAINERS).external).toEqual([
      { chain: [544], source: 544, sourceIsPull: true, author: 'f1dot4', via: 'Refs #544' },
    ]);
  });

  it('follows the marker of an issue that also names its source with Refs', () => {
    const { fetch } = api([
      issue(333, JULIEN, 'Refs #331\nAdopted from #331'),
      issue(331, { login: 'SHAREN', id: 6128858 }),
    ]);
    expect(collectExternalRequests(346, 'Closes #333', fetch, MAINTAINERS).external).toHaveLength(
      1,
    );
  });

  it('flags a maintainer issue labelled adopted that names no source', () => {
    const { fetch } = api([issue(333, JULIEN, 'From a proposal', ['adopted'])]);
    expect(collectExternalRequests(346, 'Closes #333', fetch, MAINTAINERS).unresolved).toEqual([
      { number: 333, reason: 'is labelled `adopted` but names no source (`Adopted from #<n>`)' },
    ]);
  });

  it('stops at the hop limit and at a cycle, and skips the PR itself', () => {
    const { fetch } = api([
      issue(1, JULIEN, 'Adopted from #2'),
      issue(2, JULIEN, 'Adopted from #3'),
      issue(3, JULIEN, 'Adopted from #4'),
      issue(4, JULIEN, 'Adopted from #5'),
      issue(5, MATT),
      issue(20, JULIEN, 'Adopted from #21'),
      issue(21, JULIEN, 'Adopted from #20'),
    ]);
    const deep = collectExternalRequests(99, 'Refs #1', fetch, MAINTAINERS);
    expect(deep.external).toEqual([]);
    expect(deep.unresolved).toEqual([
      { number: 4, reason: 'is adopted from #5 past the 3-hop limit the gate follows' },
    ]);
    const cycle = collectExternalRequests(99, 'Refs #20', fetch, MAINTAINERS);
    expect(cycle).toMatchObject({ external: [], unresolved: [], error: null });
    expect(collectExternalRequests(99, 'Closes #99', fetch, MAINTAINERS).linked).toEqual([]);
  });

  it('keeps a GitHub error as evidence instead of throwing', () => {
    const { fetch } = api([issue(557, MATT)]);
    const e = collectExternalRequests(565, 'Refs #557\nCloses #404', fetch, MAINTAINERS);
    expect(e.error).toBe('gh api repos/gymcoach-app/gymcoach/issues/404: HTTP 404');
    expect(e.linked).toEqual([557, 404]);
  });

  it('reads each linked item once', () => {
    const { fetch, calls } = api([
      issue(1, JULIEN, 'Adopted from #3'),
      issue(2, JULIEN, 'Adopted from #3'),
      issue(3, MATT),
    ]);
    const e = collectExternalRequests(9, 'Refs #1, #2', fetch, MAINTAINERS);
    expect(calls).toEqual([1, 3, 2]);
    expect(e.external.map((x) => x.chain)).toEqual([
      [1, 3],
      [2, 3],
    ]);
  });
});
