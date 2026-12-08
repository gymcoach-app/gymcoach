import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer } from '@/lib/mcp/server';
import { MCP_LEGACY_WRITE_SCOPES } from '@/lib/mcp/scopes';

// reorder_workout_exercises (issue #602): the MCP twin of
// PUT /api/workouts/[id]/order (issue #557). It takes the complete new order
// of one workout, saves it through the same shared logic
// (lib/programs/workout-order.ts), keeps every row as it was apart from its
// position, and is scoped to the token's user and write access like the other
// program write tools.

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string, canWrite = true) {
  const server = createGymCoachMcpServer({
    principal: {
      tokenId: `token-${userId}`,
      userId,
      scopes: canWrite ? MCP_LEGACY_WRITE_SCOPES : [],
    },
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

const targets = {
  targetSets: 3,
  targetRepsMin: 8,
  targetRepsMax: 12,
  targetRIR: 2,
  restSec: 90,
};

// One user with two workouts: Day A holds bench and row (a superset pair)
// then squat; Day B holds running.
async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x' } });
  const program = await db.program.create({
    data: { userId: user.id, name: 'P', phase: 'Base' },
  });
  const dayA = await db.workout.create({
    data: { programId: program.id, name: 'Day A', order: 1 },
  });
  const dayB = await db.workout.create({
    data: { programId: program.id, name: 'Day B', order: 2 },
  });
  const exercise = (name: string) =>
    db.exercise.create({
      data: { userId: user.id, name, muscleGroup: 'CHEST', category: 'COMPOUND' },
    });
  const [benchEx, rowEx, squatEx, runEx] = [
    await exercise('Bench'),
    await exercise('Row'),
    await exercise('Squat'),
    await exercise('Running'),
  ];
  const bench = await db.programExercise.create({
    data: { workoutId: dayA.id, exerciseId: benchEx.id, order: 1, supersetGroup: 1, ...targets },
  });
  const row = await db.programExercise.create({
    data: { workoutId: dayA.id, exerciseId: rowEx.id, order: 2, supersetGroup: 1, ...targets },
  });
  const squat = await db.programExercise.create({
    data: {
      workoutId: dayA.id,
      exerciseId: squatEx.id,
      order: 3,
      ...targets,
      targetSets: 5,
      autoregulationMode: 'PRESERVE_REPS',
      fatigueRate: 1.5,
      tempo: '3-1-1-0',
      notes: 'Belt on top sets',
    },
  });
  const running = await db.programExercise.create({
    data: { workoutId: dayB.id, exerciseId: runEx.id, order: 1, ...targets },
  });
  return { user, dayA, dayB, bench, row, squat, running };
}

async function storedOrder(workoutId: string): Promise<Array<[string, number]>> {
  const rows = await db.programExercise.findMany({
    where: { workoutId },
    orderBy: { order: 'asc' },
    select: { id: true, order: true },
  });
  return rows.map((row) => [row.id, row.order]);
}

function reorder(workoutId: string, programExerciseIds: string[]) {
  return {
    name: 'reorder_workout_exercises',
    arguments: { confirmed: true, workoutId, programExerciseIds },
  };
}

describe('MCP reorder_workout_exercises (issue #602)', () => {
  it('saves the new order, returns it with names and positions, and changes nothing else', async () => {
    const { user, dayA, dayB, bench, row, squat, running } = await seed('mcp-order-ok@test.dev');
    const squatBefore = await db.programExercise.findUnique({ where: { id: squat.id } });
    const benchBefore = await db.programExercise.findUnique({ where: { id: bench.id } });
    const client = await connect(user.id);

    const response = await client.callTool(reorder(dayA.id, [squat.id, bench.id, row.id]));

    expect(response.isError).toBeFalsy();
    expect(response.structuredContent).toEqual({
      ok: true,
      workoutId: dayA.id,
      exercises: [
        { programExerciseId: squat.id, name: 'Squat', position: 1 },
        { programExerciseId: bench.id, name: 'Bench', position: 2 },
        { programExerciseId: row.id, name: 'Row', position: 3 },
      ],
    });
    expect(await storedOrder(dayA.id)).toEqual([
      [squat.id, 1],
      [bench.id, 2],
      [row.id, 3],
    ]);

    // Every column but `order` is as it was: ids, targets, autoregulation,
    // tempo, notes and superset membership.
    const squatAfter = await db.programExercise.findUnique({ where: { id: squat.id } });
    const benchAfter = await db.programExercise.findUnique({ where: { id: bench.id } });
    expect({ ...squatAfter, order: null }).toEqual({ ...squatBefore, order: null });
    expect({ ...benchAfter, order: null }).toEqual({ ...benchBefore, order: null });
    expect(benchAfter?.supersetGroup).toBe(1);
    // The other workout did not move.
    expect(await storedOrder(dayB.id)).toEqual([[running.id, 1]]);
  });

  it('refuses a list that is not exactly the workout exercises and writes nothing', async () => {
    const { user, dayA, bench, row, squat, running } = await seed('mcp-order-bad@test.dev');
    const client = await connect(user.id);
    const before = await storedOrder(dayA.id);

    const invalid: Array<[string, string[]]> = [
      ['missing', [squat.id, bench.id]],
      ['extra', [squat.id, bench.id, row.id, running.id]],
      ['duplicate', [squat.id, bench.id, bench.id]],
      ['foreign', [squat.id, bench.id, running.id]],
      ['unknown', [squat.id, bench.id, 'clx0000000000000000000000']],
    ];
    for (const [label, ids] of invalid) {
      const response = await client.callTool(reorder(dayA.id, ids));
      expect(response.isError, label).toBe(true);
      expect(JSON.stringify(response.content), label).toContain(
        'The exercise list does not match this workout',
      );
    }
    expect(await storedOrder(dayA.id)).toEqual(before);
  });

  it('refuses an order that splits a superset and writes nothing', async () => {
    const { user, dayA, bench, row, squat } = await seed('mcp-order-split@test.dev');
    const client = await connect(user.id);
    const before = await storedOrder(dayA.id);

    // Bench and row are a superset pair; squat between them splits it.
    const response = await client.callTool(reorder(dayA.id, [bench.id, squat.id, row.id]));

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain(
      'Exercises of a superset must stay together.',
    );
    expect(await storedOrder(dayA.id)).toEqual(before);

    // The pair moved as one block is fine, in either member order.
    const together = await client.callTool(reorder(dayA.id, [squat.id, row.id, bench.id]));
    expect(together.isError).toBeFalsy();
  });

  it("cannot reorder another user's workout, even with that workout's own ids", async () => {
    const victim = await seed('mcp-order-victim@test.dev');
    const attacker = await db.user.create({
      data: { email: 'mcp-order-attacker@test.dev', passwordHash: 'x' },
    });
    const client = await connect(attacker.id);
    const before = await storedOrder(victim.dayA.id);

    for (const ids of [[victim.squat.id, victim.bench.id, victim.row.id], []]) {
      const response = await client.callTool(reorder(victim.dayA.id, ids));
      expect(response.isError).toBe(true);
      expect(JSON.stringify(response.content)).toContain('Workout not found.');
    }
    expect(await storedOrder(victim.dayA.id)).toEqual(before);
  });

  it('is refused on a read-only token', async () => {
    const { user, dayA, bench, row, squat } = await seed('mcp-order-readonly@test.dev');
    const client = await connect(user.id, false);
    const before = await storedOrder(dayA.id);

    const response = await client.callTool(reorder(dayA.id, [squat.id, bench.id, row.id]));

    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain('read-only');
    expect(await storedOrder(dayA.id)).toEqual(before);
  });

  it('requires the explicit confirmation flag', async () => {
    const { user, dayA, bench, row, squat } = await seed('mcp-order-confirm@test.dev');
    const client = await connect(user.id);
    const before = await storedOrder(dayA.id);

    const response = await client.callTool({
      name: 'reorder_workout_exercises',
      arguments: { workoutId: dayA.id, programExerciseIds: [squat.id, bench.id, row.id] },
    });

    expect(response.isError).toBe(true);
    expect(await storedOrder(dayA.id)).toEqual(before);
  });
});
