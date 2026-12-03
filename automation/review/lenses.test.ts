import { describe, expect, it } from 'vitest';
import {
  isGroupA,
  isGroupB,
  isHardBlock,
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
});
