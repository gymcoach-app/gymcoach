import { describe, expect, it } from 'vitest';
import {
  type ExternalCommit,
  effectiveTier,
  externalGroupB,
  isGroupA,
  isGroupB,
  isHardBlock,
  leastTrusted,
  lensCoverage,
  normaliseLens,
  requiredLenses,
  translatedLocale,
  trustTier,
} from './lenses';

const rules = (files: string[], tier: 'maintainer' | 'vetted' | 'unvetted' = 'maintainer') =>
  requiredLenses({ files, tier }).map((r) => (r.advisory ? `${r.rule}?` : r.rule));

describe('review lens routing', () => {
  it('base rule: every PR needs correctness or tests', () => {
    expect(rules(['lib/stats.ts'])).toEqual(['base']);
    const [base] = requiredLenses({ files: [], tier: 'maintainer' });
    expect(base!.anyOf).toEqual(['correctness', 'tests']);
  });

  it('group A rule: security and threat-model, required for external authors only', () => {
    for (const tier of ['vetted', 'unvetted'] as const) {
      expect(rules(['lib/mcp/tools.ts'], tier)).toEqual([
        'base',
        'group-a-security',
        'group-a-threat-model',
        'external-security',
      ]);
    }
    // docs/loops/10 sets these conditions for external PRs; a maintainer PR
    // (the loop's own work, under the charter) gets them as advice.
    expect(rules(['lib/mcp/tools.ts'])).toEqual([
      'base',
      'group-a-security?',
      'group-a-threat-model?',
    ]);
    for (const path of [
      'lib/auth.ts',
      'lib/auth/session.ts',
      'lib/api.ts',
      'lib/rate-limit.ts',
      'app/api/mcp-tokens/route.ts',
      'app/api/backup/route.ts',
      'app/api/history/csv/route.ts',
      'lib/llm/index.ts',
      'lib/prompts/coach.ts',
      'prisma/schema.prisma',
      'prisma/migrations/1_init/migration.sql',
      'messages/en/common.ts',
      'i18n/config.ts',
    ]) {
      expect(isGroupA(path), path).toBe(true);
    }
    for (const path of [
      'lib/apiary.ts',
      'lib/coach.ts',
      'prisma/seed.ts',
      'app/api/locale/route.ts',
    ]) {
      expect(isGroupA(path), path).toBe(false);
    }
  });

  it('group A lenses are required on our own PR that implements an external request', () => {
    const withRequest = (files: string[]) =>
      requiredLenses({ files, tier: 'maintainer', externalRequest: true }).map((r) =>
        r.advisory ? `${r.rule}?` : r.rule,
      );
    expect(withRequest(['messages/fr/a.ts'])).toEqual([
      'base',
      'group-a-security',
      'group-a-threat-model',
      'translation-quality?',
    ]);
    // No group A path: nothing more than the base rule.
    expect(withRequest(['lib/stats.ts', '.env.example'])).toEqual(['base']);
  });

  it('classifies group B paths of docs/loops/10, and group A or B as hard-block', () => {
    for (const path of [
      '.github/workflows/ci.yml',
      'scripts/verify.sh',
      '.claude/skills/ship-pr/SKILL.md',
      'automation/publish/gate.ts',
      'CLAUDE.md',
      'docs/loops/10-external-contributions.md',
      'Dockerfile',
      'docker-compose.prod.yml',
      'deploy/docker-compose.yml',
      '.dockerignore',
      '.gitignore',
      '.env.example',
      'middleware.ts',
      'package.json',
      'package-lock.json',
      '.npmrc',
      '.nvmrc',
      'next.config.js',
      'vitest.config.ts',
      'vitest.integration.config.ts',
      'vitest.setup.ts',
      'playwright.config.ts',
      'prisma.config.ts',
      '.eslintrc.json',
      'tsconfig.json',
      'postcss.config.js',
      'tailwind.config.ts',
      '.coderabbit.yaml',
    ]) {
      expect(isGroupB(path), path).toBe(true);
      expect(isHardBlock(path), path).toBe(true);
    }
    for (const path of [
      'docs/guide.md',
      'README.md',
      'lib/package.json.ts',
      'app/middleware-helpers.ts',
      'changelog.d/1-x.md',
      'components/scripts/a.tsx',
    ]) {
      expect(isGroupB(path), path).toBe(false);
      expect(isHardBlock(path), path).toBe(false);
    }
    expect(isHardBlock('lib/mcp/server.ts')).toBe(true);
  });

  it('external rule: a non-maintainer author always needs security', () => {
    expect(rules(['lib/stats.ts'], 'vetted')).toEqual(['base', 'external-security']);
    expect(rules(['lib/stats.ts'], 'unvetted')).toEqual(['base', 'external-security']);
  });

  it('docs rule: a docs-only PR needs docs-accuracy as well', () => {
    expect(rules(['docs/faq.md', 'README.md', 'changelog.d/1-x.md'])).toEqual([
      'base',
      'docs-accuracy',
    ]);
    // One code file makes it a code PR.
    expect(rules(['docs/faq.md', 'lib/stats.ts'])).toEqual(['base']);
    // A non-markdown file under docs/ is still docs.
    expect(rules(['docs/media/shot.png'])).toEqual(['base', 'docs-accuracy']);
    // An empty diff is not a docs-only PR (every() is true on no files).
    expect(rules([])).toEqual(['base']);
  });

  it('translation rule: required for an external author, advisory for a maintainer', () => {
    expect(translatedLocale('messages/es/common.ts')).toBe('es');
    expect(translatedLocale('messages/en/common.ts')).toBeNull();
    expect(translatedLocale('i18n/exercise-names.ts')).toBeNull();
    expect(rules(['messages/es/common.ts'], 'unvetted')).toEqual([
      'base',
      'group-a-security',
      'group-a-threat-model',
      'external-security',
      'translation-quality',
    ]);
    expect(rules(['messages/es/common.ts'])).toContain('translation-quality?');
    expect(rules(['messages/en/common.ts'], 'unvetted')).not.toContain('translation-quality');
  });

  it('normalises lens names to the spellings past records used', () => {
    expect(normaliseLens(' Security ')).toBe('security');
    expect(normaliseLens('backdoor-egress')).toBe('security');
    expect(normaliseLens('egress-backdoor')).toBe('security');
    expect(normaliseLens('egress')).toBe('security');
    expect(normaliseLens('docs')).toBe('docs-accuracy');
    expect(normaliseLens('Test')).toBe('tests');
    expect(normaliseLens('regression')).toBe('regression');
  });

  it('reports uncovered groups, enforced and advisory apart', () => {
    const external = requiredLenses({ files: ['messages/es/common.ts'], tier: 'unvetted' });
    const ext = lensCoverage(external, ['Tests', 'security']);
    expect(ext.missing.map((r) => r.rule)).toEqual(['group-a-threat-model', 'translation-quality']);
    expect(ext.advisoryMissing).toEqual([]);
    const reqs = requiredLenses({ files: ['messages/es/common.ts'], tier: 'maintainer' });
    const own = lensCoverage(reqs, ['Tests', 'security']);
    expect(own.missing).toEqual([]);
    expect(own.advisoryMissing.map((r) => r.rule)).toEqual([
      'group-a-threat-model',
      'translation-quality',
    ]);
    // An unknown lens name satisfies nothing.
    expect(lensCoverage(reqs.slice(0, 1), ['i18n']).missing).toHaveLength(1);
  });

  it('fails closed on the trust tier', () => {
    const maintainers = [{ id: 16043912 }];
    expect(trustTier({ login: 'JulienAu', id: 16043912 }, maintainers)).toBe('maintainer');
    // A maintainer login on another account id is not a maintainer.
    expect(trustTier({ login: 'JulienAu', id: 1 }, maintainers)).toBe('unvetted');
    expect(trustTier(null, maintainers)).toBe('unvetted');
    expect(trustTier({ login: 'Retsumdk', id: 2 }, maintainers, ['Retsumdk'])).toBe('vetted');
  });

  describe('commit authors (#521)', () => {
    const SHA = 'f'.repeat(40);
    const stranger: ExternalCommit = { sha: SHA, author: 'stranger', tier: 'unvetted' };
    const friend: ExternalCommit = { sha: SHA, author: 'Retsumdk', tier: 'vetted' };
    const routed = (files: string[], externalCommits: ExternalCommit[]) =>
      requiredLenses({ files, tier: 'maintainer', externalCommits }).map((r) =>
        r.advisory ? `${r.rule}?` : r.rule,
      );

    it('takes the least trusted tier', () => {
      expect(leastTrusted('maintainer')).toBe('maintainer');
      expect(leastTrusted('maintainer', 'vetted')).toBe('vetted');
      expect(leastTrusted('vetted', 'maintainer', 'unvetted')).toBe('unvetted');
      expect(effectiveTier('maintainer', [])).toBe('maintainer');
      expect(effectiveTier('maintainer', [friend])).toBe('vetted');
      expect(effectiveTier('vetted', [friend, stranger])).toBe('unvetted');
    });

    it('routes a maintainer PR carrying an external commit as an external PR', () => {
      expect(routed(['lib/mcp/tools.ts', 'messages/es/a.ts'], [stranger])).toEqual([
        'base',
        'group-a-security',
        'group-a-threat-model',
        'external-security',
        'translation-quality',
      ]);
      const reqs = requiredLenses({
        files: ['lib/mcp/tools.ts'],
        tier: 'maintainer',
        externalCommits: [stranger],
      });
      expect(reqs.find((r) => r.rule === 'external-security')!.reason).toContain(
        `${SHA.slice(0, 12)} by stranger, tier unvetted`,
      );
      expect(reqs.find((r) => r.rule === 'group-a-security')!.reason).toContain(
        'carries commits by non-maintainers',
      );
    });

    it('leaves a maintainer PR with maintainer commits as it was', () => {
      for (const files of [['lib/mcp/tools.ts'], ['messages/es/a.ts'], ['docs/a.md'], []]) {
        expect(requiredLenses({ files, tier: 'maintainer', externalCommits: [] })).toEqual(
          requiredLenses({ files, tier: 'maintainer' }),
        );
      }
    });

    it('keeps the author reason unchanged for an external author', () => {
      const [, ext] = requiredLenses({ files: ['lib/a.ts'], tier: 'vetted' });
      expect(ext!.reason).toBe('the author is not a maintainer (tier vetted)');
    });
  });

  describe('group B refusal (#521)', () => {
    const commit: ExternalCommit = { sha: 'e'.repeat(40), author: 'f1dot4', tier: 'unvetted' };

    it('refuses group B for any external author, vetted included', () => {
      for (const tier of ['vetted', 'unvetted'] as const) {
        const hit = externalGroupB({ files: ['lib/a.ts', 'package.json'], tier });
        expect(hit?.paths).toEqual(['package.json']);
        expect(hit?.reason).toContain('human-merge only');
      }
    });

    it('refuses group B on a maintainer PR that carries an external commit', () => {
      const hit = externalGroupB({
        files: ['automation/publish/gate.ts'],
        tier: 'maintainer',
        externalCommits: [commit],
      });
      expect(hit?.paths).toEqual(['automation/publish/gate.ts']);
      expect(hit?.reason).toContain('by f1dot4');
    });

    it('never applies to maintainer work or to a PR without group B paths', () => {
      expect(
        externalGroupB({ files: ['automation/publish/gate.ts'], tier: 'maintainer' }),
      ).toBeNull();
      expect(externalGroupB({ files: ['lib/mcp/a.ts', 'docs/a.md'], tier: 'unvetted' })).toBeNull();
    });
  });
});
