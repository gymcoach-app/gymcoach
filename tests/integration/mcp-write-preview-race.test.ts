import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { MAX_GYM_EQUIPMENT_PER_GYM, upsertOwnedGymEquipment } from '@/lib/gym-equipment';
import { createGymCoachMcpServer } from '@/lib/mcp/server';
import { resetMcpWriteAuditThrottles } from '@/lib/mcp/write-audit';
import { buildProgramFromGenerated } from '@/lib/program-generation';
import { resetRateLimits } from '@/lib/rate-limit';
import { lockWorkoutExercises } from '@/lib/workout-lock';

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
    principal: { tokenId, userId, scopes: ['programs:write', 'equipment:write'] },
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

  it('refuses an equipment creation when another one committed after its snapshot, so the per-gym cap holds', async () => {
    const { user } = await seed('mcp-preview-race-cap@test.dev');
    const gym = await db.gym.create({ data: { userId: user.id, name: 'Race gym' } });
    // One slot left under the cap.
    await db.gymEquipment.createMany({
      data: Array.from({ length: MAX_GYM_EQUIPMENT_PER_GYM - 1 }, (_, i) => ({
        gymId: gym.id,
        name: `Filler ${i}`,
        equipmentType: 'OTHER' as const,
        weightOptions: [],
      })),
    });
    const client = await connect(user.id, 'token-preview-race-cap');
    const args = { gymId: gym.id, name: 'Race leg press', equipmentType: 'MACHINE' };
    const preview = await client.callTool({
      name: 'upsert_gym_equipment',
      arguments: { ...args, dryRun: true },
    });
    expect(preview.isError, textOf(preview)).toBeFalsy();
    const { previewToken } = preview.structuredContent as { previewToken: string };

    // The check passes on a snapshot with one free slot; the app then takes
    // that slot, through the same write, on another connection.
    afterCheck.run = async () => {
      afterCheck.run = undefined;
      await upsertOwnedGymEquipment(user.id, gym.id, {
        name: 'Race cable stack',
        equipmentType: 'CABLE',
      });
    };
    const confirmed = await client.callTool({
      name: 'upsert_gym_equipment',
      arguments: { ...args, confirmed: true, previewToken },
    });
    expect(confirmed.isError).toBe(true);
    expect(textOf(confirmed)).toContain('Preview conflict');
    expect(await db.gymEquipment.count({ where: { gymId: gym.id } })).toBe(
      MAX_GYM_EQUIPMENT_PER_GYM,
    );
    expect(await db.gymEquipment.count({ where: { gymId: gym.id, name: 'Race leg press' } })).toBe(
      0,
    );
  });

  // Issue #629: add_program_exercise refuses a duplicate after a read that
  // REPEATABLE READ does not protect: another add committed after the
  // snapshot is invisible to it. The workout lock makes that add a conflict.
  it('refuses an exercise another writer added to the workout after the snapshot', async () => {
    const { user, row } = await seed('mcp-preview-race-duplicate@test.dev');
    const legPress = await db.exercise.create({
      data: { userId: user.id, name: 'Leg Press', muscleGroup: 'QUADS', category: 'COMPOUND' },
    });
    const client = await connect(user.id, 'token-preview-race-duplicate');
    const args = {
      workoutId: row.workoutId,
      exercise: {
        name: 'Leg Press',
        muscleGroup: 'QUADS',
        category: 'COMPOUND',
        targetSets: 3,
        targetRepsMin: 8,
        targetRepsMax: 12,
        targetRIR: 2,
        restSec: 90,
      },
    };
    const preview = await client.callTool({
      name: 'add_program_exercise',
      arguments: { ...args, dryRun: true },
    });
    expect(preview.isError, textOf(preview)).toBeFalsy();
    const { previewToken } = preview.structuredContent as { previewToken: string };

    // The app adds the same exercise right after the check, through the
    // same lock every add to a workout takes, on another connection.
    afterCheck.run = async () => {
      afterCheck.run = undefined;
      await db.$transaction(async (tx) => {
        await lockWorkoutExercises(tx, row.workoutId);
        await tx.programExercise.create({
          data: {
            workoutId: row.workoutId,
            exerciseId: legPress.id,
            order: 2,
            targetSets: 3,
            targetRepsMin: 8,
            targetRepsMax: 12,
            targetRIR: 2,
            restSec: 90,
          },
        });
      });
    };
    const confirmed = await client.callTool({
      name: 'add_program_exercise',
      arguments: { ...args, confirmed: true, previewToken },
    });
    expect(confirmed.isError).toBe(true);
    expect(textOf(confirmed)).toContain('Preview conflict');
    expect(
      await db.programExercise.count({
        where: { workoutId: row.workoutId, exerciseId: legPress.id },
      }),
    ).toBe(1);
  });
});
