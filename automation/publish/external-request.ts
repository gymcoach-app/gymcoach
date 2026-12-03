import { type TrustTier, hardBlockDirectory, isHardBlock } from '@/automation/review/lenses';
import {
  type AuthorizationEvidence,
  type ParsedAuthorizations,
  coversPath,
} from '@/automation/review/authorization';

// An external request on a hard-block path (#596 part B; rule 2 of "External
// issues", docs/loops/10-external-contributions.md). Pure: the merge gate
// (gate.ts) calls evaluateExternalRequest with what external-request-collect.ts
// read from GitHub.
//
// The rule: when a PR of ours implements an external author's request and its
// correct implementation touches a hard-block path (group A or B), the work is
// human-only. #346, #565 and #568 were merged without that check; the rule
// lived in prose. The gate now refuses such a PR unless an authorization by the
// operator is recorded on it (automation/review/authorize.ts) for every
// hard-block path it touches.
//
// How the link is found (deterministic, from GitHub):
// - the PR body's `Closes`, `Fixes`, `Resolves` (any tense) and `Refs` links,
//   and `Adopted from`: `#n`, `gymcoach-app/gymcoach#n` or the issue URL;
// - each linked issue (or PR) is read from the API. Its author decides: not a
//   maintainer account (matched on the numeric id, like every trust check of
//   the gate; a deleted author counts as external) means an external request;
// - an issue by a maintainer is followed to its source when its body carries
//   the derivation marker, a line `Adopted from #n` (#333 already reads
//   "Adopted from #331"). Up to MAX_DEPTH hops;
// - an issue by a maintainer labelled `adopted` that names no source is not
//   guessed at: the gate refuses until the marker is added.
// A maintainer issue's own `Refs` links are not followed: a batch issue names
// many issues, and only the marker says "this came from that request".
//
// The `messages/**` exception (operator, 2026-11-25) keeps its conditions: when
// every hard-block path is under `messages/`, no authorization is needed, and
// the egress/backdoor and threat-model lenses become required through lens
// routing (lenses.ts, `externalRequest`), not here. The rollback tag before the
// merge stays a step of the ship-pr skill, as for every group A merge; the gate
// does not read tags.
//
// Only our own PRs are checked: an external author's PR is governed by the
// hard-block rules for external PRs (lens routing and the vetting passes).
//
// Limits: the loop and the operator share one GitHub account, so a recorded
// authorization proves the loop wrote it, not that the operator said it. The
// check prevents slips, not forgery.

export const MAX_DEPTH = 3;

// One linked item that leads to an external author.
export interface ExternalLink {
  // The PR body's link, then each `Adopted from` hop, ending at the source.
  chain: number[];
  source: number;
  // The external author's login; null when GitHub no longer knows the user.
  author: string | null;
  // How the PR body names the first item, e.g. `Closes #557`.
  via: string;
}

export interface ExternalRequestEvidence {
  // Every issue or PR number the PR body links, in order.
  linked: number[];
  external: ExternalLink[];
  // Maintainer issues on a link chain that say they came from elsewhere but do
  // not say from where, or chains longer than MAX_DEPTH.
  unresolved: { number: number; reason: string }[];
  // Set when GitHub could not answer. The gate refuses: it never guesses.
  error: string | null;
}

export type ExternalRequestRefusalCode =
  | 'external-request-unverified'
  | 'external-request-unresolved'
  | 'external-request-unauthorized';

export type ExternalRequestReport =
  | { required: 'none'; reason: string }
  | {
      required: 'lenses';
      reason: string;
      requests: ExternalLink[];
      hardBlockPaths: string[];
    }
  | {
      required: 'authorization';
      reason: string;
      requests: ExternalLink[];
      hardBlockPaths: string[];
      // The comments whose paths cover the hard-block paths.
      authorizations: AuthorizationEvidence[];
    };

export type ExternalRequestResult =
  | { ok: true; report: ExternalRequestReport }
  | { ok: false; code: ExternalRequestRefusalCode; detail: string };

export interface ExternalRequestInput {
  pr: number;
  authorTier: TrustTier;
  // The paths the approved SHA changes, or null when git could not read them.
  changedPaths: readonly string[] | null;
  requests: ExternalRequestEvidence;
  authorizations: ParsedAuthorizations;
}

const MESSAGES = 'messages/';

// Pure: the hard-block paths among the changed ones.
export function hardBlockPaths(paths: readonly string[]): string[] {
  return paths.filter(isHardBlock);
}

// Pure: whether every hard-block path is under messages/ (the 2026-11-25
// exception). False for none.
export function messagesOnly(hardBlock: readonly string[]): boolean {
  return hardBlock.length > 0 && hardBlock.every((p) => p.startsWith(MESSAGES));
}

const ISSUE_REF = String.raw`(?:https://github\.com/gymcoach-app/gymcoach/(?:issues|pull)/|gymcoach-app/gymcoach#|#)(\d+)\b`;
const KEYWORD = String.raw`\b(close[sd]?|fix(?:e[sd])?|resolve[sd]?|refs?|adopted\s+from)\b:?\s+`;
const LIST_SEP = String.raw`\s*(?:,|\band\b)\s*`;

// Pure: the links of a body, in order, each with the phrase that made it.
// A keyword may take a list (`Refs #1, #2 and #3`).
export function parseLinks(body: string): { number: number; via: string }[] {
  const out: { number: number; via: string }[] = [];
  const re = new RegExp(`${KEYWORD}(${ISSUE_REF}(?:${LIST_SEP}${ISSUE_REF})*)`, 'gi');
  for (const match of body.matchAll(re)) {
    const keyword = match[1]!.replace(/\s+/g, ' ');
    for (const ref of match[2]!.matchAll(new RegExp(ISSUE_REF, 'gi'))) {
      const number = Number(ref[1]);
      if (!out.some((l) => l.number === number)) {
        out.push({ number, via: `${keyword} #${number}` });
      }
    }
  }
  return out;
}

// Pure: the derivation marker of an issue body, `Adopted from #n`.
export function parseAdoptedFrom(body: string): number[] {
  return parseLinks(body)
    .filter((l) => /^adopted from/i.test(l.via))
    .map((l) => l.number);
}

export function describeRequest(r: ExternalLink): string {
  const hops =
    r.chain.length > 1
      ? ` (via ${r.chain
          .slice(0, -1)
          .map((n) => `#${n}`)
          .join(' -> ')}, adopted from it)`
      : '';
  return `#${r.source} by ${r.author ?? 'a deleted account'}${hops}, linked by \`${r.via}\``;
}

// The scope to put to the operator: a path under a hard-block directory as
// that directory (`lib/llm/**`), any other path as itself. Exact paths are
// stricter (a later file in the directory is then refused too); either may be
// recorded, as long as it is what the operator agreed to.
export function suggestedPatterns(paths: readonly string[]): string[] {
  return [
    ...new Set(
      paths.map((p) => {
        const dir = hardBlockDirectory(p);
        return dir ? `${dir}**` : p;
      }),
    ),
  ];
}

// The command that records an authorization, quoted so a shell takes each
// argument whole.
export function authorizeCommand(pr: number, paths: readonly string[]): string {
  return `npx tsx automation/review/authorize.ts ${pr} --paths '${suggestedPatterns(paths).join(',')}' --words "<the operator's words, verbatim>" --date <YYYY-MM-DD>`;
}

const POLICY = 'rule 2 of "External issues", docs/loops/10-external-contributions.md';

export function evaluateExternalRequest(input: ExternalRequestInput): ExternalRequestResult {
  const { pr, authorTier, changedPaths, requests, authorizations } = input;
  if (authorTier !== 'maintainer') {
    return {
      ok: true,
      report: {
        required: 'none',
        reason: `the author is not a maintainer (tier ${authorTier}): the hard-block rules for external PRs apply instead (lens routing, "Hard-block paths" in docs/loops/10-external-contributions.md)`,
      },
    };
  }
  const no = (code: ExternalRequestRefusalCode, detail: string): ExternalRequestResult => ({
    ok: false,
    code,
    detail,
  });
  if (requests.error !== null) {
    return no(
      'external-request-unverified',
      `could not read the issues PR #${pr} links (${requests.error}), so whether it implements an external request is unknown`,
    );
  }
  const linkedSomewhere = requests.external.length > 0 || requests.unresolved.length > 0;
  if (!linkedSomewhere) {
    return {
      ok: true,
      report: {
        required: 'none',
        reason:
          requests.linked.length === 0
            ? 'the PR body links no issue'
            : `no linked issue (${requests.linked.map((n) => `#${n}`).join(', ')}) leads to an external author`,
      },
    };
  }
  if (changedPaths === null) {
    return no(
      'external-request-unverified',
      `PR #${pr} implements an external request, and the paths it changes could not be read, so whether it touches a hard-block path is unknown`,
    );
  }
  const hardBlock = hardBlockPaths(changedPaths);
  if (hardBlock.length === 0) {
    return {
      ok: true,
      report: {
        required: 'none',
        reason: `implements an external request (${requests.external.map(describeRequest).join('; ') || 'unresolved'}) and touches no hard-block path`,
      },
    };
  }
  if (requests.unresolved.length > 0) {
    return no(
      'external-request-unresolved',
      `PR #${pr} touches hard-block paths (${summarise(hardBlock)}) and links ${requests.unresolved
        .map((u) => `#${u.number}, which ${u.reason}`)
        .join(
          '; ',
        )}. Add a line \`Adopted from #<n>\` naming the external issue to that issue's body (or remove the \`adopted\` label if it came from no one else), then run the merge gate again`,
    );
  }
  const who = requests.external.map(describeRequest).join('; ');
  if (messagesOnly(hardBlock)) {
    return {
      ok: true,
      report: {
        required: 'lenses',
        reason: `implements an external request (${who}) whose only hard-block paths are under messages/ (operator, 2026-11-25): no authorization needed; the egress/backdoor and threat-model lenses are required (lens routing) and a rollback tag goes before the merge`,
        requests: requests.external,
        hardBlockPaths: hardBlock,
      },
    };
  }
  const covering = (p: string) =>
    authorizations.records.filter((a) => a.authorization.paths.some((pat) => coversPath(pat, p)));
  const uncovered = hardBlock.filter((p) => covering(p).length === 0);
  if (uncovered.length > 0) {
    const invalid = authorizations.invalid.length
      ? ` Authorization comment(s) that do not count: ${authorizations.invalid.map((i) => `${i.commentId} (${i.reason})`).join('; ')}.`
      : '';
    const partial = authorizations.records.length
      ? ` The recorded authorization(s) (comment ${authorizations.records.map((a) => a.commentId).join(', ')}) cover the other paths.`
      : '';
    return no(
      'external-request-unauthorized',
      `PR #${pr} implements an external request: ${who}. It touches hard-block paths with no recorded authorization: ${uncovered.join(', ')}. ` +
        `By ${POLICY}, that makes it a human task; only \`messages/**\` alone is exempt.${partial}${invalid} ` +
        `If the operator agrees, record their words, then run the merge gate again: ${authorizeCommand(pr, uncovered)}`,
    );
  }
  const used = authorizations.records.filter((a) =>
    hardBlock.some((p) => a.authorization.paths.some((pat) => coversPath(pat, p))),
  );
  return {
    ok: true,
    report: {
      required: 'authorization',
      reason: `implements an external request (${who}) and touches hard-block paths (${summarise(hardBlock)}), each covered by a recorded operator authorization`,
      requests: requests.external,
      hardBlockPaths: hardBlock,
      authorizations: used,
    },
  };
}

function summarise(paths: readonly string[]): string {
  const shown = paths.slice(0, 5).join(', ');
  return paths.length > 5 ? `${shown} and ${paths.length - 5} more` : shown;
}
