import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createGymCoachMcpServer,
  GYMCOACH_MCP_GRANTABLE_SCOPES,
  GYMCOACH_MCP_SCOPE_TOOLS,
  hasMcpWriteAccess,
} from './server';
import { MCP_LEGACY_WRITE_SCOPES, MCP_SCOPES, type McpScope } from './scopes';

// Issue #331, token scopes: which tools each scope enables, and what the
// capability index tells a connection about its own scopes. The refusal of
// each write tool is exercised against the database in
// tests/integration/mcp-token-scopes.test.ts.

interface ScopeIndex {
  writeAccess: boolean;
  writeAccessNote: string;
  scopes: {
    granted: McpScope[];
    tools: Array<{ scope: McpScope; granted: boolean; tools: string[] }>;
  };
  capabilities: Record<string, { read?: string[]; write?: string[] }>;
}

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function capabilityIndex(scopes: readonly McpScope[]) {
  const server = createGymCoachMcpServer({
    principal: { tokenId: 'token-scopes', userId: 'user-1', scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'server-scopes-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  const response = await client.callTool({ name: 'get_mcp_capability_index' });
  expect(response.isError).toBeFalsy();
  return response.structuredContent as unknown as ScopeIndex;
}

describe('GymCoach MCP scope map', () => {
  it('pins which write tools each scope enables', () => {
    expect(GYMCOACH_MCP_SCOPE_TOOLS).toEqual({
      'programs:write': [
        'create_program',
        'update_program_metadata',
        'add_workout',
        'add_program_exercise',
        'update_program_exercise',
        'remove_program_exercise',
        'reorder_workout_exercises',
        'activate_program',
      ],
      'equipment:write': [
        'update_gym_free_weights',
        'upsert_gym_equipment',
        'set_gym_equipment_image',
        'apply_historical_equipment_backfill',
        'undo_historical_equipment_backfill',
      ],
      'profile:write': ['update_user_properties'],
      // Append-only session logging (issue #331, step 6): no tool on this
      // scope edits or deletes a saved session or set.
      'sessions:write': ['log_session'],
      'sessions:edit': ['edit_historical_strength_set'],
    });
  });

  it('makes only the scopes that enable a tool grantable', () => {
    expect(GYMCOACH_MCP_GRANTABLE_SCOPES).toEqual([
      'programs:write',
      'equipment:write',
      'profile:write',
      'sessions:write',
      'sessions:edit',
    ]);
    // Derived, not listed: a scope becomes grantable with its first tool.
    expect(GYMCOACH_MCP_GRANTABLE_SCOPES).toEqual(
      MCP_SCOPES.filter((scope) => GYMCOACH_MCP_SCOPE_TOOLS[scope].length > 0),
    );
  });

  it('counts write access only for a scope that enables a tool', () => {
    expect(hasMcpWriteAccess([])).toBe(false);
    expect(hasMcpWriteAccess(['sessions:write'])).toBe(true);
    expect(hasMcpWriteAccess(['profile:write'])).toBe(true);
    expect(hasMcpWriteAccess(['sessions:write', 'equipment:write'])).toBe(true);
  });

  it('puts session reads under no scope and the one append-only session write under sessions:write', async () => {
    const index = await capabilityIndex([]);
    // Session reads (issue #331 step 2) need no scope; the only session
    // write is log_session, which creates and never edits.
    expect(index.capabilities.sessions).toMatchObject({
      read: ['list_sessions', 'get_session'],
      write: ['log_session'],
    });
    expect(GYMCOACH_MCP_SCOPE_TOOLS['sessions:write']).toEqual(['log_session']);
    // A pre-scope token never gains it.
    expect(MCP_LEGACY_WRITE_SCOPES).not.toContain('sessions:write');
    const scoped = MCP_SCOPES.flatMap((scope) => GYMCOACH_MCP_SCOPE_TOOLS[scope]) as string[];
    expect(scoped).not.toContain('list_sessions');
    expect(scoped).not.toContain('get_session');
  });

  it('gives every write tool of the capability index exactly one scope', async () => {
    const index = await capabilityIndex([]);
    const writeTools = Object.values(index.capabilities).flatMap((group) => group.write ?? []);
    const scoped = MCP_SCOPES.flatMap((scope) => GYMCOACH_MCP_SCOPE_TOOLS[scope]);
    expect([...scoped].sort()).toEqual([...writeTools].sort());
    expect(new Set(scoped).size).toBe(scoped.length);
  });
});

describe('get_mcp_capability_index scopes', () => {
  it('reports no scope and the read-only note for a token without scopes', async () => {
    const index = await capabilityIndex([]);
    expect(index.writeAccess).toBe(false);
    expect(index.writeAccessNote).toMatch(/read-only/);
    expect(index.scopes.granted).toEqual([]);
    expect(index.scopes.tools.map((entry) => entry.granted)).toEqual([false, false, false, false, false]);
  });

  it('reports a partial token: granted scopes, their tools, and what is refused', async () => {
    const index = await capabilityIndex(['equipment:write']);
    expect(index.writeAccess).toBe(true);
    expect(index.scopes.granted).toEqual(['equipment:write']);
    expect(index.scopes.tools).toEqual(
      MCP_SCOPES.map((scope) => ({
        scope,
        granted: scope === 'equipment:write',
        tools: GYMCOACH_MCP_SCOPE_TOOLS[scope],
      })),
    );
    expect(index.writeAccessNote).toMatch(/only the write tools of its granted scopes/);
    expect(index.writeAccessNote).toContain('equipment:write');
    expect(index.writeAccessNote).toMatch(
      /programs:write, profile:write, sessions:write, sessions:edit are refused/,
    );
    expect(index.writeAccessNote).not.toMatch(/read-only/);
    expect(index.writeAccessNote).toMatch(/confirmed: true/);
  });

  it('reports a pre-scope write token as holding every current write tool but not sessions:write', async () => {
    const index = await capabilityIndex(MCP_LEGACY_WRITE_SCOPES);
    expect(index.scopes.granted).toEqual(['programs:write', 'equipment:write', 'profile:write']);
    expect(index.scopes.tools.find((entry) => entry.scope === 'sessions:write')).toEqual({
      scope: 'sessions:write',
      granted: false,
      tools: ['log_session'],
    });
    // The session write is the one tool such a token cannot call.
    expect(index.writeAccessNote).toMatch(/sessions:write, sessions:edit are refused/);
  });

  it('reports a token holding only sessions:write as able to log sessions and nothing else', async () => {
    const index = await capabilityIndex(['sessions:write']);
    expect(index.scopes.granted).toEqual(['sessions:write']);
    expect(index.writeAccess).toBe(true);
    expect(index.writeAccessNote).toContain('granted scopes (sessions:write)');
    expect(index.writeAccessNote).toMatch(
      /programs:write, equipment:write, profile:write, sessions:edit are refused/,
    );
  });

  it('reports a token holding every scope as able to call every write tool', async () => {
    const index = await capabilityIndex(MCP_SCOPES);
    expect(index.writeAccess).toBe(true);
    expect(index.writeAccessNote).toMatch(/can call the tools listed under "write"/);
  });
});
