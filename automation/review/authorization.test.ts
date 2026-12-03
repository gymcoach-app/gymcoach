import { describe, expect, it } from 'vitest';
import { MAINTAINERS } from '../publish/checks';
import type { PullState } from '../publish/gate';
import {
  AUTHORIZATION_MARKER,
  type Authorization,
  authorizationSchema,
  coversPath,
  formatAuthorizationComment,
  isHardBlockPattern,
  parseAuthorizationComments,
} from './authorization';
import { UsageError, checkAuthorization, parseAuthorizeArgs } from './authorize';
import type { IssueComment } from './comment';

const record: Authorization = {
  schemaVersion: 1,
  pr: 597,
  paths: ['prisma/schema.prisma', 'prisma/migrations/**'],
  operatorWords: '1 oui oui 2. oui',
  operatorDate: '2026-11-26',
  recordedAt: '2026-11-26T10:00:00.000Z',
};

const comment = (over: Partial<IssueComment> = {}): IssueComment => ({
  id: 500,
  author: 'JulienAu',
  authorId: 16043912,
  body: formatAuthorizationComment(record),
  createdAt: '2026-11-26T10:00:00Z',
  updatedAt: '2026-11-26T10:00:00Z',
  ...over,
});

describe('authorization record', () => {
  it('round-trips through the comment the gate reads, quoting the operator', () => {
    const body = formatAuthorizationComment(record);
    expect(body).toContain('> 1 oui oui 2. oui');
    expect(body).toContain('said 2026-11-26');
    expect(body).toContain('prevents slips, not forgery');
    expect(parseAuthorizationComments([comment()], 597, MAINTAINERS)).toEqual({
      records: [{ commentId: 500, author: 'JulienAu', authorization: record }],
      invalid: [],
    });
  });

  it('ignores non-maintainers (by id) and comments without the marker', () => {
    const parsed = parseAuthorizationComments(
      [
        comment({ id: 1, author: 'JulienAu', authorId: 42 }),
        comment({ id: 2, authorId: null }),
        comment({ id: 3, body: 'oui' }),
      ],
      597,
      MAINTAINERS,
    );
    expect(parsed).toEqual({ records: [], invalid: [] });
  });

  it('lists an edited, doubled, unfenced, broken or other-PR record as not counting', () => {
    const body = formatAuthorizationComment(record);
    const parsed = parseAuthorizationComments(
      [
        comment({ id: 1, updatedAt: '2026-11-27T10:00:00Z' }),
        comment({ id: 2, body: `${AUTHORIZATION_MARKER}\n${body}` }),
        comment({ id: 3, body: `${AUTHORIZATION_MARKER}\nno json` }),
        comment({ id: 4, body: `${AUTHORIZATION_MARKER}\n\`\`\`json\n{\n\`\`\`` }),
        comment({ id: 5, body: formatAuthorizationComment({ ...record, pr: 598 }) }),
        comment({
          id: 6,
          body: `${AUTHORIZATION_MARKER}\n\`\`\`json\n${JSON.stringify({ ...record, paths: ['lib/*.ts'] })}\n\`\`\``,
        }),
      ],
      597,
      MAINTAINERS,
    );
    expect(parsed.records).toEqual([]);
    expect(parsed.invalid.map((i) => i.commentId)).toEqual([1, 2, 3, 4, 5, 6]);
    expect(parsed.invalid[4]!.reason).toBe('authorization is for PR #598, not #597');
    expect(parsed.invalid[5]!.reason).toContain('paths.0');
  });

  it('counts only the exact body authorize.ts writes, and only hard-block paths', () => {
    const body = formatAuthorizationComment(record);
    const broad = { ...record, paths: ['lib/**'] };
    const parsed = parseAuthorizationComments(
      [
        // Words changed in the quote above the JSON: what a reader sees differs.
        comment({ id: 1, body: body.replace('> 1 oui oui 2. oui', '> 1 oui') }),
        comment({ id: 2, body: `${body}\n\nextra` }),
        comment({ id: 3, body: formatAuthorizationComment(broad) }),
        comment({ id: 4, body: body.replace(/\n/g, '\r\n') }),
      ],
      597,
      MAINTAINERS,
    );
    expect(parsed.records.map((r) => r.commentId)).toEqual([4]);
    expect(parsed.invalid).toEqual([
      { commentId: 1, reason: 'the body is not the one authorize.ts writes for this record' },
      { commentId: 2, reason: 'the body is not the one authorize.ts writes for this record' },
      { commentId: 3, reason: 'not hard-block path(s): lib/**' },
    ]);
    expect(isHardBlockPattern('messages/**')).toBe(true);
    expect(isHardBlockPattern('lib/mcp/**')).toBe(true);
    expect(isHardBlockPattern('lib/**')).toBe(false);
    expect(isHardBlockPattern('prisma/schema.prisma')).toBe(true);
  });

  it('accepts exact paths and dir/** only', () => {
    const paths = (p: string[]) => authorizationSchema.safeParse({ ...record, paths: p }).success;
    expect(paths(['messages/**', '.env.example'])).toBe(true);
    for (const bad of ['/etc/passwd', 'a/../b', 'lib/*', '**', 'a//b', 'a/**/b', '']) {
      expect(paths([bad]), bad).toBe(false);
    }
    expect(paths([])).toBe(false);
    expect(authorizationSchema.safeParse({ ...record, operatorDate: '2026-13-40' }).success).toBe(
      false,
    );
    expect(authorizationSchema.safeParse({ ...record, operatorWords: '  ' }).success).toBe(false);
  });

  it('covers an exact path exactly and a dir/** pattern under its directory', () => {
    expect(coversPath('prisma/schema.prisma', 'prisma/schema.prisma')).toBe(true);
    expect(coversPath('prisma/schema.prisma', 'prisma/schema.prisma2')).toBe(false);
    expect(coversPath('messages/**', 'messages/fr/a.ts')).toBe(true);
    expect(coversPath('messages/**', 'messages-old/a.ts')).toBe(false);
  });
});

describe('authorize CLI', () => {
  const live: PullState = {
    number: 597,
    state: 'open',
    merged: false,
    draft: false,
    baseRef: 'main',
    baseSha: 'a'.repeat(40),
    headSha: 'b'.repeat(40),
    mergeableState: 'clean',
  };
  const args = parseAuthorizeArgs([
    '597',
    '--paths',
    'prisma/schema.prisma, prisma/migrations/**',
    '--words',
    '1 oui oui 2. oui',
    '--date',
    '2026-11-26',
  ]);
  const now = new Date('2026-11-26T10:00:00.000Z');
  const julien = { login: 'JulienAu', id: 16043912 };

  it('parses strictly', () => {
    expect(args).toEqual({
      pr: 597,
      paths: ['prisma/schema.prisma', 'prisma/migrations/**'],
      words: '1 oui oui 2. oui',
      date: '2026-11-26',
      dryRun: false,
    });
    for (const bad of [
      [],
      ['x'],
      ['597', '--paths', 'a'],
      ['597', '--paths', 'a', '--words', 'w', '--date', '2026-11-26', '--force'],
      ['597', '--paths', 'a', '--paths', 'b', '--words', 'w', '--date', 'd'],
      ['597', '--paths', '--words', 'w', '--date', 'd'],
    ]) {
      expect(() => parseAuthorizeArgs(bad), bad.join(' ')).toThrow(UsageError);
    }
  });

  it('builds the record when every check passes', () => {
    expect(checkAuthorization(args, live, julien, MAINTAINERS, now)).toEqual({
      record,
      refusals: [],
    });
  });

  it('refuses a path that is not hard-block, a future date, a closed PR and a non-maintainer', () => {
    const { record: r, refusals } = checkAuthorization(
      { ...args, paths: ['lib/stats.ts', 'lib/**', 'messages/**'], date: '2026-11-27' },
      { ...live, state: 'closed' },
      { login: 'someone', id: 1 },
      MAINTAINERS,
      now,
    );
    expect(r).toBeNull();
    expect(refusals.map((x) => x.code)).toEqual([
      'not-hard-block',
      'not-hard-block',
      'date-in-future',
      'pr-not-open',
      'not-maintainer',
    ]);
  });

  it('refuses an invalid path or date through the schema', () => {
    const { refusals } = checkAuthorization(
      { ...args, paths: ['lib/auth*'], date: '26/11/2026' },
      live,
      julien,
      MAINTAINERS,
      now,
    );
    expect(refusals.map((x) => x.code)).toContain('invalid-record');
  });
});
