import { z } from 'zod';

// Per-domain write scopes of an MCP access token (issue #331). A token holds
// a set of them; every write tool requires exactly one. Read tools require
// none. This module has no server-only import on purpose: the token API, the
// MCP server and the settings UI all share it.
//
// - programs:write   program authoring tools
// - equipment:write  gym inventory tools and the historical equipment backfill
// - profile:write    update_user_properties (bodyweight)
// - sessions:write   reserved for session and set writes; no tool uses it yet
//
// Adding a scope here never widens an existing token: a token only holds what
// was granted when it was created, or what the 20261208120000 migration
// backfilled from the old canWrite flag (MCP_LEGACY_WRITE_SCOPES).
export const MCP_SCOPES = [
  'programs:write',
  'equipment:write',
  'profile:write',
  'sessions:write',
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

// Scope set accepted by the token API: known scopes only (an unknown string is
// a validation error, never ignored), no duplicates, canonical order.
export const mcpScopeSetSchema = z
  .array(mcpScopeSchema)
  .max(MCP_SCOPES.length)
  .refine((scopes) => new Set(scopes).size === scopes.length, {
    message: 'Duplicate scope.',
  })
  .transform((scopes) => sortMcpScopes(scopes));

// Scopes as stored (a Postgres text[]) to scopes as enforced. Fails closed: a
// value this version does not know (written by a newer version before a
// rollback, or by hand) grants nothing instead of being trusted.
export function parseStoredMcpScopes(stored: readonly string[]): McpScope[] {
  return sortMcpScopes(stored);
}

// Value written to the deprecated McpAccessToken.canWrite column. Nothing
// reads it any more; it is kept in sync only so that rolling back to a
// version that still enforces the boolean cannot widen a token: it is true
// only when the token holds every scope the boolean used to grant.
export function legacyCanWriteFor(scopes: readonly McpScope[]): boolean {
  return MCP_LEGACY_WRITE_SCOPES.every((scope) => scopes.includes(scope));
}
