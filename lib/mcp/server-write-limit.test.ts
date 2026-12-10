// @vitest-environment node
import { beforeEach, describe, expect, it } from 'vitest';
import {
  consumeMcpDryRunQuota,
  consumeMcpWriteQuota,
  MCP_DRY_RUN_RATE_LIMIT,
  MCP_WRITE_RATE_LIMIT,
} from '@/lib/mcp/limits';
import { resetRateLimits } from '@/lib/rate-limit';
import { createGymCoachMcpServer, GYMCOACH_MCP_PREVIEW_TOOLS } from './server';
import { MCP_LEGACY_WRITE_SCOPES, MCP_SCOPES } from '@/lib/mcp/scopes';

beforeEach(() => resetRateLimits());

// The SDK keeps registered tools on a private field; the handler is the
// function behind schema validation, so calling it with no arguments shows
// what each tool does before it reads any input.
interface RegisteredTool {
  annotations?: { readOnlyHint?: boolean };
  handler: (args: unknown, extra: unknown) => Promise<unknown>;
}

function registeredTools(server: ReturnType<typeof createGymCoachMcpServer>) {
  return (server as unknown as { _registeredTools: Record<string, RegisteredTool> })
    ._registeredTools;
}

// Issue #376: every tool that changes saved data spends the per-token write
// budget first, so a write tool added later cannot skip the limit unnoticed.
describe('MCP write limit coverage', () => {
  it('refuses every write tool once the token has spent its write budget', async () => {
    const tokenId = 'token-write-limit-coverage';
    const server = createGymCoachMcpServer({
      principal: { tokenId, userId: 'user-1', scopes: MCP_SCOPES },
      baseUrl: 'https://gymcoach.example',
    });
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) consumeMcpWriteQuota(tokenId);

    const writeTools = Object.entries(registeredTools(server)).filter(
      ([, tool]) => tool.annotations?.readOnlyHint === false,
    );
    expect(writeTools.map(([name]) => name)).toContain('set_gym_equipment_image');
    expect(writeTools.map(([name]) => name)).toContain('reorder_workout_exercises');
    expect(writeTools.map(([name]) => name)).toContain('log_session');
    expect(writeTools.length).toBe(15);

    for (const [name, tool] of writeTools) {
      await expect(tool.handler({}, {}), name).rejects.toThrow(/Too many write calls/);
    }
  });

  it('marks every tool with an explicit readOnlyHint, so none escapes the filter above', () => {
    const server = createGymCoachMcpServer({
      principal: { tokenId: 'token-hints', userId: 'user-1', scopes: MCP_LEGACY_WRITE_SCOPES },
      baseUrl: 'https://gymcoach.example',
    });
    for (const [name, tool] of Object.entries(registeredTools(server))) {
      expect(typeof tool.annotations?.readOnlyHint, name).toBe('boolean');
    }
  });
});

// Issue #331, step 4: a dry run has its own, lighter budget and the scope
// check of the write; both refusals come before any database work.
describe('MCP dry-run limit', () => {
  it('refuses every previewable tool once the token has spent its dry-run budget, leaving the write budget whole', async () => {
    const tokenId = 'token-dry-run-limit';
    const server = createGymCoachMcpServer({
      principal: { tokenId, userId: 'user-1', scopes: MCP_SCOPES },
      baseUrl: 'https://gymcoach.example',
    });
    expect(MCP_DRY_RUN_RATE_LIMIT).toBeGreaterThan(MCP_WRITE_RATE_LIMIT);
    for (let i = 0; i < MCP_DRY_RUN_RATE_LIMIT; i++) consumeMcpDryRunQuota(tokenId);

    const tools = registeredTools(server);
    for (const name of GYMCOACH_MCP_PREVIEW_TOOLS) {
      await expect(tools[name]!.handler({ dryRun: true }, {}), name).rejects.toThrow(
        /Too many dry runs/,
      );
    }
    // The write budget was never touched by the dry runs.
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) {
      expect(() => consumeMcpWriteQuota(tokenId)).not.toThrow();
    }
  });

  it('refuses a dry run without the scope of the write, before spending the dry-run budget', async () => {
    const tokenId = 'token-dry-run-scope';
    const server = createGymCoachMcpServer({
      principal: { tokenId, userId: 'user-1', scopes: [] },
      baseUrl: 'https://gymcoach.example',
    });
    const tools = registeredTools(server);
    for (const name of GYMCOACH_MCP_PREVIEW_TOOLS) {
      await expect(tools[name]!.handler({ dryRun: true }, {}), name).rejects.toThrow(
        /scope, which .* requires, also for a dry run/,
      );
    }
    for (let i = 0; i < MCP_DRY_RUN_RATE_LIMIT; i++) {
      expect(() => consumeMcpDryRunQuota(tokenId)).not.toThrow();
    }
  });
});
