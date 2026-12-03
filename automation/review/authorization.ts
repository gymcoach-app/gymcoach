import { z } from 'zod';
import type { Maintainer } from '@/automation/publish/checks';
import type { IssueComment } from '@/automation/review/comment';
import { isHardBlock } from '@/automation/review/lenses';

// A recorded operator authorization for hard-block paths (#596 part B). Rule 2
// of "External issues" (docs/loops/10-external-contributions.md) makes a PR of
// ours that implements an external author's request a human task when it
// touches a hard-block path; the operator may still say yes in session. The
// merge gate (automation/publish/external-request.ts) reads that yes from
// here: a PR comment posted by automation/review/authorize.ts, holding a short
// human summary, the marker below and the record as one fenced JSON block, in
// the shape of a review record (comment.ts).
//
// What it binds: the PR number and the hard-block paths the operator agreed
// to, as exact paths or `dir/**` patterns. Not the head: the operator agrees to
// a scope, so a fixup that stays inside it keeps the authorization, and one
// that adds another hard-block path is refused until that path is authorized
// too. The operator's words are quoted verbatim with the date they were said.
//
// Limits: the loop and the operator post from the same GitHub account, so the
// gate cannot tell who wrote the comment. The record prevents slips (a merge
// nobody asked about), not forgery.

export const AUTHORIZATION_MARKER = '<!-- gymcoach-authorization v1 -->';
export const AUTHORIZATION_SCHEMA_VERSION = 1;

// An exact repository path, or a directory prefix ending in `/**`. No other
// wildcard, no absolute path, no `..` segment.
const pathPattern = z
  .string()
  .min(1)
  .max(300)
  .refine(
    (p) =>
      !p.startsWith('/') &&
      !p.split('/').some((seg) => seg === '..' || seg === '.' || seg === '') &&
      !p.replace(/\/\*\*$/, '').includes('*'),
    'an exact path or a directory followed by /**',
  );

const isoDate = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'a date as YYYY-MM-DD')
  .refine((d) => !Number.isNaN(Date.parse(`${d}T00:00:00Z`)), 'a real date');

export const authorizationSchema = z
  .object({
    schemaVersion: z.literal(AUTHORIZATION_SCHEMA_VERSION),
    pr: z.number().int().positive(),
    paths: z.array(pathPattern).min(1).max(200),
    // The operator's words, verbatim, in the language they were written.
    operatorWords: z.string().trim().min(1).max(2000),
    // When the operator said them.
    operatorDate: isoDate,
    recordedAt: z.string().datetime({ offset: true }),
  })
  .strict();
export type Authorization = z.infer<typeof authorizationSchema>;

// Whether one authorized entry covers a path.
export function coversPath(pattern: string, path: string): boolean {
  if (pattern.endsWith('/**')) return path.startsWith(pattern.slice(0, -2));
  return pattern === path;
}

// Whether an authorized entry names a hard-block path: an exact path that is
// one, or a `dir/**` pattern under which any file would be one. A broader
// pattern (`lib/**`) would authorize paths the operator was never asked about.
export function isHardBlockPattern(pattern: string): boolean {
  return isHardBlock(pattern.endsWith('/**') ? `${pattern.slice(0, -2)}x` : pattern);
}

export function formatAuthorizationComment(a: Authorization): string {
  return [
    `**Operator authorization** for hard-block paths on PR #${a.pr} (said ${a.operatorDate})`,
    '',
    `Paths: ${a.paths.map((p) => `\`${p}\``).join(', ')}.`,
    '',
    'Operator, verbatim:',
    '',
    ...a.operatorWords.split('\n').map((line) => `> ${line}`),
    '',
    'Machine-readable record for the merge gate (rule 2 of "External issues", `docs/loops/10-external-contributions.md`). Posted from the account the loop and the operator share: it prevents slips, not forgery.',
    '',
    AUTHORIZATION_MARKER,
    '```json',
    JSON.stringify(a, null, 2),
    '```',
  ].join('\n');
}

export interface AuthorizationEvidence {
  commentId: number;
  author: string;
  authorization: Authorization;
}

export interface ParsedAuthorizations {
  records: AuthorizationEvidence[];
  // Maintainer comments carrying the marker that do not count, with why. They
  // only ever grant, so they never refuse a merge; the gate names them when it
  // refuses for want of an authorization.
  invalid: { commentId: number; reason: string }[];
}

const FENCE = /```json\n([\s\S]*?)\n```/;

// Reads the authorizations out of a PR's comments, with the rules of
// parseReviewComments: a maintainer author (numeric user id), never edited,
// exactly one marker, a fenced JSON block after it that validates for this PR.
// Stricter than a review record: the whole body must be exactly what
// authorize.ts posts for that record (so the quoted words a reader sees are
// the recorded ones), and every path must be a hard-block one.
export function parseAuthorizationComments(
  comments: IssueComment[],
  pr: number,
  maintainers: readonly Maintainer[],
): ParsedAuthorizations {
  const records: AuthorizationEvidence[] = [];
  const invalid: ParsedAuthorizations['invalid'] = [];
  for (const comment of [...comments].sort((a, b) => a.id - b.id)) {
    const maintainer = maintainers.find((m) => m.id === comment.authorId);
    if (!maintainer) continue;
    const parts = comment.body.split(AUTHORIZATION_MARKER);
    if (parts.length === 1) continue;
    const bad = (reason: string) => invalid.push({ commentId: comment.id, reason });
    if (comment.updatedAt !== comment.createdAt) {
      bad('the comment was edited after posting');
      continue;
    }
    if (parts.length > 2) {
      bad('more than one authorization marker');
      continue;
    }
    const fenced = FENCE.exec(parts[1]!.replace(/\r\n/g, '\n'));
    if (!fenced) {
      bad('no fenced json block after the marker');
      continue;
    }
    let json: unknown;
    try {
      json = JSON.parse(fenced[1]!);
    } catch {
      bad('the json block does not parse');
      continue;
    }
    const parsed = authorizationSchema.safeParse(json);
    if (!parsed.success) {
      bad(
        `schema: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(root)'} ${i.message}`).join('; ')}`,
      );
      continue;
    }
    if (parsed.data.pr !== pr) {
      bad(`authorization is for PR #${parsed.data.pr}, not #${pr}`);
      continue;
    }
    const broad = parsed.data.paths.filter((p) => !isHardBlockPattern(p));
    if (broad.length > 0) {
      bad(`not hard-block path(s): ${broad.join(', ')}`);
      continue;
    }
    if (comment.body.replace(/\r\n/g, '\n') !== formatAuthorizationComment(parsed.data)) {
      bad('the body is not the one authorize.ts writes for this record');
      continue;
    }
    records.push({ commentId: comment.id, author: maintainer.login, authorization: parsed.data });
  }
  return { records, invalid };
}
