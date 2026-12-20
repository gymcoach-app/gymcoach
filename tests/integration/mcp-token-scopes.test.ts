import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import {
  createGymCoachMcpServer,
  GYMCOACH_MCP_GRANTABLE_SCOPES,
  GYMCOACH_MCP_SCOPE_TOOLS,
} from '@/lib/mcp/server';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';
import { buildProgramFromGenerated } from '@/lib/program-generation';

// Issue #331, token scopes: each write tool needs the scope of its own domain,
// so a token issued for one domain can call every tool of that domain and no
// tool of another. sessions:write (step 6) holds only the append-only
// log_session tool.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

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
  // A cable exercise linked to one equipment item, with finished-session sets
  // that have no equipment yet: what a historical backfill needs to succeed.
  const cableRow = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Scope cable row',
      muscleGroup: 'BACK_THICKNESS',
      category: 'COMPOUND',
      equipmentType: 'CABLE',
    },
  });
  const equipment = await db.gymEquipment.create({
    data: {
      gymId: gym.id,
      name: 'Scope cable stack',
      equipmentType: 'CABLE',
      weightOptions: [10, 20, 30],
      imageData: new Uint8Array(PNG),
      imageMimeType: 'image/png',
      exerciseLinks: { create: { exerciseId: cableRow.id } },
    },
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
  const session = await db.session.create({
    data: { userId: user.id, gymId: gym.id, finishedAt: new Date() },
  });
  const set = await db.set.create({
    data: { sessionId: session.id, exerciseId: cableRow.id, setNumber: 1, weight: 20, reps: 10 },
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
      exerciseId: cableRow.id,
      equipmentId: equipment.id,
      setIds: [set.id],
    },
    // A well-formed id for the refusals; the granted run below replaces it
    // with the audit id of the backfill it applied.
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
    edit_historical_strength_set: { sessionId: session.id, setId: set.id, changes: { reps: 12 } },
    log_session: {
      importKey: 'scope-sheet-1',
      startedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      durationMin: 60,
      exercises: [{ name: 'Back Squat', sets: [{ weight: 100, reps: 5 }] }],
    },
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
    sessions: await db.session.count({ where: { userId: user.id } }),
    allSets: await db.set.count({ where: { session: { userId: user.id } } }),
    sets: await db.set.findMany({
      where: { sessionId: session.id },
      select: { id: true, gymEquipmentId: true, reps: true },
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

async function call(client: Client, calls: Record<string, Record<string, unknown>>, tool: string, granted = false) {
  if (granted && tool === 'edit_historical_strength_set') {
    const preview = await client.callTool({ name: tool, arguments: { ...calls[tool], dryRun: true } });
    expect(preview.isError).toBeFalsy();
    const { previewToken } = preview.structuredContent as { previewToken: string };
    return client.callTool({ name: tool, arguments: { ...calls[tool], confirmed: true, previewToken } });
  }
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
    // The session scope holds the append-only session write only.
    expect(GYMCOACH_MCP_SCOPE_TOOLS['sessions:write']).toEqual(['log_session']);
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

  it('refuses log_session to every token without sessions:write, legacy write tokens included', async () => {
    const { user, calls, snapshot } = await seed('mcp-scopes-sessions-denied@test.dev');
    const before = await snapshot();

    for (const scopes of [
      [],
      ['programs:write', 'equipment:write', 'profile:write'],
    ] as McpScope[][]) {
      const client = await connect(user.id, scopes);
      for (const args of [{ confirmed: true }, { dryRun: true }]) {
        const denied = await client.callTool({
          name: 'log_session',
          arguments: { ...calls.log_session, ...args },
        });
        expect(denied.isError, scopes.join('+')).toBe(true);
        expect(textOf(denied)).toMatch(/sessions:write scope/);
      }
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
    const representative: Record<McpScope, string> = {
      'programs:write': 'update_program_metadata',
      'equipment:write': 'update_gym_free_weights',
      'profile:write': 'update_user_properties',
      'sessions:write': 'log_session',
      'sessions:edit': 'edit_historical_strength_set',
    };
    const scopes = Object.keys(representative) as Array<keyof typeof representative>;

    for (const granted of scopes) {
      const { user, calls } = await seed(`mcp-scopes-only-${granted.replace(':', '-')}@test.dev`);
      const client = await connect(user.id, [granted]);

      for (const scope of scopes) {
        const response = await call(client, calls, representative[scope], scope === granted);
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
      // The seed holds one session; log_session adds one.
      expect(await db.session.count({ where: { userId: user.id } })).toBe(
        granted === 'sessions:write' ? 2 : 1,
      );
    }
  });

  // The order each scope's tools are called in, so that every call has what
  // it needs: the reorder runs while the workout still has its one exercise,
  // the undo after the apply, the removal last.
  const GRANTED_ORDER: Record<McpScope, string[]> = {
    'programs:write': [
      'create_program',
      'update_program_metadata',
      'add_workout',
      'reorder_workout_exercises',
      'update_program_exercise',
      'add_program_exercise',
      'activate_program',
      'remove_program_exercise',
    ],
    'equipment:write': [
      'update_gym_free_weights',
      'upsert_gym_equipment',
      'set_gym_equipment_image',
      'apply_historical_equipment_backfill',
      'undo_historical_equipment_backfill',
    ],
    'profile:write': ['update_user_properties'],
    'sessions:write': ['log_session'],
    'sessions:edit': ['edit_historical_strength_set'],
  };

  it('lets a token holding one scope call every tool of that scope, and no other write tool', async () => {
    // Every grantable scope is exercised, and every tool of it is in the order.
    expect(GYMCOACH_MCP_GRANTABLE_SCOPES).toEqual(
      MCP_SCOPES.filter((scope) => GRANTED_ORDER[scope].length > 0),
    );
    for (const scope of MCP_SCOPES) {
      expect([...GRANTED_ORDER[scope]].sort(), scope).toEqual(
        [...GYMCOACH_MCP_SCOPE_TOOLS[scope]].sort(),
      );
    }

    for (const granted of GYMCOACH_MCP_GRANTABLE_SCOPES) {
      const { user, calls } = await seed(`mcp-scopes-all-${granted.replace(':', '-')}@test.dev`);
      const client = await connect(user.id, [granted]);

      for (const tool of GRANTED_ORDER[granted]) {
        if (tool === 'undo_historical_equipment_backfill') {
          const listed = await client.callTool({
            name: 'list_historical_equipment_backfills',
            arguments: {},
          });
          const audits = (listed.structuredContent as { backfills: Array<{ auditId: string }> })
            .backfills;
          expect(audits).toHaveLength(1);
          calls[tool] = { auditId: audits[0]!.auditId };
        }
        const response = await call(client, calls, tool, true);
        expect(response.isError, `${granted} -> ${tool}: ${textOf(response)}`).toBeFalsy();
      }

      for (const { scope, tool } of scopedTools.filter((entry) => entry.scope !== granted)) {
        const denied = await call(client, calls, tool);
        expect(denied.isError, `${granted} -> ${tool}`).toBe(true);
        expect(textOf(denied), tool).toContain(`lacks the ${scope} scope, which ${tool} requires`);
      }
    }
  });

  it('keeps every read tool open to a token without any scope', async () => {
    const { user } = await seed('mcp-scopes-reads@test.dev');
    const client = await connect(user.id, []);

    for (const tool of [
      'list_programs',
      'list_gyms',
      'get_training_context',
      'list_exercises',
      'list_sessions',
    ]) {
      const response = await client.callTool({ name: tool, arguments: {} });
      expect(response.isError, tool).toBeFalsy();
    }
  });
});
