import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  legacyCanWriteFor,
  MCP_LEGACY_WRITE_SCOPES,
  MCP_SCOPES,
  mcpScopeSetSchema,
  parseStoredMcpScopes,
} from './scopes';

describe('MCP token scopes', () => {
  it('defines the per-domain scopes, with sessions:write outside the legacy set', () => {
    expect(MCP_SCOPES).toEqual([
      'programs:write',
      'equipment:write',
      'profile:write',
      'sessions:write',
      'sessions:edit',
    ]);
    expect(MCP_LEGACY_WRITE_SCOPES).toEqual(['programs:write', 'equipment:write', 'profile:write']);
    expect(MCP_LEGACY_WRITE_SCOPES).not.toContain('sessions:write');
  });

  it('accepts a known scope set and returns it in canonical order', () => {
    expect(mcpScopeSetSchema.parse([])).toEqual([]);
    expect(mcpScopeSetSchema.parse(['sessions:write', 'programs:write'])).toEqual([
      'programs:write',
      'sessions:write',
    ]);
    expect(mcpScopeSetSchema.parse([...MCP_SCOPES])).toEqual([...MCP_SCOPES]);
  });

  it.each([
    ['an unknown scope', ['programs:write', 'admin']],
    ['a wildcard', ['*']],
    ['a scope in another case', ['Programs:Write']],
    ['a padded scope', [' programs:write']],
    ['a duplicate', ['equipment:write', 'equipment:write']],
    ['a non-string', [1]],
    ['a string', 'programs:write'],
    ['null', null],
  ])('rejects %s', (_label, input) => {
    expect(mcpScopeSetSchema.safeParse(input).success).toBe(false);
  });

  it('reads stored scopes fail-closed: unknown values grant nothing', () => {
    expect(parseStoredMcpScopes([])).toEqual([]);
    // A missing value is no scope, not an exception.
    expect(parseStoredMcpScopes(null)).toEqual([]);
    expect(parseStoredMcpScopes(undefined)).toEqual([]);
    expect(parseStoredMcpScopes('programs:write' as unknown as string[])).toEqual([]);
    expect(parseStoredMcpScopes(['equipment:write', 'programs:write'])).toEqual([
      'programs:write',
      'equipment:write',
    ]);
    expect(parseStoredMcpScopes(['*', 'write', 'sessions:write ', 'profile:write'])).toEqual([
      'profile:write',
    ]);
  });

  it('keeps the deprecated flag true only for the full legacy set', () => {
    expect(legacyCanWriteFor([])).toBe(false);
    expect(legacyCanWriteFor(['programs:write', 'equipment:write'])).toBe(false);
    expect(legacyCanWriteFor(['sessions:write'])).toBe(false);
    expect(legacyCanWriteFor(MCP_LEGACY_WRITE_SCOPES)).toBe(true);
    expect(legacyCanWriteFor(MCP_SCOPES)).toBe(true);
  });

  // The backfill is SQL, so nothing but this ties its literal to the constant
  // the application uses. tests/integration/mcp-token-scopes-api.test.ts runs
  // the statement against Postgres.
  it('backfills canWrite tokens with exactly the legacy scopes in the migration', () => {
    const sql = readFileSync(
      path.join(
        process.cwd(),
        'prisma/migrations/20261208120000_add_mcp_token_scopes/migration.sql',
      ),
      'utf8',
    )
      .split('\n')
      .filter((line) => !line.trimStart().startsWith('--'))
      .join('\n');

    const update =
      /UPDATE "McpAccessToken"\s+SET "scopes" = ARRAY\[([^\]]*)\]::TEXT\[\]\s+WHERE "canWrite" = true;/.exec(
        sql,
      );
    expect(update).not.toBeNull();
    const backfilled = update![1]!.split(',').map((value) => value.trim().replace(/^'|'$/g, ''));
    expect(backfilled).toEqual([...MCP_LEGACY_WRITE_SCOPES]);
    expect(sql).not.toContain('sessions:write');
    expect(sql).not.toContain('sessions:edit');
    expect(sql.match(/UPDATE /g)).toHaveLength(1);
    // No row can hold NULL, old or written by the previous version.
    expect(sql).toMatch(/ADD COLUMN\s+"scopes" TEXT\[\] NOT NULL DEFAULT ARRAY\[\]::TEXT\[\];/);
  });
});
