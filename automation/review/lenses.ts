// Review lens routing (roadmap milestone 4): which review lenses a PR needs,
// as a pure function of the paths it changes and its author's trust tier. The
// merge gate (automation/publish/gate.ts) refuses a merge when the ready review
// records do not cover every required group; the CLI prints the groups for a
// live PR so the orchestrator dispatches the right reviewers up front.
//
//   npx tsx automation/review/lenses.ts <pr>
//
// The rules encode the practice of docs/loops/10-external-contributions.md
// (trust tiers, hard-block group A, the security lenses (a) and (d)). They only
// add requirements: no rule removes another, so a PR that hits several rules
// needs all of them. A requirement is a group of lens names, any one of which
// satisfies it.

export type TrustTier = 'maintainer' | 'vetted' | 'unvetted';

export interface LensRequirement {
  rule: string;
  // Any one of these lenses (normalised) satisfies the requirement.
  anyOf: string[];
  reason: string;
  // Advisory requirements are reported, never enforced.
  advisory: boolean;
}

export interface LensRoutingInput {
  // Every path the PR changes, including the old path of a rename.
  files: readonly string[];
  tier: TrustTier;
  // The PR is ours and implements an external author's request (#596 part B,
  // automation/publish/external-request.ts). Rule 2 of "External issues"
  // (docs/loops/10-external-contributions.md) then asks for both security
  // lenses on a group A diff, so they are required, not advisory.
  externalRequest?: boolean;
  // The commits of the approved range whose author is not a maintainer (#521,
  // automation/publish/commit-authors.ts). The least trusted of these and
  // `tier` decides, so a maintainer PR that carries an external contributor's
  // commits (an integration or fixup branch) is routed as an external PR.
  externalCommits?: readonly ExternalCommit[];
}

// A commit of the approved range whose author is not a maintainer.
export interface ExternalCommit {
  sha: string;
  // The GitHub login the commit is attributed to, or its author email when
  // GitHub links no account.
  author: string;
  tier: TrustTier;
}

const TIER_RANK: Record<TrustTier, number> = { maintainer: 2, vetted: 1, unvetted: 0 };

// The least trusted of the given tiers: the one the rules apply.
export function leastTrusted(first: TrustTier, ...rest: readonly TrustTier[]): TrustTier {
  return rest.reduce((a, b) => (TIER_RANK[b] < TIER_RANK[a] ? b : a), first);
}

// The tier the rules apply to a PR: its author's, lowered by the author of any
// commit it carries.
export function effectiveTier(tier: TrustTier, externalCommits: readonly ExternalCommit[] = []) {
  return leastTrusted(tier, ...externalCommits.map((c) => c.tier));
}

// Why a PR is routed as external: its author, its commits, or both. The
// commits are named only when they lower the tier below the author's.
function externalWhy(tier: TrustTier, externalCommits: readonly ExternalCommit[]): string {
  const parts: string[] = [];
  if (tier !== 'maintainer') parts.push(`the author is not a maintainer (tier ${tier})`);
  if (effectiveTier(tier, externalCommits) !== tier) {
    parts.push(`it carries commits by non-maintainers (${summariseCommits(externalCommits)})`);
  }
  return parts.join('; ');
}

function summariseCommits(commits: readonly ExternalCommit[]): string {
  return summarise(commits.map((c) => `${c.sha.slice(0, 12)} by ${c.author}, tier ${c.tier}`));
}

// Hard-block group A (docs/loops/10-external-contributions.md, "Group A -
// security-sensitive code"). Prefix entries end with `/` or are the start of
// a glob such as `lib/auth*`; exact entries name one file.
const GROUP_A_PREFIXES = [
  'lib/auth',
  'lib/mcp/',
  'lib/rate-limit',
  'app/api/mcp-tokens/',
  'app/api/backup/',
  'app/api/history/csv/',
  'lib/llm/',
  'lib/prompts/',
  'prisma/migrations/',
  'messages/',
  'i18n/',
] as const;
const GROUP_A_FILES = ['lib/api.ts', 'prisma/schema.prisma'] as const;

export function isGroupA(path: string): boolean {
  return (
    (GROUP_A_FILES as readonly string[]).includes(path) ||
    GROUP_A_PREFIXES.some((prefix) => path.startsWith(prefix))
  );
}

// Hard-block group B (docs/loops/10-external-contributions.md, "Group B -
// loop-steering and build / supply chain"). Directory prefixes; files named at
// the repository root; and container, ignore and env files matched on their
// name anywhere, which is stricter than the policy's root-level globs.
const GROUP_B_PREFIXES = [
  '.github/',
  'scripts/',
  '.claude/',
  'automation/',
  'docs/loops/',
] as const;
const GROUP_B_ROOT_FILES = [
  'CLAUDE.md',
  'middleware.ts',
  'package.json',
  'package-lock.json',
  '.npmrc',
  '.nvmrc',
  'next.config.js',
  'vitest.setup.ts',
  'playwright.config.ts',
  'prisma.config.ts',
  '.eslintrc.json',
  'tsconfig.json',
  'postcss.config.js',
  'tailwind.config.ts',
  '.coderabbit.yaml',
] as const;

export function isGroupB(path: string): boolean {
  if (GROUP_B_PREFIXES.some((prefix) => path.startsWith(prefix))) return true;
  if ((GROUP_B_ROOT_FILES as readonly string[]).includes(path)) return true;
  if (/^vitest[^/]*\.config\.ts$/.test(path)) return true;
  const name = path.slice(path.lastIndexOf('/') + 1);
  return (
    name.startsWith('Dockerfile') ||
    name.startsWith('docker-compose') ||
    name === '.dockerignore' ||
    name === '.gitignore' ||
    name.startsWith('.env')
  );
}

// Any hard-block path, group A or B.
export function isHardBlock(path: string): boolean {
  return isGroupA(path) || isGroupB(path);
}

// The hard-block directory a path is under (`lib/llm/`, `messages/`, ...), or
// null for a file matched by name or by a glob such as `lib/auth*`.
export function hardBlockDirectory(path: string): string | null {
  return (
    [...GROUP_A_PREFIXES, ...GROUP_B_PREFIXES].find(
      (prefix) => prefix.endsWith('/') && path.startsWith(prefix),
    ) ?? null
  );
}

export function isDocsPath(path: string): boolean {
  return path.startsWith('docs/') || path.toLowerCase().endsWith('.md');
}

// A translated catalog module: messages/<locale>/..., any locale but en.
export function translatedLocale(path: string): string | null {
  const match = /^messages\/([^/]+)\//.exec(path);
  return match && match[1] !== 'en' ? match[1]! : null;
}

// Spellings that past records used for the same lens. Lowercase and trimmed
// before the lookup; anything not listed stays as written, so an unknown name
// never satisfies a requirement by accident.
const LENS_ALIASES: Record<string, string> = {
  'egress-backdoor': 'security',
  'backdoor-egress': 'security',
  egress: 'security',
  docs: 'docs-accuracy',
  test: 'tests',
};

export function normaliseLens(lens: string): string {
  const key = lens.trim().toLowerCase();
  return LENS_ALIASES[key] ?? key;
}

export function requiredLenses({
  files,
  tier,
  externalRequest = false,
  externalCommits = [],
}: LensRoutingInput): LensRequirement[] {
  const external = effectiveTier(tier, externalCommits) !== 'maintainer';
  // Only commits make it external: say so wherever the author alone is named.
  const byCommits = external && tier === 'maintainer';
  const out: LensRequirement[] = [
    {
      rule: 'base',
      anyOf: ['correctness', 'tests'],
      reason: 'every PR needs a correctness or tests review',
      advisory: false,
    },
  ];
  const groupA = files.filter(isGroupA);
  if (groupA.length > 0) {
    // docs/loops/10 sets the group A conditions for external PRs, and for our
    // own PRs that implement an external request (rule 2 of "External
    // issues"); the loop's other work on these paths is governed by the
    // charter, so for a maintainer both lenses are otherwise advisory.
    const required = external || externalRequest;
    const reason = `touches group A paths (${summarise(groupA)})${byCommits ? `; ${externalWhy(tier, externalCommits)}` : external ? '' : externalRequest ? '; implements an external request (rule 2 of "External issues")' : '; advisory for a maintainer'}`;
    out.push(
      { rule: 'group-a-security', anyOf: ['security'], reason, advisory: !required },
      { rule: 'group-a-threat-model', anyOf: ['threat-model'], reason, advisory: !required },
    );
  }
  if (external) {
    out.push({
      rule: 'external-security',
      anyOf: ['security'],
      reason: externalWhy(tier, externalCommits),
      advisory: false,
    });
  }
  if (files.length > 0 && files.every(isDocsPath)) {
    out.push({
      rule: 'docs-accuracy',
      anyOf: ['docs-accuracy'],
      reason: 'a docs-only PR is reviewed against the code it describes',
      advisory: false,
    });
  }
  const locales = [...new Set(files.map(translatedLocale).filter((l): l is string => l !== null))];
  if (locales.length > 0) {
    out.push({
      rule: 'translation-quality',
      anyOf: ['translation-quality'],
      reason: `changes translated catalogs (${locales.sort().join(', ')})${byCommits ? `; ${externalWhy(tier, externalCommits)}` : external ? '' : '; advisory for a maintainer'}`,
      advisory: !external,
    });
  }
  return out;
}

// Group B is human-merge only for external work, whatever the reviews say
// ("Group B" in docs/loops/10-external-contributions.md; vetted status does not
// soften it). The gate refuses such a PR outright (#521): no lens can cover it.
// External means the author or any commit of the approved range is not a
// maintainer. Null when the rule does not apply.
export function externalGroupB({
  files,
  tier,
  externalCommits = [],
}: Pick<LensRoutingInput, 'files' | 'tier' | 'externalCommits'>): {
  paths: string[];
  reason: string;
} | null {
  if (effectiveTier(tier, externalCommits) === 'maintainer') return null;
  const groupB = files.filter(isGroupB);
  if (groupB.length === 0) return null;
  return {
    paths: groupB,
    reason: `touches group B paths (${summarise(groupB)}) and ${externalWhy(tier, externalCommits)}: group B is human-merge only for external work (docs/loops/10-external-contributions.md), a human merges it`,
  };
}

export interface LensCoverage {
  missing: LensRequirement[];
  advisoryMissing: LensRequirement[];
}

// Which requirements the given lenses (the union over the ready records) leave
// uncovered.
export function lensCoverage(
  requirements: readonly LensRequirement[],
  lenses: readonly string[],
): LensCoverage {
  const have = new Set(lenses.map(normaliseLens));
  const uncovered = requirements.filter((r) => !r.anyOf.some((lens) => have.has(lens)));
  return {
    missing: uncovered.filter((r) => !r.advisory),
    advisoryMissing: uncovered.filter((r) => r.advisory),
  };
}

// The trust tier for the gate. Maintainers match on the numeric user id (as
// the review-comment trust does); a missing author is unvetted. Vetted logins
// are compared on the login: the policy file lists logins, and vetted grants
// no more than unvetted in these rules.
export function trustTier(
  author: { login: string; id: number } | null,
  maintainers: readonly { id: number }[],
  vetted: readonly string[] = [],
): TrustTier {
  if (!author) return 'unvetted';
  if (maintainers.some((m) => m.id === author.id)) return 'maintainer';
  return vetted.includes(author.login) ? 'vetted' : 'unvetted';
}

function summarise(paths: readonly string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

async function main() {
  try {
    await cli();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error(`lenses.ts: ${message.split('\n')[0]}`);
    process.exit(3);
  }
}

async function cli() {
  const prArg = process.argv[2];
  if (!prArg || !/^[1-9][0-9]*$/.test(prArg)) {
    console.error('Usage: lenses.ts <pr>');
    process.exit(2);
  }
  // Loaded here, not at the top: merge.ts imports the gate, which imports
  // this module.
  const { MAINTAINERS, LOOP_COMMIT_EMAILS } = await import('@/automation/publish/checks');
  const {
    fetchPull,
    fetchChangedFiles,
    fetchRequestItem,
    readVettedLogins,
    fetchBaseTip,
    fetchComparePage,
    commitAuthorLines,
  } = await import('@/automation/publish/merge');
  const { commitAuthorEvidence } = await import('@/automation/publish/commit-authors');
  const { collectExternalRequests } = await import('@/automation/publish/external-request-collect');
  const { describeRequest } = await import('@/automation/publish/external-request');
  const { implementsExternalRequest } = await import('@/automation/publish/gate');
  const pr = Number(prArg);
  const live = fetchPull(pr);
  const files = fetchChangedFiles(pr, live.changedFileCount);
  if (files === null) {
    console.error(`Could not read every changed file of PR #${pr}; the gate would refuse.`);
    process.exit(1);
  }
  const vetted = readVettedLogins();
  const tier = trustTier(live.author, MAINTAINERS, vetted);
  console.log(
    `PR #${pr} by ${live.author?.login ?? 'unknown'} (tier ${tier}), ${files.length} file(s)`,
  );
  // The live head's commits, as the gate will read the approved head's (#521).
  const commits = commitAuthorEvidence(
    fetchComparePage,
    fetchBaseTip(),
    live.pull.headSha,
    MAINTAINERS,
    vetted,
    LOOP_COMMIT_EMAILS,
  );
  for (const line of commitAuthorLines(commits)) console.log(line);
  if (commits.error !== null) console.log('The gate would refuse: the commit authors are unknown.');
  const externalCommits = commits.external ?? [];
  const groupB = externalGroupB({ files, tier, externalCommits });
  if (groupB) console.log(`The gate will refuse: ${groupB.reason}.`);
  // Our own PR implementing an external request needs both security lenses
  // on group A paths (rule 2 of "External issues"), as the gate will require.
  const requests =
    tier === 'maintainer'
      ? collectExternalRequests(pr, live.body, fetchRequestItem, MAINTAINERS)
      : null;
  if (requests?.error) console.log(`Could not follow the linked issues: ${requests.error}`);
  for (const r of requests?.external ?? []) console.log(`External request: ${describeRequest(r)}`);
  const externalRequest = requests !== null && implementsExternalRequest(requests);
  for (const r of requiredLenses({ files, tier, externalRequest, externalCommits })) {
    const kind = r.advisory ? 'advisory' : 'required';
    console.log(`- ${kind} ${r.rule}: one of [${r.anyOf.join(', ')}] - ${r.reason}`);
  }
}

if (process.argv[1]?.endsWith('lenses.ts')) void main();
