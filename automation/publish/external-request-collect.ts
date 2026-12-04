import type { Maintainer } from '@/automation/publish/checks';
import {
  type ExternalLink,
  type ExternalRequestEvidence,
  MAX_DEPTH,
  parseAdoptedFrom,
  parseLinks,
} from '@/automation/publish/external-request';

// Reads from GitHub which external requests a PR of ours implements (#596
// part B). The decision is external-request.ts's; this module only follows
// the links the PR body names, the `Adopted from #n` markers of maintainer
// issues and, one hop, the links of a maintainer PR the body names (a
// follow-up), reading each item's author and labels through the injected
// fetch.

// An issue or a PR as the issues API returns it, reduced to what the check
// reads.
export interface RequestItem {
  number: number;
  author: { login: string; id: number } | null;
  body: string;
  labels: string[];
  isPull: boolean;
}

export interface RawIssue {
  number: number;
  user: { login: string; id: number } | null;
  body: string | null;
  labels?: (string | { name?: string })[];
  pull_request?: unknown;
}

// Pure mapping of the issues API payload.
export function toRequestItem(raw: RawIssue): RequestItem {
  return {
    number: raw.number,
    author: raw.user ? { login: raw.user.login, id: raw.user.id } : null,
    body: raw.body ?? '',
    labels: (raw.labels ?? [])
      .map((l) => (typeof l === 'string' ? l : (l.name ?? '')))
      .filter((l) => l !== ''),
    isPull: raw.pull_request != null,
  };
}

export function collectExternalRequests(
  pr: number,
  prBody: string,
  fetchItem: (n: number) => RequestItem,
  maintainers: readonly Maintainer[],
): ExternalRequestEvidence {
  const links = parseLinks(prBody).filter((l) => l.number !== pr);
  const evidence: ExternalRequestEvidence = {
    linked: links.map((l) => l.number),
    external: [],
    unresolved: [],
    error: null,
  };
  const cache = new Map<number, RequestItem>();
  const read = (n: number) => {
    let item = cache.get(n);
    if (!item) {
      item = fetchItem(n);
      cache.set(n, item);
    }
    return item;
  };
  const isMaintainer = (item: RequestItem) =>
    item.author !== null && maintainers.some((m) => m.id === item.author!.id);
  try {
    for (const link of links) {
      // Depth-first along `Adopted from` (and a maintainer PR's own links,
      // once per chain), each chain ending at an external item, at a
      // maintainer item with nothing to follow, or at the depth limit.
      const walk = (chain: number[], pullHopUsed: boolean) => {
        const n = chain[chain.length - 1]!;
        const item = read(n);
        if (!isMaintainer(item)) {
          const found: ExternalLink = {
            chain,
            source: n,
            sourceIsPull: item.isPull,
            author: item.author?.login ?? null,
            via: link.via,
          };
          if (!evidence.external.some((e) => e.source === n && e.chain.join() === chain.join())) {
            evidence.external.push(found);
          }
          return;
        }
        const followPull = item.isPull && !pullHopUsed;
        const sources = (
          followPull ? parseLinks(item.body).map((l) => l.number) : parseAdoptedFrom(item.body)
        ).filter((s) => !chain.includes(s) && s !== pr);
        if (sources.length === 0) {
          if (!item.isPull && item.labels.includes('adopted')) {
            evidence.unresolved.push({
              number: n,
              reason: 'is labelled `adopted` but names no source (`Adopted from #<n>`)',
            });
          }
          return;
        }
        if (chain.length > MAX_DEPTH) {
          evidence.unresolved.push({
            number: n,
            reason: `is adopted from #${sources.join(', #')} past the ${MAX_DEPTH}-hop limit the gate follows`,
          });
          return;
        }
        for (const s of sources) walk([...chain, s], pullHopUsed || followPull);
      };
      walk([link.number], false);
    }
  } catch (err) {
    return { ...evidence, error: err instanceof Error ? err.message : String(err) };
  }
  return evidence;
}
