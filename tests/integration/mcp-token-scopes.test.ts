import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer, GYMCOACH_MCP_SCOPE_TOOLS } from '@/lib/mcp/server';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';
import { buildProgramFromGenerated } from '@/lib/program-generation';

// Issue #331, token scopes: each write tool needs the scope of its own domain,
// so a token issued for one domain cannot write another, and a token that only
// holds the reserved sessions:write scope cannot call any tool that exists.

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string, scopes: readonly McpScope[]) {
  const server = createGymCoachMcpServer({
    // One limiter bucket per scope set, so the denial matrix never meets the
    // per-token write limit.
    principal: { tokenId: `token-${userId}-${scopes.join('+') || 'none'}`, userId, scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'token-scopes-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const exercise = {
  name: 'Back Squat',
  muscleGroup: 'QUADS',
  category: 'COMPOUND',
  targetSets: 3,
  targetRepsMin: 5,
  targetRepsMax: 8,
  targetRIR: 2,
  restSec: 120,
} as const;

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x', bodyweight: 75 } });
  const gym = await db.gym.create({
    data: { userId: user.id, name: 'Scope gym', dumbbellWeights: [10, 20] },
  });
  await db.user.update({ where: { id: user.id }, data: { activeGymId: gym.id } });
  const equipment = await db.gymEquipment.create({
    data: { gymId: gym.id, name: 'Scope rack', equipmentType: 'MACHINE' },
  });
  const programId = await buildProgramFromGenerated(user.id, {
    name: 'Scope program',
    phase: 'Hypertrophy',
    workouts: [{ name: 'Legs', exercises: [exercise] }],
  });
  const workout = await db.workout.findFirstOrThrow({
    where: { programId },
    include: { exercises: true },
  });
  const programExercise = workout.exercises[0]!;
  const session = await db.session.create({ data: { userId: user.id } });
  const set = await db.set.create({
    data: {
      sessionId: session.id,
      exerciseId: programExercise.exerciseId,
      setNumber: 1,
      weight: 100,
      reps: 5,
    },
  });

  // One valid call per write tool. Zod runs before the handler, so the
  // arguments must be valid for a refusal to prove the scope check.
  const calls: Record<string, Record<string, unknown>> = {
    update_user_properties: { currentWeightKg: 81 },
    update_gym_free_weights: { gymId: gym.id, dumbbellWeights: [99] },
    upsert_gym_equipment: { gymId: gym.id, name: 'New machine', equipmentType: 'MACHINE' },
    set_gym_equipment_image: { equipmentId: equipment.id, clear: true },
    apply_historical_equipment_backfill: {
      gymId: gym.id,
      exerciseId: programExercise.exerciseId,
      equipmentId: equipment.id,
      setIds: [set.id],
    },
    undo_historical_equipment_backfill: { auditId: set.id },
    create_program: {
      program: {
        name: 'New program',
        phase: 'Base',
        workouts: [{ name: 'A', exercises: [exercise] }],
      },
    },
    update_program_metadata: { programId, values: { name: 'Renamed', phase: 'Base' } },
    add_workout: { programId, workout: { name: 'Extra day', exercises: [exercise] } },
    add_program_exercise: {
      workoutId: workout.id,
      exercise: { ...exercise, name: 'Leg Press' },
    },
    update_program_exercise: { programExerciseId: programExercise.id, targetSets: 5 },
    remove_program_exercise: { programExerciseId: programExercise.id },
    reorder_workout_exercises: {
      workoutId: workout.id,
      programExerciseIds: [programExercise.id],
    },
    activate_program: { programId },
  };

  // Everything a refused write could have changed, in one comparable value.
  const snapshot = async () => ({
    user: await db.user.findUniqueOrThrow({
      where: { id: user.id },
      select: { bodyweight: true },
    }),
    bodyweightEntries: await db.bodyweightEntry.count({ where: { userId: user.id } }),
    gym: await db.gym.findUniqueOrThrow({
      where: { id: gym.id },
      select: { dumbbellWeights: true },
    }),
    equipment: await db.gymEquipment.findMany({
      where: { gymId: gym.id },
      select: { id: true, name: true },
    }),
    audits: await db.mcpHistoricalEquipmentBackfillAudit.count({ where: { userId: user.id } }),
    sets: await db.set.findMany({
      where: { sessionId: session.id },
      select: { id: true, gymEquipmentId: true },
    }),
    programs: await db.program.findMany({
      where: { userId: user.id },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        name: true,
        phase: true,
        isActive: true,
        workouts: {
          orderBy: { order: 'asc' },
          select: {
            id: true,
            name: true,
            exercises: { orderBy: { order: 'asc' }, select: { id: true, targetSets: true } },
          },
        },
      },
    }),
  });

  return { user, calls, snapshot };
}

function call(client: Client, calls: Record<string, Record<string, unknown>>, tool: string) {
  return client.callTool({ name: tool, arguments: { confirmed: true, ...calls[tool] } });
}

const textOf = (response: unknown) =>
  JSON.stringify((response as { content?: unknown }).content ?? '');

const scopedTools = MCP_SCOPES.flatMap((scope) =>
  GYMCOACH_MCP_SCOPE_TOOLS[scope].map((tool) => ({ scope, tool })),
);

describe('MCP token scopes', () => {
  it('has a valid call for every write tool, so no tool escapes the matrix below', async () => {
    const { calls } = await seed('mcp-scopes-coverage@test.dev');
    expect(Object.keys(calls).sort()).toEqual(scopedTools.map(({ tool }) => tool).sort());
    // The reserved scope enables nothing yet.
    expect(GYMCOACH_MCP_SCOPE_TOOLS['sessions:write']).toEqual([]);
  });

  it('refuses every write tool on a token holding every scope but its own, changing nothing', async () => {
    const { user, calls, snapshot } = await seed('mcp-scopes-denied@test.dev');
    const before = await snapshot();

    for (const { scope, tool } of scopedTools) {
      const others = MCP_SCOPES.filter((candidate) => candidate !== scope);
      const client = await connect(user.id, others);
      const denied = await call(client, calls, tool);
      expect(denied.isError, tool).toBe(true);
      // The error names the missing scope and the tool that needs it.
      expect(textOf(denied), tool).toContain(`lacks the ${scope} scope, which ${tool} requires`);
    }

    expect(await snapshot()).toEqual(before);
  });

  it('refuses every write tool on a token that only holds the reserved sessions:write scope', async () => {
    const { user, calls, snapshot } = await seed('mcp-scopes-sessions-only@test.dev');
    const before = await snapshot();
    const client = await connect(user.id, ['sessions:write']);

    for (const { scope, tool } of scopedTools) {
      const denied = await call(client, calls, tool);
      expect(denied.isError, tool).toBe(true);
      expect(textOf(denied), tool).toContain(`lacks the ${scope} scope`);
    }

    expect(await snapshot()).toEqual(before);
  });

  it('names the scope a read-only token would need', async () => {
    const { user, calls } = await seed('mcp-scopes-readonly@test.dev');
    const client = await connect(user.id, []);

    const denied = await call(client, calls, 'activate_program');
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain(
      'read-only: activate_program requires the programs:write scope',
    );
  });

  it('lets a single-scope token write its own domain only', async () => {
    const representative: Record<Exclude<McpScope, 'sessions:write'>, string> = {
      'programs:write': 'update_program_metadata',
      'equipment:write': 'update_gym_free_weights',
      'profile:write': 'update_user_properties',
    };
    const scopes = Object.keys(representative) as Array<keyof typeof representative>;

    for (const granted of scopes) {
      const { user, calls } = await seed(`mcp-scopes-only-${granted.replace(':', '-')}@test.dev`);
      const client = await connect(user.id, [granted]);

      for (const scope of scopes) {
        const response = await call(client, calls, representative[scope]);
        if (scope === granted) {
          expect(response.isError, `${granted} -> ${representative[scope]}`).toBeFalsy();
        } else {
          expect(response.isError, `${granted} -> ${representative[scope]}`).toBe(true);
          expect(textOf(response)).toContain(`lacks the ${scope} scope`);
        }
      }

      const saved = await db.user.findUniqueOrThrow({
        where: { id: user.id },
        select: {
          bodyweight: true,
          gyms: { select: { dumbbellWeights: true } },
          programs: { select: { name: true } },
        },
      });
      expect(saved.programs[0]?.name).toBe(
        granted === 'programs:write' ? 'Renamed' : 'Scope program',
      );
      expect(saved.gyms[0]?.dumbbellWeights).toEqual(
        granted === 'equipment:write' ? [99] : [10, 20],
      );
      expect(saved.bodyweight).toBe(granted === 'profile:write' ? 81 : 75);
    }
  });

  it('keeps every read tool open to a token without any scope', async () => {
    const { user } = await seed('mcp-scopes-reads@test.dev');
    const client = await connect(user.id, []);

    for (const tool of ['list_programs', 'list_gyms', 'get_training_context', 'list_exercises']) {
      const response = await client.callTool({ name: tool, arguments: {} });
      expect(response.isError, tool).toBeFalsy();
    }
  });
});
