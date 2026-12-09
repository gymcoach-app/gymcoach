import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { consumeMcpWriteQuota, MCP_WRITE_RATE_LIMIT } from '@/lib/mcp/limits';
import {
  createGymCoachMcpServer,
  GYMCOACH_MCP_PREVIEW_TOOLS,
  GYMCOACH_MCP_SCOPE_TOOLS,
} from '@/lib/mcp/server';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';
import { resetMcpWriteAuditThrottles } from '@/lib/mcp/write-audit';
import type { PreviewChange } from '@/lib/mcp/write-preview';
import { buildProgramFromGenerated } from '@/lib/program-generation';
import { resetRateLimits } from '@/lib/rate-limit';

// Issue #331, step 4: preview before writing. A covered write tool called
// with dryRun: true returns the exact diff of its write and saves nothing; the
// confirming call may send the previewToken back and is refused with a
// conflict when the previewed state changed.

const GRANTABLE: McpScope[] = ['programs:write', 'equipment:write', 'profile:write'];

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

beforeEach(() => {
  resetRateLimits();
  resetMcpWriteAuditThrottles();
});

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string, tokenId: string, scopes: readonly McpScope[]) {
  const server = createGymCoachMcpServer({
    principal: { tokenId, userId, scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'write-preview-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const textOf = (response: unknown) =>
  JSON.stringify((response as { content?: unknown }).content ?? '');

interface PreviewResult {
  dryRun: true;
  saved: false;
  tool: string;
  previewToken: string;
  summary: { create: number; update: number; delete: number };
  changes: PreviewChange[];
  next: string;
}

const squat = {
  name: 'Back Squat',
  muscleGroup: 'QUADS',
  category: 'COMPOUND',
  targetSets: 3,
  targetRepsMin: 5,
  targetRepsMax: 8,
  targetRIR: 2,
  restSec: 120,
} as const;
const legCurl = {
  ...squat,
  name: 'Leg Curl',
  muscleGroup: 'HAMSTRINGS',
  category: 'ISOLATION',
} as const;

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x', bodyweight: 75 } });
  const gym = await db.gym.create({
    data: { userId: user.id, name: `Preview gym ${email}`, dumbbellWeights: [10, 20] },
  });
  await db.user.update({ where: { id: user.id }, data: { activeGymId: gym.id } });
  const cableRow = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Preview cable row',
      muscleGroup: 'BACK_THICKNESS',
      category: 'COMPOUND',
      equipmentType: 'CABLE',
    },
  });
  const equipment = await db.gymEquipment.create({
    data: {
      gymId: gym.id,
      name: 'Preview cable stack',
      equipmentType: 'CABLE',
      weightOptions: [10, 20, 30],
      exerciseLinks: { create: { exerciseId: cableRow.id } },
    },
  });
  const programId = await buildProgramFromGenerated(user.id, {
    name: `Preview program ${email}`,
    phase: 'Hypertrophy',
    workouts: [{ name: 'Legs', exercises: [squat, legCurl] }],
  });
  const workout = await db.workout.findFirstOrThrow({
    where: { programId },
    include: { exercises: { orderBy: { order: 'asc' } } },
  });
  const [first, second] = workout.exercises;

  // One call per covered tool, in an order where each still has what it
  // needs once the earlier ones are confirmed (the removal last).
  const calls: Array<[string, Record<string, unknown>]> = [
    ['update_gym_free_weights', { gymId: gym.id, dumbbellWeights: [99] }],
    [
      'upsert_gym_equipment',
      {
        gymId: gym.id,
        name: 'Preview leg press',
        equipmentType: 'MACHINE',
        weightOptions: [20, 40],
        exerciseIds: [cableRow.id],
      },
    ],
    [
      'create_program',
      {
        program: {
          name: 'New program',
          phase: 'Base',
          workouts: [{ name: 'A', exercises: [squat, { ...squat, name: 'Hack Squat' }] }],
        },
      },
    ],
    ['update_program_metadata', { programId, values: { name: 'Renamed', phase: 'Base' } }],
    ['add_workout', { programId, workout: { name: 'Extra day', exercises: [squat] } }],
    [
      'reorder_workout_exercises',
      { workoutId: workout.id, programExerciseIds: [second!.id, first!.id] },
    ],
    ['update_program_exercise', { programExerciseId: first!.id, targetSets: 5 }],
    ['add_program_exercise', { workoutId: workout.id, exercise: { ...squat, name: 'Leg Press' } }],
    ['activate_program', { programId }],
    ['remove_program_exercise', { programExerciseId: second!.id }],
  ];
  return {
    user,
    gym,
    equipment,
    cableRow,
    programId,
    workout,
    first: first!,
    second: second!,
    calls,
  };
}

// Everything the covered tools can write, for one user, plus the audit log.
async function userState(userId: string) {
  const [
    user,
    programs,
    workouts,
    programExercises,
    exercises,
    gyms,
    equipment,
    links,
    configs,
    audit,
  ] = await Promise.all([
    db.user.findUniqueOrThrow({ where: { id: userId } }),
    db.program.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
    db.workout.findMany({ where: { program: { userId } }, orderBy: { id: 'asc' } }),
    db.programExercise.findMany({
      where: { workout: { program: { userId } } },
      orderBy: { id: 'asc' },
    }),
    db.exercise.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
    db.gym.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
    db.gymEquipment.findMany({ where: { gym: { userId } }, orderBy: { id: 'asc' } }),
    db.gymEquipmentExercise.findMany({
      where: { equipment: { gym: { userId } } },
      orderBy: [{ equipmentId: 'asc' }, { exerciseId: 'asc' }],
    }),
    db.gymExerciseConfig.findMany({ where: { gym: { userId } }, orderBy: { id: 'asc' } }),
    db.mcpWriteAudit.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.stringify({
    user,
    programs,
    workouts,
    programExercises,
    exercises,
    gyms,
    equipment,
    links,
    configs,
    audit,
  });
}

function dryRun(client: Client, tool: string, args: Record<string, unknown>) {
  return client.callTool({ name: tool, arguments: { ...args, dryRun: true } });
}

describe('MCP write preview (dryRun)', () => {
  it('covers the multi-row program and gym write tools', () => {
    const writeTools = MCP_SCOPES.flatMap((scope) => GYMCOACH_MCP_SCOPE_TOOLS[scope]);
    for (const tool of GYMCOACH_MCP_PREVIEW_TOOLS) expect(writeTools).toContain(tool);
    expect([...GYMCOACH_MCP_PREVIEW_TOOLS]).toEqual(
      expect.arrayContaining([
        'create_program',
        'add_workout',
        'reorder_workout_exercises',
        'upsert_gym_equipment',
        'update_program_exercise',
        'remove_program_exercise',
        'activate_program',
      ]),
    );
  });

  it('previews every covered tool without changing anything, audit log included', async () => {
    const { user, calls } = await seed('mcp-preview-nomutation@test.dev');
    expect(calls.map(([tool]) => tool).sort()).toEqual([...GYMCOACH_MCP_PREVIEW_TOOLS].sort());
    const client = await connect(user.id, 'token-preview-nomutation', GRANTABLE);

    for (const [tool, args] of calls) {
      const before = await userState(user.id);
      const response = await dryRun(client, tool, args);
      expect(response.isError, `${tool}: ${textOf(response)}`).toBeFalsy();
      const preview = response.structuredContent as unknown as PreviewResult;
      expect(preview, tool).toMatchObject({ dryRun: true, saved: false, tool });
      expect(preview.previewToken, tool).toMatch(/^[0-9a-f]{64}$/);
      expect(preview.changes.length, tool).toBeGreaterThan(0);
      expect(preview.summary.create + preview.summary.update + preview.summary.delete, tool).toBe(
        preview.changes.length,
      );
      // The database, the audit log included, is exactly as it was.
      expect(await userState(user.id), tool).toBe(before);
    }
  });

  it('shows rows to create with placeholder ids, field updates with before and after, and deletions', async () => {
    const { user, gym, cableRow, first, second, calls } = await seed('mcp-preview-diff@test.dev');
    const client = await connect(user.id, 'token-preview-diff', GRANTABLE);
    const args = Object.fromEntries(calls);
    const previewOf = async (tool: string) =>
      (await dryRun(client, tool, args[tool]!)).structuredContent as unknown as PreviewResult;

    const update = await previewOf('update_program_exercise');
    expect(update.changes).toEqual([
      {
        entity: 'programExercise',
        id: first.id,
        action: 'update',
        fields: { targetSets: { before: 3, after: 5 } },
      },
    ]);

    const freeWeights = await previewOf('update_gym_free_weights');
    expect(freeWeights.changes).toEqual([
      {
        entity: 'gym',
        id: gym.id,
        action: 'update',
        fields: { dumbbellWeights: { before: [10, 20], after: [99] } },
      },
    ]);

    const removal = await previewOf('remove_program_exercise');
    expect(removal.changes).toEqual([
      expect.objectContaining({
        entity: 'programExercise',
        id: second.id,
        action: 'delete',
        values: expect.objectContaining({ id: second.id, targetSets: 3 }),
      }),
    ]);

    const reorder = await previewOf('reorder_workout_exercises');
    expect(reorder.changes).toHaveLength(2);
    expect(reorder.changes).toEqual(
      expect.arrayContaining([
        {
          entity: 'programExercise',
          id: first.id,
          action: 'update',
          fields: { order: { before: 1, after: 2 } },
        },
        {
          entity: 'programExercise',
          id: second.id,
          action: 'update',
          fields: { order: { before: 2, after: 1 } },
        },
      ]),
    );

    // create_program: one program, one workout, two program exercises and
    // one new catalog exercise (Back Squat already exists, Hack Squat not).
    const created = await previewOf('create_program');
    expect(created.summary).toEqual({ create: 5, update: 0, delete: 0 });
    for (const change of created.changes) expect(change.id).toMatch(/^new:/);
    const workout = created.changes.find((change) => change.entity === 'workout');
    expect(workout).toMatchObject({
      action: 'create',
      id: 'new:workout:1',
      values: { id: 'new:workout:1', programId: 'new:program:1', name: 'A' },
    });
    expect(created.changes.find((change) => change.entity === 'exercise')).toMatchObject({
      action: 'create',
      values: { name: 'Hack Squat' },
    });
    // The new rows refer to each other by placeholder, and to the existing
    // catalog row (Back Squat) by its real id.
    const backSquat = await db.exercise.findFirstOrThrow({
      where: { userId: user.id, name: 'Back Squat' },
    });
    const newRows = created.changes.filter((change) => change.entity === 'programExercise');
    expect(newRows.map((change) => change.action === 'create' && change.values.exerciseId)).toEqual(
      [backSquat.id, 'new:exercise:1'],
    );
    expect(
      newRows.every(
        (change) => change.action === 'create' && change.values.workoutId === 'new:workout:1',
      ),
    ).toBe(true);

    // upsert_gym_equipment: the item, its link and the exercise config it syncs.
    const upsert = await previewOf('upsert_gym_equipment');
    expect(upsert.changes.map((change) => [change.entity, change.action])).toEqual([
      ['gymEquipment', 'create'],
      ['gymEquipmentExercise', 'create'],
      ['gymExerciseConfig', 'create'],
    ]);
    expect(upsert.changes[1]).toMatchObject({
      id: `new:gymEquipment:1|${cableRow.id}`,
      values: { equipmentId: 'new:gymEquipment:1', exerciseId: cableRow.id },
    });
    expect(upsert.changes[2]).toMatchObject({
      values: { gymId: gym.id, exerciseId: cableRow.id, isAvailable: true },
    });
  });

  it('confirms every covered tool with its preview token and saves what was previewed', async () => {
    const { user, first, second, programId, calls } = await seed('mcp-preview-confirm@test.dev');
    const client = await connect(user.id, 'token-preview-confirm', GRANTABLE);

    for (const [tool, args] of calls) {
      const preview = (await dryRun(client, tool, args))
        .structuredContent as unknown as PreviewResult;
      const response = await client.callTool({
        name: tool,
        arguments: { ...args, confirmed: true, previewToken: preview.previewToken },
      });
      expect(response.isError, `${tool}: ${textOf(response)}`).toBeFalsy();
    }

    const program = await db.program.findUniqueOrThrow({ where: { id: programId } });
    expect(program).toMatchObject({ name: 'Renamed', isActive: true });
    expect(await db.programExercise.findUnique({ where: { id: second.id } })).toBeNull();
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      targetSets: 5,
    });
    expect(await db.program.count({ where: { userId: user.id, name: 'New program' } })).toBe(1);
    const audit = await db.mcpWriteAudit.findMany({ where: { userId: user.id } });
    // One OK row per confirmed call; the dry runs left none.
    expect(audit).toHaveLength(calls.length);
    expect(audit.every((row) => row.outcome === 'OK')).toBe(true);
  });

  it('refuses a confirmation after a stale preview, saves nothing and records a conflict', async () => {
    const { user, first, programId, calls } = await seed('mcp-preview-stale@test.dev');
    const client = await connect(user.id, 'token-preview-stale', GRANTABLE);
    const args = Object.fromEntries(calls);

    const preview = (await dryRun(client, 'update_program_exercise', args.update_program_exercise!))
      .structuredContent as unknown as PreviewResult;
    // The trainee edits the same row in the app between preview and confirm.
    await db.programExercise.update({ where: { id: first.id }, data: { targetSets: 4 } });

    const stale = await client.callTool({
      name: 'update_program_exercise',
      arguments: {
        ...args.update_program_exercise,
        confirmed: true,
        previewToken: preview.previewToken,
      },
    });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain('Preview conflict');
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      targetSets: 4,
    });
    const rows = await db.mcpWriteAudit.findMany({ where: { userId: user.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tool: 'update_program_exercise',
      outcome: 'ERROR',
      errorCode: 'conflict',
    });

    // A token of a preview of other arguments does not confirm these ones.
    const fresh = (await dryRun(client, 'update_program_exercise', args.update_program_exercise!))
      .structuredContent as unknown as PreviewResult;
    const otherArgs = await client.callTool({
      name: 'update_program_exercise',
      arguments: {
        programExerciseId: first.id,
        targetSets: 6,
        confirmed: true,
        previewToken: fresh.previewToken,
      },
    });
    expect(otherArgs.isError).toBe(true);
    expect(textOf(otherArgs)).toContain('Preview conflict');
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: first.id } })).toMatchObject({
      targetSets: 4,
    });

    // Activation: another program became active since the preview.
    const activation = (await dryRun(client, 'activate_program', { programId }))
      .structuredContent as unknown as PreviewResult;
    const other = await db.program.create({
      data: { userId: user.id, name: 'Other', phase: 'Base', isActive: true },
    });
    const staleActivation = await client.callTool({
      name: 'activate_program',
      arguments: { programId, confirmed: true, previewToken: activation.previewToken },
    });
    expect(staleActivation.isError).toBe(true);
    expect(textOf(staleActivation)).toContain('Preview conflict');
    expect(await db.program.findUniqueOrThrow({ where: { id: other.id } })).toMatchObject({
      isActive: true,
    });
    expect(await db.program.findUniqueOrThrow({ where: { id: programId } })).toMatchObject({
      isActive: false,
    });
  });

  it('refuses a write that sends neither confirmed nor dryRun, and saves nothing', async () => {
    const { user, first } = await seed('mcp-preview-unconfirmed@test.dev');
    const client = await connect(user.id, 'token-preview-unconfirmed', GRANTABLE);
    const before = await db.programExercise.findUniqueOrThrow({ where: { id: first.id } });

    for (const extra of [{}, { dryRun: false }]) {
      const response = await client.callTool({
        name: 'update_program_exercise',
        arguments: { programExerciseId: first.id, targetSets: 5, ...extra },
      });
      expect(response.isError).toBe(true);
      expect(textOf(response)).toContain('confirmed: true');
    }
    expect(await db.programExercise.findUniqueOrThrow({ where: { id: first.id } })).toEqual(before);
  });

  it('needs the scope of the write for a dry run, and audits no dry run', async () => {
    const { user, calls } = await seed('mcp-preview-scope@test.dev');
    const scopeOf = (tool: string) =>
      MCP_SCOPES.find((scope) => (GYMCOACH_MCP_SCOPE_TOOLS[scope] as string[]).includes(tool))!;

    const before = await userState(user.id);
    for (const [tool, args] of calls) {
      const scope = scopeOf(tool);
      const client = await connect(
        user.id,
        `token-preview-no-${scope}`,
        GRANTABLE.filter((candidate) => candidate !== scope),
      );
      const denied = await dryRun(client, tool, args);
      expect(denied.isError, tool).toBe(true);
      expect(textOf(denied), tool).toContain(`lacks the ${scope} scope`);
      expect(textOf(denied), tool).not.toContain('previewToken');
    }
    const readOnly = await connect(user.id, 'token-preview-read-only', []);
    for (const [tool, args] of calls) {
      const denied = await dryRun(readOnly, tool, args);
      expect(denied.isError, tool).toBe(true);
      expect(textOf(denied), tool).toContain('scope');
    }
    // Nothing changed, and the refused dry runs left no audit row.
    expect(await userState(user.id)).toBe(before);
  });

  it("never previews another user's rows", async () => {
    const owner = await seed('mcp-preview-owner@test.dev');
    const intruder = await seed('mcp-preview-intruder@test.dev');
    const client = await connect(intruder.user.id, 'token-preview-intruder', GRANTABLE);
    const ownerBefore = await userState(owner.user.id);
    const intruderBefore = await userState(intruder.user.id);

    // The owner's ids in every call that names a row, sent by the intruder's
    // token (create_program names none: it only ever writes the caller's own).
    for (const [tool, args] of owner.calls.filter(([name]) => name !== 'create_program')) {
      const response = await dryRun(client, tool, args);
      expect(response.isError, `${tool}: ${textOf(response)}`).toBe(true);
      expect(textOf(response), tool).toMatch(/not found/i);
      expect(textOf(response), tool).not.toContain(owner.user.email);
      expect(textOf(response), tool).not.toContain('Preview program');
      expect(textOf(response), tool).not.toContain('previewToken');
    }
    expect(await userState(owner.user.id)).toBe(ownerBefore);
    expect(await userState(intruder.user.id)).toBe(intruderBefore);
  });

  it('spends the dry-run budget, not the write budget', async () => {
    const { user, calls } = await seed('mcp-preview-quota@test.dev');
    const tokenId = 'token-preview-quota';
    const client = await connect(user.id, tokenId, GRANTABLE);
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) consumeMcpWriteQuota(tokenId);

    const [tool, args] = calls[0]!;
    const preview = await dryRun(client, tool, args);
    expect(preview.isError, textOf(preview)).toBeFalsy();
    const write = await client.callTool({ name: tool, arguments: { ...args, confirmed: true } });
    expect(write.isError).toBe(true);
    expect(textOf(write)).toContain('Too many write calls');
  });
});
