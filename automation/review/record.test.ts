import { describe, expect, it } from 'vitest';
import type { PullState } from '../publish/gate';
import { CREATED_AT_SKEW_MS, UsageError, checkRecord, parseRecordArgs } from './record';
import type { StructuredReview } from './schema';

const HEAD = 'a'.repeat(40);
const BASE = 'b'.repeat(40);
const MAINTAINERS = [{ login: 'JulienAu', id: 16043912 }];
const ME = { login: 'JulienAu', id: 16043912 };

const live: PullState = {
  number: 7,
  state: 'open',
  merged: false,
  draft: false,
  baseRef: 'main',
  baseSha: BASE,
  headSha: HEAD,
  mergeableState: 'clean',
};

const review: StructuredReview = {
  schemaVersion: 1,
  pr: 7,
  baseSha: BASE,
  headSha: HEAD,
  reviewer: { kind: 'agent', model: 'claude-opus-5-5' },
  lenses: ['correctness'],
  filesInspected: ['lib/a.ts'],
  filesNotReadInFull: [],
  findings: [],
  verdict: 'ready',
  createdAt: '2026-10-13T12:00:00Z',
};

describe('record CLI', () => {
  it('parses its arguments strictly', () => {
    expect(parseRecordArgs(['7', '--file', 'r.json'])).toEqual({
      pr: 7,
      file: 'r.json',
      dryRun: false,
      headMoved: false,
    });
    expect(parseRecordArgs(['7', '--file', 'r.json', '--head-moved']).headMoved).toBe(true);
    expect(parseRecordArgs(['7', '--dry-run', '--file', 'r.json']).dryRun).toBe(true);
    for (const bad of [
      [],
      ['x', '--file', 'r.json'],
      ['7'],
      ['7', '--file'],
      ['7', '--file', '--dry-run'],
      ['7', '--file', 'a', '--file', 'b'],
      ['7', '--file', 'a', '--post'],
      ['7', '--file', 'a', '--head-moved', '--head-moved'],
    ]) {
      expect(() => parseRecordArgs(bad)).toThrow(UsageError);
    }
  });

  it('posts a record that matches the live head and base', () => {
    expect(checkRecord(review, 7, live, ME, MAINTAINERS)).toEqual([]);
  });

  it('refuses a record for another head, another base or another PR', () => {
    const codes = (r: StructuredReview, pr = 7) =>
      checkRecord(r, pr, live, ME, MAINTAINERS).map((x) => x.code);
    expect(codes({ ...review, headSha: 'c'.repeat(40) })).toEqual(['head-mismatch']);
    expect(codes({ ...review, baseSha: 'c'.repeat(40) })).toEqual(['base-mismatch']);
    expect(codes(review, 8)).toEqual(['wrong-pr']);
  });

  it('posts a record for an older head or base only with --head-moved', () => {
    // The gate, with git, decides whether such a record carries over; the
    // other refusals stay.
    const older = { ...review, headSha: 'c'.repeat(40), baseSha: 'd'.repeat(40) };
    const codes = (pr: number, account = ME) =>
      checkRecord(older, pr, live, account, MAINTAINERS, { headMoved: true }).map((x) => x.code);
    expect(codes(7)).toEqual([]);
    expect(codes(8)).toEqual(['wrong-pr']);
    expect(codes(7, { login: 'someone', id: 999 })).toEqual(['not-maintainer']);
    expect(
      checkRecord(older, 7, live, ME, MAINTAINERS, { headMoved: false }).map((x) => x.code),
    ).toEqual(['head-mismatch', 'base-mismatch']);
  });

  it('refuses a closed PR and a non-maintainer gh account', () => {
    expect(
      checkRecord(review, 7, { ...live, state: 'closed' }, ME, MAINTAINERS).map((x) => x.code),
    ).toEqual(['pr-not-open']);
    expect(
      checkRecord(review, 7, live, { login: 'someone', id: 999 }, MAINTAINERS).map((x) => x.code),
    ).toEqual(['not-maintainer']);
  });

  it('refuses a createdAt ahead of the clock beyond the skew (lesson L68)', () => {
    // The #633 case: createdAt 12:00:00Z on a record posted at 10:44:47Z.
    const now = Date.parse('2026-12-09T10:44:47Z');
    const at = (createdAt: string, opts: { headMoved?: boolean } = {}) =>
      checkRecord({ ...review, createdAt }, 7, live, ME, MAINTAINERS, { ...opts, now });
    const placeholder = at('2026-12-09T12:00:00Z');
    expect(placeholder.map((x) => x.code)).toEqual(['created-in-future']);
    expect(placeholder[0]!.detail).toContain('date -u +%Y-%m-%dT%H:%M:%SZ');
    expect(at('2026-12-09T12:00:00Z', { headMoved: true }).map((x) => x.code)).toEqual([
      'created-in-future',
    ]);
    // Within the skew, at the clock, and in the past all post.
    const edge = new Date(now + CREATED_AT_SKEW_MS).toISOString();
    const beyond = new Date(now + CREATED_AT_SKEW_MS + 1000).toISOString();
    expect(at(edge)).toEqual([]);
    expect(at('2026-12-09T10:44:47Z')).toEqual([]);
    expect(at('2026-12-09T08:00:00Z')).toEqual([]);
    expect(at(beyond).map((x) => x.code)).toEqual(['created-in-future']);
    // Offsets count: 12:00+02:00 is 10:00Z, in the past.
    expect(at('2026-12-09T12:00:00+02:00')).toEqual([]);
    expect(at('2026-12-09T13:00:00+02:00').map((x) => x.code)).toEqual(['created-in-future']);
  });

  it('fails closed on a createdAt the clock check cannot read', () => {
    const now = Date.parse('2026-12-09T10:44:47Z');
    expect(
      checkRecord({ ...review, createdAt: '2026-12-09T10:00:00+02' }, 7, live, ME, MAINTAINERS, {
        now,
      }).map((x) => x.code),
    ).toEqual(['created-at-unreadable']);
  });
});
