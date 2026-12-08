import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer } from '@/lib/mcp/server';

// Issue #616: add_program_exercise accepted a cardio target (the shared
// generated-exercise schema allows one) and dropped it while reporting
// success. It now goes through the write create_program and add_workout use:
// the trainee's catalog decides what is cardio, a target is saved on a cardio
// exercise and refused, with nothing written, on a strength one.

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string) {
  const server = createGymCoachMcpServer({
    principal: { tokenId: `token-${userId}`, userId, scopes: ['programs:write'] },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'gymcoach-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x' } });
  const deadlift = await db.exercise.create({
    data: { userId: user.id, name: 'Deadlift', muscleGroup: 'HAMSTRINGS', category: 'COMPOUND' },
  });
  const rower = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Rowing machine',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
    },
  });
  const program = await db.program.create({ data: { userId: user.id, name: 'P', phase: 'Base' } });
  const workout = await db.workout.create({
    data: { programId: program.id, name: 'Day A', order: 1 },
  });
  return { user, deadlift, rower, workout };
}

// The placeholders every cardio row carries next to its target.
const cardioPlaceholders = {
  muscleGroup: 'OTHER' as const,
  category: 'CARDIO' as const,
  targetSets: 1,
  targetRepsMin: 1,
  targetRepsMax: 1,
  targetRIR: 0,
  restSec: 60,
};

const strengthTargets = {
  muscleGroup: 'HAMSTRINGS' as const,
  category: 'COMPOUND' as const,
  targetSets: 3,
  targetRepsMin: 5,
  targetRepsMax: 8,
  targetRIR: 2,
  restSec: 180,
};

describe('MCP add_program_exercise cardio targets (issue #616)', () => {
  it('saves the cardio target of a catalog cardio exercise', async () => {
    const { user, rower, workout } = await seed('cardio-save@test.dev');
    const client = await connect(user.id);

    const response = await client.callTool({
      name: 'add_program_exercise',
      arguments: {
        confirmed: true,
        workoutId: workout.id,
        exercise: {
          name: 'Rowing machine',
          ...cardioPlaceholders,
          targetDurationMin: 20,
          targetDistanceKm: 4.5,
          targetRpe: 6,
          targetResistanceLevel: 5,
        },
      },
    });

    expect(response.isError).toBeFalsy();
    const row = await db.programExercise.findFirstOrThrow({ where: { workoutId: workout.id } });
    expect(row.exerciseId).toBe(rower.id);
    expect(row.targetDurationSec).toBe(1200);
    expect(row.targetDistanceM).toBe(4500);
    expect(row.targetRpe).toBe(6);
    expect(row.targetResistanceLevel).toBe(5);
    // The result the client reads shows the saved target, not a bare success.
    const structured = response.structuredContent as {
      ok: boolean;
      programExercise: { id: string; targetDurationSec: number | null };
    };
    expect(structured.ok).toBe(true);
    expect(structured.programExercise.id).toBe(row.id);
    expect(structured.programExercise.targetDurationSec).toBe(1200);
  });

  it('saves the target on a new exercise sent as a cardio machine', async () => {
    const { user, workout } = await seed('cardio-new@test.dev');
    const client = await connect(user.id);

    const response = await client.callTool({
      name: 'add_program_exercise',
      arguments: {
        confirmed: true,
        workoutId: workout.id,
        exercise: {
          name: 'Stair climber',
          ...cardioPlaceholders,
          // The client says COMPOUND; a CARDIO machine is filed as cardio, as
          // in create_program and add_workout.
          category: 'COMPOUND',
          equipmentType: 'CARDIO',
          targetDurationMin: 15,
        },
      },
    });

    expect(response.isError).toBeFalsy();
    const row = await db.programExercise.findFirstOrThrow({
      where: { workoutId: workout.id },
      include: { exercise: true },
    });
    expect(row.exercise.category).toBe('CARDIO');
    expect(row.targetDurationSec).toBe(900);
  });

  it('refuses a cardio target on a catalog strength exercise and writes nothing', async () => {
    const { user, workout } = await seed('cardio-refuse@test.dev');
    const client = await connect(user.id);

    const response = await client.callTool({
      name: 'add_program_exercise',
      arguments: {
        confirmed: true,
        workoutId: workout.id,
        // Sent as cardio; the catalog files Deadlift as strength and decides.
        exercise: { name: 'Deadlift', ...cardioPlaceholders, targetDurationMin: 20 },
      },
    });

    expect(response.isError).toBe(true);
    const text = JSON.stringify(response.content);
    expect(text).toContain('is not a cardio exercise in your catalog');
    // A clean message: no Prisma invocation text or server path.
    expect(text).not.toMatch(/prisma|invocation|\.ts/i);
    expect(await db.programExercise.count({ where: { workoutId: workout.id } })).toBe(0);
  });

  it('rolls back the exercise it created when the cardio target is refused', async () => {
    const { user, workout } = await seed('cardio-rollback@test.dev');
    const before = await db.exercise.count({ where: { userId: user.id } });
    const client = await connect(user.id);

    const response = await client.callTool({
      name: 'add_program_exercise',
      arguments: {
        confirmed: true,
        workoutId: workout.id,
        exercise: { name: 'Front squat', ...strengthTargets, targetDurationMin: 10 },
      },
    });

    expect(response.isError).toBe(true);
    // Refused for the cardio rule, not for another reason.
    expect(JSON.stringify(response.content)).toContain('is not a cardio exercise in your catalog');
    expect(await db.exercise.count({ where: { userId: user.id } })).toBe(before);
    expect(await db.programExercise.count({ where: { workoutId: workout.id } })).toBe(0);
  });

  it('still adds a strength exercise sent without a cardio target', async () => {
    const { user, deadlift, workout } = await seed('strength@test.dev');
    const client = await connect(user.id);

    const response = await client.callTool({
      name: 'add_program_exercise',
      arguments: {
        confirmed: true,
        workoutId: workout.id,
        exercise: { name: 'Deadlift', ...strengthTargets, notes: 'Belt on' },
      },
    });

    expect(response.isError).toBeFalsy();
    const row = await db.programExercise.findFirstOrThrow({ where: { workoutId: workout.id } });
    expect(row).toMatchObject({
      exerciseId: deadlift.id,
      order: 1,
      targetSets: 3,
      targetRepsMin: 5,
      targetRepsMax: 8,
      targetRIR: 2,
      restSec: 180,
      notes: 'Belt on',
      targetDurationSec: null,
    });
  });
});
