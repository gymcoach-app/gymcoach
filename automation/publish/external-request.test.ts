import { describe, expect, it } from 'vitest';
import {
  ACCEPTED_FORMS,
  type ExternalRequestEvidence,
  type ExternalRequestInput,
  authorizeCommand,
  evaluateExternalRequest,
  hardBlockPaths,
  messagesOnly,
  parseAdoptedFrom,
  parseLinks,
  suggestedPatterns,
} from './external-request';
import type { AuthorizationEvidence } from '../review/authorization';

const request = (over: Partial<ExternalRequestEvidence> = {}): ExternalRequestEvidence => ({
  linked: [558],
  external: [
    { chain: [558], source: 558, sourceIsPull: false, author: 'mattordev', via: 'Refs #558' },
  ],
  unresolved: [],
  error: null,
  ...over,
});

const authorization = (paths: string[], commentId = 70): AuthorizationEvidence => ({
  commentId,
  author: 'JulienAu',
  authorization: {
    schemaVersion: 1,
    pr: 42,
    paths,
    operatorWords: '2. oui',
    operatorDate: '2026-11-26',
    recordedAt: '2026-11-26T10:00:00Z',
  },
});

function input(over: Partial<ExternalRequestInput> = {}): ExternalRequestInput {
  return {
    pr: 42,
    authorTier: 'maintainer',
    changedPaths: ['lib/cardio.ts', 'prisma/schema.prisma', 'messages/en/programs.ts'],
    requests: request(),
    authorizations: { records: [], invalid: [] },
    ...over,
  };
}

describe('PR body links', () => {
  it('reads closing keywords in any tense, Refs and Adopted from, in order, once each', () => {
    const body = [
      'Closes #557',
      'fixes #1, resolved #2',
      'Refs: #558 (slice 1 - the later slices keep the issue open)',
      'Adopted from #331 (proposed by someone)',
      'Ref #557 again',
    ].join('\n');
    expect(parseLinks(body)).toEqual([
      { number: 557, via: 'Closes #557' },
      { number: 1, via: 'fixes #1' },
      { number: 2, via: 'resolved #2' },
      { number: 558, via: 'Refs #558' },
      { number: 331, via: 'Adopted from #331' },
    ]);
  });

  it('reads a list after one keyword, the full reference and the issue URL', () => {
    expect(parseLinks('Refs #1, #2 and #3').map((l) => l.number)).toEqual([1, 2, 3]);
    expect(parseLinks('Closes gymcoach-app/gymcoach#9').map((l) => l.number)).toEqual([9]);
    expect(
      parseLinks('Fixes https://github.com/gymcoach-app/gymcoach/issues/12').map((l) => l.number),
    ).toEqual([12]);
  });

  it('ignores a bare mention, a word that only contains a keyword and another repository', () => {
    expect(parseLinks('Follows #604, see #571; prefixes #3; Closes other/repo#4')).toEqual([]);
  });

  it('reads emphasis around the keyword, a same-repo Markdown link and a space-separated list', () => {
    expect(parseLinks('**Closes** #5').map((l) => l.number)).toEqual([5]);
    expect(parseLinks('_Refs_: #6').map((l) => l.number)).toEqual([6]);
    expect(parseLinks('**Closes:** #7').map((l) => l.number)).toEqual([7]);
    expect(
      parseLinks('Closes [#8](https://github.com/gymcoach-app/gymcoach/issues/8)').map(
        (l) => l.number,
      ),
    ).toEqual([8]);
    // Both numbers of a link whose text and target disagree are read.
    expect(
      parseLinks('Refs [#9](https://github.com/gymcoach-app/gymcoach/pull/10)').map(
        (l) => l.number,
      ),
    ).toEqual([9, 10]);
    expect(parseLinks('Closes #1 #2').map((l) => l.number)).toEqual([1, 2]);
    // Another repository's link is not read, nor a title or "Part of".
    expect(parseLinks('Closes [#3](https://github.com/other/repo/issues/3)')).toEqual([]);
    expect(parseLinks('Part of #4; feat: thing (#5)')).toEqual([]);
    expect(ACCEPTED_FORMS).toContain('Adopted from #n');
  });

  it('keeps the derivation marker when the same number is also named by Refs', () => {
    const body = 'Refs #331 for the context.\n\nAdopted from #331 (proposed by @SHAREN)';
    expect(parseLinks(body)).toEqual([{ number: 331, via: 'Refs #331' }]);
    expect(parseAdoptedFrom(body)).toEqual([331]);
    expect(parseAdoptedFrom('**Adopted from** #12')).toEqual([12]);
  });

  it('reads the derivation marker of an issue body', () => {
    expect(parseAdoptedFrom('Adopted from #331 (proposed by @SHAREN - thanks)')).toEqual([331]);
    expect(parseAdoptedFrom('adopted from #7\nRefs #8')).toEqual([7]);
    expect(parseAdoptedFrom('Refs #8')).toEqual([]);
  });
});

describe('suggested authorization scope', () => {
  it('groups paths under a hard-block directory and keeps other paths exact', () => {
    expect(
      suggestedPatterns([
        'lib/llm/a.ts',
        'lib/llm/b.ts',
        'messages/fr/a.ts',
        'prisma/schema.prisma',
        'prisma/migrations/1_x/migration.sql',
        'lib/auth.ts',
        'docker-compose.prod.yml',
      ]),
    ).toEqual([
      'lib/llm/**',
      'messages/**',
      'prisma/schema.prisma',
      'prisma/migrations/**',
      'lib/auth.ts',
      'docker-compose.prod.yml',
    ]);
  });
});

describe('hard-block classification', () => {
  it('keeps group A and group B paths, and tells a messages-only set apart', () => {
    expect(
      hardBlockPaths([
        'lib/stats.ts',
        'messages/fr/a.ts',
        'docker-compose.prod.yml',
        'lib/llm/x.ts',
      ]),
    ).toEqual(['messages/fr/a.ts', 'docker-compose.prod.yml', 'lib/llm/x.ts']);
    expect(messagesOnly(['messages/en/a.ts', 'messages/fr/a.ts'])).toBe(true);
    expect(messagesOnly(['messages/en/a.ts', 'i18n/config.ts'])).toBe(false);
    expect(messagesOnly([])).toBe(false);
  });
});

describe('external request on a hard-block path (#596 part B)', () => {
  it('refuses our PR for an external request on a hard-block path with no authorization', () => {
    const result = evaluateExternalRequest(input());
    expect(result).toEqual({
      ok: false,
      code: 'external-request-unauthorized',
      detail:
        'PR #42 implements an external request: #558 by mattordev, linked by `Refs #558`. It touches hard-block paths with no recorded authorization: prisma/schema.prisma, messages/en/programs.ts. By rule 2 of "External issues", docs/loops/10-external-contributions.md, that makes it a human task; only `messages/**` alone, for an external issue (not a contributor\'s PR), is exempt. If the operator agrees, record their words, then run the merge gate again: ' +
        authorizeCommand(42, ['prisma/schema.prisma', 'messages/en/programs.ts']),
    });
  });

  it('accepts it when recorded authorizations cover every hard-block path', () => {
    const result = evaluateExternalRequest(
      input({
        authorizations: {
          records: [authorization(['prisma/schema.prisma']), authorization(['messages/**'], 71)],
          invalid: [],
        },
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok && result.report.required === 'authorization') {
      expect(result.report.hardBlockPaths).toEqual([
        'prisma/schema.prisma',
        'messages/en/programs.ts',
      ]);
      expect(result.report.authorizations.map((a) => a.commentId)).toEqual([70, 71]);
    } else {
      throw new Error('expected an authorization report');
    }
  });

  it('refuses a path the authorizations leave out, and names only that path', () => {
    const result = evaluateExternalRequest(
      input({
        changedPaths: ['prisma/schema.prisma', 'prisma/migrations/1_x/migration.sql'],
        authorizations: {
          records: [authorization(['prisma/schema.prisma'])],
          invalid: [{ commentId: 80, reason: 'the comment was edited after posting' }],
        },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.code).toBe('external-request-unauthorized');
      expect(result.detail).toContain(
        'no recorded authorization: prisma/migrations/1_x/migration.sql.',
      );
      expect(result.detail).toContain('(comment 70) cover the other paths');
      expect(result.detail).toContain('80 (the comment was edited after posting)');
      // The command suggests the hard-block directory as the scope.
      expect(result.detail).toContain("--paths 'prisma/migrations/**' --words");
    }
  });

  it('matches an exact path exactly and a dir/** pattern on its prefix only', () => {
    const refused = (paths: string[], changed: string[]) =>
      !evaluateExternalRequest(
        input({
          changedPaths: changed,
          authorizations: { records: [authorization(paths)], invalid: [] },
        }),
      ).ok;
    expect(refused(['prisma/schema.prisma'], ['prisma/schema.prisma.bak', 'lib/auth.ts'])).toBe(
      true,
    );
    expect(refused(['lib/mcp/**'], ['lib/mcp-tools.ts', 'lib/auth.ts'])).toBe(true);
    expect(refused(['lib/mcp/**'], ['lib/mcp/server.ts'])).toBe(false);
  });

  it('lets messages/** alone through without an authorization, naming the lens condition', () => {
    const result = evaluateExternalRequest(
      input({ changedPaths: ['components/a.tsx', 'messages/en/a.ts', 'messages/fr/a.ts'] }),
    );
    expect(result).toMatchObject({ ok: true, report: { required: 'lenses' } });
    if (result.ok) expect(result.report.reason).toContain('egress/backdoor and threat-model');
  });

  it('keeps the exception to external issues: a contributor PR among the requests refuses', () => {
    const result = evaluateExternalRequest(
      input({
        changedPaths: ['messages/en/a.ts'],
        requests: request({
          linked: [544, 542],
          external: [
            { chain: [544], source: 544, sourceIsPull: true, author: 'f1dot4', via: 'Refs #544' },
            { chain: [542], source: 542, sourceIsPull: false, author: 'f1dot4', via: 'Refs #542' },
          ],
        }),
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'external-request-unauthorized' });
    if (!result.ok) expect(result.detail).toContain('PR #544 by f1dot4, linked by `Refs #544`');
  });

  it('keeps the exception to messages/ alone: i18n/** or a group B path next to it refuses', () => {
    for (const other of ['i18n/config.ts', '.env.example', 'package.json']) {
      const result = evaluateExternalRequest(input({ changedPaths: ['messages/en/a.ts', other] }));
      expect(result, other).toMatchObject({ ok: false, code: 'external-request-unauthorized' });
    }
  });

  it('needs nothing when no hard-block path is touched or no external request is linked', () => {
    expect(evaluateExternalRequest(input({ changedPaths: ['lib/cardio.ts'] }))).toMatchObject({
      ok: true,
      report: { required: 'none' },
    });
    expect(
      evaluateExternalRequest(input({ requests: request({ external: [], linked: [602] }) })),
    ).toMatchObject({ ok: true, report: { required: 'none' } });
    expect(
      evaluateExternalRequest(input({ requests: request({ external: [], linked: [] }) })),
    ).toEqual({ ok: true, report: { required: 'none', reason: 'the PR body links no issue' } });
  });

  it('does not check an external author PR: the external PR rules apply instead', () => {
    for (const authorTier of ['vetted', 'unvetted'] as const) {
      expect(evaluateExternalRequest(input({ authorTier }))).toMatchObject({
        ok: true,
        report: { required: 'none' },
      });
    }
  });

  it('refuses when GitHub could not answer, whatever the paths', () => {
    expect(
      evaluateExternalRequest(
        input({ changedPaths: ['lib/a.ts'], requests: request({ error: 'gh api: HTTP 502' }) }),
      ),
    ).toMatchObject({ ok: false, code: 'external-request-unverified' });
  });

  it('refuses an external request whose changed paths are unknown', () => {
    expect(evaluateExternalRequest(input({ changedPaths: null }))).toMatchObject({
      ok: false,
      code: 'external-request-unverified',
    });
  });

  it('refuses an adopted issue that names no source when a hard-block path is touched', () => {
    const result = evaluateExternalRequest(
      input({
        requests: request({
          external: [],
          unresolved: [
            {
              number: 333,
              reason: 'is labelled `adopted` but names no source (`Adopted from #<n>`)',
            },
          ],
        }),
      }),
    );
    expect(result).toMatchObject({ ok: false, code: 'external-request-unresolved' });
    if (!result.ok) expect(result.detail).toContain('Add a line `Adopted from #<n>`');
    // No hard-block path: nothing to decide.
    expect(
      evaluateExternalRequest(
        input({
          changedPaths: ['lib/a.ts'],
          requests: request({ external: [], unresolved: [{ number: 333, reason: 'x' }] }),
        }),
      ).ok,
    ).toBe(true);
  });

  it('names the whole adoption chain of a derived issue', () => {
    const result = evaluateExternalRequest(
      input({
        requests: request({
          linked: [333],
          external: [
            {
              chain: [333, 331],
              source: 331,
              sourceIsPull: false,
              author: 'SHAREN',
              via: 'Closes #333',
            },
          ],
        }),
        changedPaths: ['messages/en/a.ts', 'lib/mcp/server.ts'],
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.detail).toContain('#331 by SHAREN (via #333), linked by `Closes #333`');
    }
  });
});
