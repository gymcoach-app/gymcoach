import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer } from '@/lib/mcp/server';
import { resetMcpWriteAuditThrottles } from '@/lib/mcp/write-audit';
import { buildProgramFromGenerated } from '@/lib/program-generation';
import { resetRateLimits } from '@/lib/rate-limit';

// Issue #331, step 4: the window between the preview-token check and the
// write. The check is wrapped so a test can commit a change from another
// connection right after it, before the write runs: the confirming call must
// then end in the preview conflict, not overwrite that change.

const afterCheck = vi.hoisted(() => ({ run: undefined as (() => Promise<void>) | undefined }));

vi.mock('@/lib/mcp/write-preview', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/mcp/write-preview')>();
  return {
    ...actual,
    assertPreviewStillValid: async (...args: Parameters<typeof actual.assertPreviewStillValid>) => {
      await actual.assertPreviewStillValid(...args);
      await afterCheck.run?.();
    },
  };
});

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

beforeEach(() => {
  resetRateLimits();
  resetMcpWriteAuditThrottles();
  afterCheck.run = undefined;
});

afterEach(async () => {
  afterCheck.run = undefined;
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string, tokenId: string) {
  const server = createGymCoachMcpServer({
    principal: { tokenId, userId, scopes: ['programs:write'] },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'write-preview-race-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const textOf = (response: unknown) =>
  JSON.stringify((response as { content?: unknown }).content ?? '');

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x', bodyweight: 75 } });
  const programId = await buildProgramFromGenerated(user.id, {
    name: 'Race program',
    phase: 'Hypertrophy',
    workouts: [
      {
        name: 'Legs',
        exercises: [
          {
            name: 'Back Squat',
            muscleGroup: 'QUADS',
            category: 'COMPOUND',
            targetSets: 3,
            targetRepsMin: 5,
            targetRepsMax: 8,
            targetRIR: 2,
            restSec: 120,
          },
        ],
      },
    ],
  });
  const row = await db.programExercise.findFirstOrThrow({
    where: { workout: { programId } },
  });
  return { user, row };
}

describe('MCP write preview: change committed between the token check and the write', () => {
  it('ends in a preview conflict and keeps the concurrent change', async () => {
    const { user, row } = await seed('mcp-preview-race@test.dev');
    const client = await connect(user.id, 'token-preview-race');
    const args = { programExerciseId: row.id, targetSets: 5 };

    const preview = await client.callTool({
      name: 'update_program_exercise',
      arguments: { ...args, dryRun: true },
    });
    expect(preview.isError, textOf(preview)).toBeFalsy();
    const { previewToken } = preview.structuredContent as { previewToken: string };

    // The check passes (nothing changed yet); the trainee's edit in the app
    // commits right after it, on another connection, before the write.
    afterCheck.run = async () => {
      afterCheck.run = undefined;
      await db.programExercise.update({ where: { id: row.id }, data: { targetSets: 4 } });
    };
    const confirmed = await client.callTool({
      name: 'update_program_exercise',
      arguments: { ...args, confirmed: true, previewToken },
    });
    expect(confirmed.isError).toBe(true);
    expect(textOf(confirmed)).toContain('Preview conflict');
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      targetSets: 4,
    });
    const audit = await db.mcpWriteAudit.findMany({ where: { userId: user.id } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      tool: 'update_program_exercise',
      outcome: 'ERROR',
      errorCode: 'conflict',
    });
  });

  it('writes when nothing changed between the check and the write', async () => {
    const { user, row } = await seed('mcp-preview-race-calm@test.dev');
    const client = await connect(user.id, 'token-preview-race-calm');
    const args = { programExerciseId: row.id, targetSets: 5 };
    const preview = await client.callTool({
      name: 'update_program_exercise',
      arguments: { ...args, dryRun: true },
    });
    const { previewToken } = preview.structuredContent as { previewToken: string };

    // A change to another user's row does not touch this write.
    const other = await seed('mcp-preview-race-other@test.dev');
    afterCheck.run = async () => {
      afterCheck.run = undefined;
      await db.programExercise.update({ where: { id: other.row.id }, data: { targetSets: 4 } });
    };
    const confirmed = await client.callTool({
      name: 'update_program_exercise',
      arguments: { ...args, confirmed: true, previewToken },
    });
    expect(confirmed.isError, textOf(confirmed)).toBeFalsy();
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: row.id } })).toMatchObject({
      targetSets: 5,
    });
  });
});
