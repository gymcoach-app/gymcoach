import { z } from 'zod';

// Per-domain write scopes of an MCP access token (issue #331). A token holds
// a set of them; every write tool requires exactly one. Read tools require
// none. This module has no server-only import on purpose: the token API, the
// MCP server and the settings UI all share it.
//
// - programs:write   program authoring tools
// - equipment:write  gym inventory tools and the historical equipment backfill
// - profile:write    update_user_properties (bodyweight)
// - sessions:write   log_session, the append-only session and set write. It
//                    was reserved, and not grantable, until that tool shipped
//                    (a scope is grantable once a tool uses it, see
//                    GYMCOACH_MCP_GRANTABLE_SCOPES in lib/mcp/server.ts)
//
// Adding a scope here never widens an existing token: a token only holds what
// was granted when it was created, or what the 20261208120000 migration
// backfilled from the old canWrite flag (MCP_LEGACY_WRITE_SCOPES).
export const MCP_SCOPES = [
  'programs:write',
  'equipment:write',
  'profile:write',
  'sessions:write',
  'sessions:edit',
] as const;

export type McpScope = (typeof MCP_SCOPES)[number];

export const mcpScopeSchema = z.enum(MCP_SCOPES);

// What the deprecated canWrite boolean stood for before scopes: every write
// tool that existed then. sessions:write is deliberately absent, so no token
// issued under the boolean can ever write sessions.
export const MCP_LEGACY_WRITE_SCOPES = [
  'programs:write',
  'equipment:write',
  'profile:write',
] as const satisfies readonly McpScope[];

function sortMcpScopes(scopes: readonly string[]): McpScope[] {
  return MCP_SCOPES.filter((scope) => scopes.includes(scope));
}

// A well-formed scope set: known scopes only (an unknown string is a
// validation error, never ignored), no duplicates, canonical order. The token
// API narrows it further to the scopes that can be granted today.
export const mcpScopeSetSchema = z
  .array(mcpScopeSchema)
  .max(MCP_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, {
    message: 'Duplicate scope.',
  })
  .transform((scopes) => sortMcpScopes(scopes));

// Scopes as stored (a Postgres text[]) to scopes as enforced. Fails closed: a
// value this version does not know (written by a newer version before a
// rollback, or by hand) grants nothing instead of being trusted, and so does
// a missing value (the column is NOT NULL, but a null must not become a 500).
export function parseStoredMcpScopes(stored: readonly string[] | null | undefined): McpScope[] {
  return Array.isArray(stored) ? sortMcpScopes(stored) : [];
}

// Value written to the deprecated McpAccessToken.canWrite column. Nothing
// reads it any more; it is kept in sync only so that rolling back to a
// version that still enforces the boolean cannot widen a token: it is true
// only when the token holds every scope the boolean used to grant.
export function legacyCanWriteFor(scopes: readonly McpScope[]): boolean {
  return MCP_LEGACY_WRITE_SCOPES.every((scope) => scopes.includes(scope));
}
