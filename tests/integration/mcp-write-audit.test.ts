import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { consumeMcpWriteQuota, MCP_WRITE_RATE_LIMIT } from '@/lib/mcp/limits';
import { createGymCoachMcpServer, GYMCOACH_MCP_SCOPE_TOOLS } from '@/lib/mcp/server';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';
import {
  MCP_WRITE_AUDIT_MAX_FAILURE_ROWS,
  MCP_WRITE_AUDIT_MAX_ROWS,
  MCP_WRITE_AUDIT_REFUSAL_WINDOW_MS,
  MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS,
  MCP_WRITE_AUDIT_SUMMARY_MAX_STRING,
  pruneMcpWriteAudit,
  resetMcpWriteAuditThrottles,
  sweepExpiredMcpWriteAudit,
} from '@/lib/mcp/write-audit';
import { buildProgramFromGenerated } from '@/lib/program-generation';
import { resetRateLimits } from '@/lib/rate-limit';
import type { Prisma } from '@/lib/prisma-client';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

import { GET as getTokenAudit } from '@/app/api/mcp-tokens/[id]/audit/route';

// Issue #331, step 3: one McpWriteAudit row per MCP write tool call, on
// success (same transaction as the write), refusal and failure.

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const GRANTABLE: McpScope[] = [
  'programs:write',
  'equipment:write',
  'profile:write',
  'sessions:write',
];

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

beforeEach(() => {
  resetRateLimits();
  resetMcpWriteAuditThrottles();
});

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

async function connect(userId: string, tokenId: string, scopes: readonly McpScope[]) {
  const server = createGymCoachMcpServer({
    principal: { tokenId, userId, scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'write-audit-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const textOf = (response: unknown) =>
  JSON.stringify((response as { content?: unknown }).content ?? '');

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
    data: { userId: user.id, name: 'Audit gym', dumbbellWeights: [10, 20] },
  });
  await db.user.update({ where: { id: user.id }, data: { activeGymId: gym.id } });
  const cableRow = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Audit cable row',
      muscleGroup: 'BACK_THICKNESS',
      category: 'COMPOUND',
      equipmentType: 'CABLE',
    },
  });
  const equipment = await db.gymEquipment.create({
    data: {
      gymId: gym.id,
      name: 'Audit cable stack',
      equipmentType: 'CABLE',
      weightOptions: [10, 20, 30],
      imageData: new Uint8Array(PNG),
      imageMimeType: 'image/png',
      exerciseLinks: { create: { exerciseId: cableRow.id } },
    },
  });
  const programId = await buildProgramFromGenerated(user.id, {
    name: 'Audit program',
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
    log_session: {
      importKey: 'audit-sheet-1',
      startedAt: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
      durationMin: 60,
      exercises: [{ exerciseId: cableRow.id, sets: [{ weight: 30, reps: 8 }] }],
    },
  };
  return { user, gym, equipment, programId, calls };
}

function call(client: Client, calls: Record<string, Record<string, unknown>>, tool: string) {
  return client.callTool({ name: tool, arguments: { confirmed: true, ...calls[tool] } });
}

const scopedTools = MCP_SCOPES.flatMap((scope) =>
  GYMCOACH_MCP_SCOPE_TOOLS[scope].map((tool) => ({ scope, tool })),
);

// Every write tool, in an order where each call has what it needs (the
// reorder while the workout still has one exercise, the undo after the
// apply, the removal last).
const SUCCESS_ORDER = [
  'update_user_properties',
  'update_gym_free_weights',
  'upsert_gym_equipment',
  'set_gym_equipment_image',
  'apply_historical_equipment_backfill',
  'undo_historical_equipment_backfill',
  'create_program',
  'update_program_metadata',
  'add_workout',
  'reorder_workout_exercises',
  'update_program_exercise',
  'add_program_exercise',
  'activate_program',
  'remove_program_exercise',
  'log_session',
];

async function auditRows(userId: string) {
  return db.mcpWriteAudit.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
  });
}

describe('MCP write audit log', () => {
  it('writes exactly one OK row per successful call of every write tool', async () => {
    expect([...SUCCESS_ORDER].sort()).toEqual(scopedTools.map(({ tool }) => tool).sort());
    const { user, calls } = await seed('mcp-audit-ok@test.dev');
    const client = await connect(user.id, 'token-audit-ok', GRANTABLE);

    for (const tool of SUCCESS_ORDER) {
      if (tool === 'undo_historical_equipment_backfill') {
        const backfill = await db.mcpHistoricalEquipmentBackfillAudit.findFirstOrThrow({
          where: { userId: user.id },
        });
        calls[tool] = { auditId: backfill.id };
      }
      const before = await db.mcpWriteAudit.count({ where: { userId: user.id } });
      const response = await call(client, calls, tool);
      expect(response.isError, `${tool}: ${textOf(response)}`).toBeFalsy();

      const rows = await auditRows(user.id);
      expect(rows, tool).toHaveLength(before + 1);
      const row = rows[rows.length - 1]!;
      expect(row, tool).toMatchObject({
        tool,
        tokenId: 'token-audit-ok',
        scope: scopedTools.find((entry) => entry.tool === tool)!.scope,
        outcome: 'OK',
        errorCode: null,
      });
      expect(row.argsHash, tool).toMatch(/^[0-9a-f]{64}$/);
      // The confirmation flag is not part of the summary.
      expect(row.argsSummary, tool).not.toHaveProperty('confirmed');
    }
  });

  it('writes exactly one REFUSED row per refused call of every write tool, and nothing else', async () => {
    const { user, calls } = await seed('mcp-audit-refused@test.dev');

    for (const { scope, tool } of scopedTools) {
      const others = MCP_SCOPES.filter((candidate) => candidate !== scope);
      const client = await connect(user.id, `token-${scope}`, others);
      const before = await db.mcpWriteAudit.count({ where: { userId: user.id } });
      const denied = await call(client, calls, tool);
      expect(denied.isError, tool).toBe(true);

      const rows = await auditRows(user.id);
      expect(rows, tool).toHaveLength(before + 1);
      expect(rows[rows.length - 1], tool).toMatchObject({
        tool,
        scope,
        tokenId: `token-${scope}`,
        outcome: 'REFUSED',
        errorCode: 'missing_scope',
      });
    }
    // The refusals changed nothing the tools write.
    expect(await db.program.count({ where: { userId: user.id } })).toBe(1);
    expect(await db.bodyweightEntry.count({ where: { userId: user.id } })).toBe(0);
  });

  it('records a failed call as one ERROR row with a short code and no message', async () => {
    const { user } = await seed('mcp-audit-error@test.dev');
    const client = await connect(user.id, 'token-audit-error', GRANTABLE);

    const missing = await client.callTool({
      name: 'remove_program_exercise',
      arguments: { confirmed: true, programExerciseId: 'clx0000000000000000000000' },
    });
    expect(missing.isError).toBe(true);
    expect(textOf(missing)).toContain('Program exercise not found');

    const rows = await auditRows(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      tool: 'remove_program_exercise',
      outcome: 'ERROR',
      errorCode: 'not_found',
    });
    expect(JSON.stringify(rows[0])).not.toContain('not found.');
  });

  it('rolls the write back when its audit row cannot be written, and tells the client nothing more', async () => {
    const { user, programId } = await seed('mcp-audit-rollback@test.dev');
    const client = await connect(user.id, 'token-audit-rollback', GRANTABLE);

    // The next transaction gets a client whose audit insert fails; every
    // other statement of the write runs for real.
    const realTransaction = db.$transaction.bind(db) as (
      fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) => Promise<unknown>;
    vi.spyOn(db, '$transaction').mockImplementationOnce(((
      fn: (tx: Prisma.TransactionClient) => Promise<unknown>,
    ) =>
      realTransaction((tx) =>
        fn(
          new Proxy(tx, {
            get(target, property, receiver) {
              if (property === 'mcpWriteAudit') {
                return {
                  create: () => Promise.reject(new Error('audit table is gone (secret detail)')),
                };
              }
              return Reflect.get(target, property, receiver);
            },
          }),
        ),
      )) as never);

    const response = await client.callTool({
      name: 'update_program_metadata',
      arguments: { confirmed: true, programId, values: { name: 'Never saved', phase: 'Base' } },
    });
    expect(response.isError).toBe(true);
    expect(textOf(response)).toContain('Server error.');
    expect(textOf(response)).not.toContain('secret detail');

    // The write did not happen.
    const program = await db.program.findUniqueOrThrow({ where: { id: programId } });
    expect(program.name).toBe('Audit program');
    // The failure itself is on record, separately.
    const rows = await auditRows(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'ERROR', errorCode: 'audit_failed' });
  });

  it('keeps the refusal answer when the refusal row cannot be written', async () => {
    const { user, programId } = await seed('mcp-audit-refusal-failure@test.dev');
    const client = await connect(user.id, 'token-audit-refusal-failure', []);
    vi.spyOn(db.mcpWriteAudit, 'create').mockRejectedValueOnce(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const denied = await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });
    expect(denied.isError).toBe(true);
    expect(textOf(denied)).toContain(
      'read-only: activate_program requires the programs:write scope',
    );
    expect(textOf(denied)).not.toContain('db down');
  });

  // Issue #623: the throttle window starts once the refusal row is written,
  // so a failed insert does not leave the token and tool unaudited.
  it('records the next refusal when the row of the previous one could not be written', async () => {
    const { user, programId } = await seed('mcp-audit-refusal-retry@test.dev');
    const client = await connect(user.id, 'token-audit-refusal-retry', []);
    vi.spyOn(db.mcpWriteAudit, 'create').mockRejectedValueOnce(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const activate = () =>
      client.callTool({ name: 'activate_program', arguments: { confirmed: true, programId } });

    expect((await activate()).isError).toBe(true);
    expect(await auditRows(user.id)).toHaveLength(0);
    expect((await activate()).isError).toBe(true);
    const rows = await auditRows(user.id);
    expect(rows.map((row) => [row.tool, row.outcome, row.errorCode])).toEqual([
      ['activate_program', 'REFUSED', 'missing_scope'],
    ]);
    // Written, the window now holds.
    await activate();
    expect(await auditRows(user.id)).toHaveLength(1);
  });

  // Review of #637: the window opens before the row is inserted, so refused
  // calls in parallel (they spend no quota) still write one row per window.
  it('records one refusal per window when refused calls arrive in parallel', async () => {
    const { user, programId } = await seed('mcp-audit-refusal-parallel@test.dev');
    const readOnly = await connect(user.id, 'token-audit-refusal-parallel', []);
    const denied = await Promise.all(
      Array.from({ length: 10 }, () =>
        readOnly.callTool({ name: 'activate_program', arguments: { confirmed: true, programId } }),
      ),
    );
    expect(denied.every((response) => response.isError)).toBe(true);

    const limitedToken = 'token-audit-rate-parallel';
    const limited = await connect(user.id, limitedToken, GRANTABLE);
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) consumeMcpWriteQuota(limitedToken);
    const refused = await Promise.all(
      Array.from({ length: 10 }, () =>
        limited.callTool({
          name: 'update_user_properties',
          arguments: { confirmed: true, currentWeightKg: 80 },
        }),
      ),
    );
    for (const response of refused) expect(textOf(response)).toContain('Too many write calls');

    const rows = await auditRows(user.id);
    expect(rows.map((row) => [row.tokenId, row.outcome, row.errorCode]).sort()).toEqual([
      ['token-audit-rate-parallel', 'REFUSED', 'rate_limited'],
      ['token-audit-refusal-parallel', 'REFUSED', 'missing_scope'],
    ]);
  });

  it('records the first rate-limited refusal of a window, not every one', async () => {
    const user = await db.user.create({
      data: { email: 'mcp-audit-rate@test.dev', passwordHash: 'x' },
    });
    const client = await connect(user.id, 'token-audit-rate', GRANTABLE);
    for (let i = 0; i < MCP_WRITE_RATE_LIMIT; i++) {
      const ok = await client.callTool({
        name: 'update_user_properties',
        arguments: { confirmed: true, currentWeightKg: 80 },
      });
      expect(ok.isError).toBeFalsy();
    }
    for (let i = 0; i < 3; i++) {
      const refused = await client.callTool({
        name: 'update_user_properties',
        arguments: { confirmed: true, currentWeightKg: 80 },
      });
      expect(textOf(refused)).toContain('Too many write calls');
    }

    const counts = await db.mcpWriteAudit.groupBy({
      by: ['outcome', 'errorCode'],
      where: { userId: user.id },
      _count: { _all: true },
    });
    expect(
      counts.map((group) => [group.outcome, group.errorCode, group._count._all]).sort(),
    ).toEqual([
      ['OK', null, MCP_WRITE_RATE_LIMIT],
      ['REFUSED', 'rate_limited', 1],
    ]);
  });

  it('records the first missing-scope refusal of a window per tool, not every one', async () => {
    const { user, programId } = await seed('mcp-audit-scope-loop@test.dev');
    const client = await connect(user.id, 'token-audit-scope-loop', []);
    const activate = () =>
      client.callTool({ name: 'activate_program', arguments: { confirmed: true, programId } });

    // An agent stuck in a loop on a tool its token cannot use.
    for (let i = 0; i < 5; i++) {
      const denied = await activate();
      expect(denied.isError).toBe(true);
      expect(textOf(denied)).toContain('requires the programs:write scope');
    }
    // Another tool is its own entry, within the same window.
    const otherTool = await client.callTool({
      name: 'update_user_properties',
      arguments: { confirmed: true, currentWeightKg: 80 },
    });
    expect(otherTool.isError).toBe(true);
    // Another token is its own entry too.
    const otherToken = await connect(user.id, 'token-audit-scope-loop-2', []);
    await otherToken.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });

    const rows = await auditRows(user.id);
    expect(rows.map((row) => [row.tokenId, row.tool, row.outcome, row.errorCode])).toEqual([
      ['token-audit-scope-loop', 'activate_program', 'REFUSED', 'missing_scope'],
      ['token-audit-scope-loop', 'update_user_properties', 'REFUSED', 'missing_scope'],
      ['token-audit-scope-loop-2', 'activate_program', 'REFUSED', 'missing_scope'],
    ]);

    // Once the window has passed, the next refusal is recorded again.
    const later = Date.now() + MCP_WRITE_AUDIT_REFUSAL_WINDOW_MS + 1_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    await activate();
    await activate();
    expect(
      await db.mcpWriteAudit.count({
        where: { userId: user.id, tokenId: 'token-audit-scope-loop', tool: 'activate_program' },
      }),
    ).toBe(2);
    // Nothing the refused tools write changed.
    expect(await db.program.count({ where: { userId: user.id, isActive: true } })).toBe(0);
  });

  it('caps the argument summary: long text cut, image bytes left out, tokens redacted', async () => {
    const { user, equipment, programId } = await seed('mcp-audit-caps@test.dev');
    const client = await connect(user.id, 'token-audit-caps', GRANTABLE);
    const longDescription = `gmc_${'s'.repeat(40)} ${'word '.repeat(300)}`.trim();

    const renamed = await client.callTool({
      name: 'update_program_metadata',
      arguments: {
        confirmed: true,
        programId,
        values: { name: 'Capped', phase: 'Base', description: longDescription },
      },
    });
    expect(renamed.isError).toBeFalsy();
    const imageBase64 = PNG.toString('base64') + 'A'.repeat(4000);
    await client.callTool({
      name: 'set_gym_equipment_image',
      arguments: { confirmed: true, equipmentId: equipment.id, imageBase64, mimeType: 'image/png' },
    });

    const rows = await auditRows(user.id);
    expect(rows).toHaveLength(2);
    const [metadata, image] = rows as [(typeof rows)[number], (typeof rows)[number]];

    const values = (metadata.argsSummary as { values: { description: string; name: string } })
      .values;
    expect(values.name).toBe('Capped');
    expect(values.description.length).toBeLessThan(MCP_WRITE_AUDIT_SUMMARY_MAX_STRING + 30);
    expect(values.description).toContain('[redacted]');
    expect(values.description).not.toContain('gmc_');
    expect(JSON.stringify(metadata.argsSummary).length).toBeLessThanOrEqual(
      MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS,
    );

    expect(image.argsSummary).toMatchObject({
      equipmentId: equipment.id,
      imageBase64: `[omitted, ${imageBase64.length} chars]`,
      mimeType: 'image/png',
    });
    expect(JSON.stringify(image.argsSummary)).not.toContain('AAAA');
  });

  it('hashes the arguments so two identical calls match and different ones do not', async () => {
    const { user, programId } = await seed('mcp-audit-hash@test.dev');
    const client = await connect(user.id, 'token-audit-hash', GRANTABLE);
    const rename = (name: string) =>
      client.callTool({
        name: 'update_program_metadata',
        arguments: { confirmed: true, programId, values: { name, phase: 'Base' } },
      });
    await rename('Same');
    await rename('Same');
    await rename('Other');
    const [a, b, c] = await auditRows(user.id);
    expect(a!.argsHash).toBe(b!.argsHash);
    expect(a!.argsHash).not.toBe(c!.argsHash);
  });
});

describe('list_mcp_audit', () => {
  it('lists only the caller own rows, newest first, one page at a time, without a scope', async () => {
    const { user, programId } = await seed('mcp-audit-list-a@test.dev');
    const stranger = await seed('mcp-audit-list-b@test.dev');
    const writer = await connect(user.id, 'token-list-a', GRANTABLE);
    for (const name of ['One', 'Two', 'Three']) {
      await writer.callTool({
        name: 'update_program_metadata',
        arguments: { confirmed: true, programId, values: { name, phase: 'Base' } },
      });
    }
    const strangerWriter = await connect(stranger.user.id, 'token-list-b', GRANTABLE);
    await strangerWriter.callTool({
      name: 'update_program_metadata',
      arguments: {
        confirmed: true,
        programId: stranger.programId,
        values: { name: 'Stranger', phase: 'Base' },
      },
    });

    // A read-only connection can read the log.
    const reader = await connect(user.id, 'token-list-reader', []);
    const first = await reader.callTool({ name: 'list_mcp_audit', arguments: { limit: 2 } });
    expect(first.isError).toBeFalsy();
    const page1 = first.structuredContent as {
      entries: Array<{
        id: string;
        tool: string;
        outcome: string;
        connection: { tokenId: string };
        argsSummary: { values: { name: string } };
      }>;
      nextCursor: string | null;
    };
    expect(page1.entries.map((entry) => entry.argsSummary.values.name)).toEqual(['Three', 'Two']);
    expect(page1.entries[0]).toMatchObject({
      tool: 'update_program_metadata',
      outcome: 'ok',
      connection: { tokenId: 'token-list-a' },
    });
    expect(page1.nextCursor).toBe(page1.entries[1]!.id);

    const second = await reader.callTool({
      name: 'list_mcp_audit',
      arguments: { limit: 2, cursor: page1.nextCursor },
    });
    const page2 = second.structuredContent as typeof page1;
    expect(page2.entries.map((entry) => entry.argsSummary.values.name)).toEqual(['One']);
    expect(page2.nextCursor).toBeNull();

    // Reading wrote nothing.
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(3);

    // The stranger sees only their own row, cannot page from the owner's
    // cursor, and gets nothing for the owner's connection.
    const strangerReader = await connect(stranger.user.id, 'token-list-b-reader', []);
    const own = (await strangerReader.callTool({ name: 'list_mcp_audit', arguments: {} }))
      .structuredContent as typeof page1;
    expect(own.entries.map((entry) => entry.argsSummary.values.name)).toEqual(['Stranger']);
    const foreignCursor = await strangerReader.callTool({
      name: 'list_mcp_audit',
      arguments: { cursor: page1.entries[0]!.id },
    });
    expect(foreignCursor.isError).toBe(true);
    expect(textOf(foreignCursor)).toContain('Unknown cursor');
    const foreignToken = (
      await strangerReader.callTool({
        name: 'list_mcp_audit',
        arguments: { tokenId: 'token-list-a' },
      })
    ).structuredContent as typeof page1;
    expect(foreignToken.entries).toEqual([]);
  });
});

describe('MCP write audit retention', () => {
  async function insertRows(userId: string, count: number, createdAt: (index: number) => Date) {
    await db.mcpWriteAudit.createMany({
      data: Array.from({ length: count }, (_, index) => ({
        userId,
        tokenId: 'token-retention',
        tool: 'activate_program',
        scope: 'programs:write',
        outcome: 'OK' as const,
        argsHash: String(index).padStart(64, '0'),
        argsSummary: { index },
        createdAt: createdAt(index),
      })),
    });
  }

  it('keeps the newest rows up to the cap and drops rows past the age limit, per user', async () => {
    const owner = await db.user.create({
      data: { email: 'mcp-audit-retention@test.dev', passwordHash: 'x' },
    });
    const other = await db.user.create({
      data: { email: 'mcp-audit-retention-other@test.dev', passwordHash: 'x' },
    });
    const now = new Date('2026-12-09T12:00:00.000Z');
    // 10 recent rows, one minute apart (index 0 is the newest), and 3 rows
    // 200 days old.
    await insertRows(owner.id, 10, (index) => new Date(now.getTime() - index * 60_000));
    await insertRows(owner.id, 3, () => new Date(now.getTime() - 200 * 86_400_000));
    await insertRows(other.id, 10, () => new Date(now.getTime() - 200 * 86_400_000));

    const { deleted } = await pruneMcpWriteAudit(owner.id, {
      now,
      maxRows: 4,
      maxAgeDays: 180,
    });
    expect(deleted).toBe(9);
    const kept = await db.mcpWriteAudit.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { argsSummary: true },
    });
    expect(kept.map((row) => (row.argsSummary as { index: number }).index)).toEqual([0, 1, 2, 3]);
    // Another user's rows are untouched, however old.
    expect(await db.mcpWriteAudit.count({ where: { userId: other.id } })).toBe(10);
  });

  // Issue #623: failing calls are cheap to repeat, so they have their own,
  // smaller cap and cannot push an OK row out of the log.
  it('keeps an OK row when a flood of refused and failed calls follows it', async () => {
    expect(MCP_WRITE_AUDIT_MAX_FAILURE_ROWS).toBeLessThan(MCP_WRITE_AUDIT_MAX_ROWS);
    const owner = await db.user.create({
      data: { email: 'mcp-audit-retention-flood@test.dev', passwordHash: 'x' },
    });
    const now = new Date('2026-12-09T12:00:00.000Z');
    const row = (index: number, outcome: 'OK' | 'REFUSED' | 'ERROR') => ({
      userId: owner.id,
      tokenId: 'token-retention-flood',
      tool: 'activate_program',
      scope: 'programs:write',
      outcome,
      errorCode: outcome === 'OK' ? null : outcome === 'REFUSED' ? 'rate_limited' : 'not_found',
      argsHash: String(index).padStart(64, '0'),
      argsSummary: { index },
      // Index 0 is the newest.
      createdAt: new Date(now.getTime() - index * 60_000),
    });
    // The malicious write (index 20), then 20 failing calls after it.
    await db.mcpWriteAudit.createMany({
      data: [
        row(20, 'OK'),
        ...Array.from({ length: 20 }, (_, index) => row(index, index % 2 ? 'REFUSED' : 'ERROR')),
      ],
    });

    const { deleted } = await pruneMcpWriteAudit(owner.id, {
      now,
      maxRows: 5,
      maxFailureRows: 3,
    });
    expect(deleted).toBe(17);
    const kept = await db.mcpWriteAudit.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { outcome: true, argsSummary: true },
    });
    expect(
      kept.map((entry) => [(entry.argsSummary as { index: number }).index, entry.outcome]),
    ).toEqual([
      [0, 'ERROR'],
      [1, 'REFUSED'],
      [2, 'ERROR'],
      [20, 'OK'],
    ]);
  });

  async function createToken(userId: string, id: string, revoked = false) {
    return db.mcpAccessToken.create({
      data: {
        id,
        userId,
        name: id,
        tokenHash: `hash-${id}`,
        tokenPrefix: 'gmc_test...',
        scopes: ['programs:write'],
        revokedAt: revoked ? new Date('2026-12-01T00:00:00.000Z') : null,
      },
    });
  }

  function failureRow(userId: string, tokenId: string, index: number, now: Date) {
    return {
      userId,
      tokenId,
      tool: 'activate_program',
      scope: 'programs:write',
      outcome: 'ERROR' as const,
      errorCode: 'not_found',
      argsHash: String(index).padStart(64, '0'),
      argsSummary: { tokenId, index },
      createdAt: new Date(now.getTime() - index * 60_000),
    };
  }

  // Review of #637: the failure cap is per account, but it never takes the
  // newest failure of a live token, so one token's flood cannot erase the
  // traces of the others.
  it("keeps every live token's newest failure under the failure cap", async () => {
    const owner = await db.user.create({
      data: { email: 'mcp-audit-retention-per-token@test.dev', passwordHash: 'x' },
    });
    await createToken(owner.id, 'token-quiet');
    await createToken(owner.id, 'token-flood');
    const now = new Date('2026-12-09T12:00:00.000Z');
    const row = (tokenId: string, index: number) => ({
      userId: owner.id,
      tokenId,
      tool: 'activate_program',
      scope: 'programs:write',
      outcome: 'ERROR' as const,
      errorCode: 'not_found',
      argsHash: String(index).padStart(64, '0'),
      argsSummary: { tokenId, index },
      createdAt: new Date(now.getTime() - index * 60_000),
    });
    await db.mcpWriteAudit.createMany({
      data: [
        // The quiet token's two failures are the oldest rows.
        row('token-quiet', 30),
        row('token-quiet', 31),
        ...Array.from({ length: 10 }, (_, index) => row('token-flood', index)),
      ],
    });

    await pruneMcpWriteAudit(owner.id, { now, maxRows: 100, maxFailureRows: 3 });
    const kept = await db.mcpWriteAudit.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { argsSummary: true },
    });
    expect(kept.map((entry) => entry.argsSummary)).toEqual([
      { tokenId: 'token-flood', index: 0 },
      { tokenId: 'token-flood', index: 1 },
      { tokenId: 'token-flood', index: 2 },
      { tokenId: 'token-quiet', index: 30 },
    ]);
  });

  // Issue #640: the newest failure of a revoked token, of another user's
  // token or of no token at all is not spared, so a stream of short-lived
  // tokens cannot grow the spared rows toward the total cap and push the OK
  // rows out.
  it("spares only the user's own unrevoked tokens, and the OK rows survive", async () => {
    const owner = await db.user.create({
      data: { email: 'mcp-audit-retention-revoked@test.dev', passwordHash: 'x' },
    });
    const stranger = await db.user.create({
      data: { email: 'mcp-audit-retention-revoked-b@test.dev', passwordHash: 'x' },
    });
    await createToken(owner.id, 'token-live');
    for (let index = 0; index < 4; index += 1) {
      await createToken(owner.id, `token-revoked-${index}`, true);
    }
    await createToken(stranger.id, 'token-foreign');
    const now = new Date('2026-12-09T12:00:00.000Z');
    await db.mcpWriteAudit.createMany({
      data: [
        // Two OK rows, older than every failure.
        ...[50, 51].map((index) => ({
          userId: owner.id,
          tokenId: 'token-live',
          tool: 'activate_program',
          scope: 'programs:write',
          outcome: 'OK' as const,
          argsHash: String(index).padStart(64, '0'),
          argsSummary: { tokenId: 'token-live', index },
          createdAt: new Date(now.getTime() - index * 60_000),
        })),
        failureRow(owner.id, 'token-live', 40, now),
        ...[0, 1, 2, 3].map((index) =>
          failureRow(owner.id, `token-revoked-${index}`, 30 + index, now),
        ),
        failureRow(owner.id, 'token-foreign', 35, now),
        failureRow(owner.id, 'token-unknown', 36, now),
        ...Array.from({ length: 5 }, (_, index) => failureRow(owner.id, 'token-live', index, now)),
      ],
    });

    await pruneMcpWriteAudit(owner.id, { now, maxRows: 8, maxFailureRows: 3 });
    const kept = await db.mcpWriteAudit.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { outcome: true, argsSummary: true },
    });
    expect(
      kept.map((entry) => [(entry.argsSummary as { index: number }).index, entry.outcome]),
    ).toEqual([
      [0, 'ERROR'],
      [1, 'ERROR'],
      [2, 'ERROR'],
      [50, 'OK'],
      [51, 'OK'],
    ]);
  });

  it('spares at most maxSparedFailureRows rows, the newest', async () => {
    const owner = await db.user.create({
      data: { email: 'mcp-audit-retention-spared-cap@test.dev', passwordHash: 'x' },
    });
    for (let index = 0; index < 4; index += 1) {
      await createToken(owner.id, `token-capped-${index}`);
    }
    const now = new Date('2026-12-09T12:00:00.000Z');
    await db.mcpWriteAudit.createMany({
      data: [
        ...[0, 1, 2, 3].map((index) =>
          failureRow(owner.id, `token-capped-${index}`, 20 + index, now),
        ),
        ...Array.from({ length: 5 }, (_, index) =>
          failureRow(owner.id, 'token-capped-0', index, now),
        ),
      ],
    });

    await pruneMcpWriteAudit(owner.id, {
      now,
      maxRows: 100,
      maxFailureRows: 2,
      maxSparedFailureRows: 2,
    });
    const kept = await db.mcpWriteAudit.findMany({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { argsSummary: true },
    });
    // The failure cap keeps indexes 0 and 1. The newest failures of the live
    // tokens are 0, 21, 22 and 23; the spared cap takes the two newest, 0
    // (already kept) and 21.
    expect(kept.map((entry) => (entry.argsSummary as { index: number }).index)).toEqual([0, 1, 21]);
  });

  it('prunes on a write call, at most once per interval', async () => {
    const { user, programId } = await seed('mcp-audit-prune-on-write@test.dev');
    await insertRows(user.id, 2, () => new Date(Date.now() - 400 * 86_400_000));
    const client = await connect(user.id, 'token-prune', GRANTABLE);
    await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });
    const rows = await auditRows(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: 'activate_program', outcome: 'OK' });

    // Within the interval, an expired row is left for the next prune.
    await insertRows(user.id, 1, () => new Date(Date.now() - 400 * 86_400_000));
    await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(3);
  });

  it('prunes on a refused call too, for a user who never makes a successful write', async () => {
    const { user, programId } = await seed('mcp-audit-prune-on-refusal@test.dev');
    // Rows past the age limit, and rows past the row cap.
    await insertRows(user.id, 3, () => new Date(Date.now() - 400 * 86_400_000));
    await insertRows(
      user.id,
      MCP_WRITE_AUDIT_MAX_ROWS,
      (index) => new Date(Date.now() - 60_000 - index),
    );
    const readOnly = await connect(user.id, 'token-prune-refusal', []);
    const denied = await readOnly.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });
    expect(denied.isError).toBe(true);

    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(
      MCP_WRITE_AUDIT_MAX_ROWS,
    );
    const newest = await db.mcpWriteAudit.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    });
    expect(newest).toMatchObject({ tokenId: 'token-prune-refusal', errorCode: 'missing_scope' });
    expect(
      await db.mcpWriteAudit.count({
        where: { userId: user.id, createdAt: { lt: new Date(Date.now() - 180 * 86_400_000) } },
      }),
    ).toBe(0);
  });

  it('prunes on a failed call too', async () => {
    const user = await db.user.create({
      data: { email: 'mcp-audit-prune-on-error@test.dev', passwordHash: 'x' },
    });
    await insertRows(user.id, 2, () => new Date(Date.now() - 400 * 86_400_000));
    const client = await connect(user.id, 'token-prune-error', GRANTABLE);
    await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId: 'clx0000000000000000000000' },
    });
    const rows = await auditRows(user.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ outcome: 'ERROR', errorCode: 'not_found' });
  });

  it('sweeps the expired rows of users who no longer make MCP calls', async () => {
    const idle = await db.user.create({
      data: { email: 'mcp-audit-idle@test.dev', passwordHash: 'x' },
    });
    const active = await db.user.create({
      data: { email: 'mcp-audit-active@test.dev', passwordHash: 'x' },
    });
    await insertRows(idle.id, 3, () => new Date(Date.now() - 200 * 86_400_000));
    await insertRows(idle.id, 2, () => new Date(Date.now() - 10 * 86_400_000));

    // Another user's audited call starts the sweep: the idle user's expired
    // rows go, their recent ones stay.
    const client = await connect(active.id, 'token-sweep', GRANTABLE);
    await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId: 'clx0000000000000000000000' },
    });
    expect(await db.mcpWriteAudit.count({ where: { userId: idle.id } })).toBe(2);

    // The sweep itself, directly: only rows past the age limit, every user.
    await insertRows(idle.id, 1, () => new Date(Date.now() - 200 * 86_400_000));
    const { deleted } = await sweepExpiredMcpWriteAudit();
    expect(deleted).toBe(1);
    expect(await db.mcpWriteAudit.count({ where: { userId: idle.id } })).toBe(2);
  });

  it('never lists a row past the age limit, even before it is swept', async () => {
    const user = await db.user.create({
      data: { email: 'mcp-audit-list-expired@test.dev', passwordHash: 'x' },
    });
    const reader = await connect(user.id, 'token-list-expired', []);
    // The first read runs the sweep; the expired row inserted after it waits
    // for the next one, but is already hidden.
    await reader.callTool({ name: 'list_mcp_audit', arguments: {} });
    await insertRows(user.id, 1, () => new Date(Date.now() - 200 * 86_400_000));
    await insertRows(user.id, 1, () => new Date(Date.now() - 86_400_000));
    const listed = (await reader.callTool({ name: 'list_mcp_audit', arguments: {} }))
      .structuredContent as { entries: unknown[] };
    expect(listed.entries).toHaveLength(1);
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(2);
  });

  it('goes away with the account', async () => {
    // A user with nothing else to delete (sets block a user delete on their
    // own), whose one call fails: an ERROR row is still a row of the account.
    const user = await db.user.create({
      data: { email: 'mcp-audit-cascade@test.dev', passwordHash: 'x' },
    });
    const client = await connect(user.id, 'token-cascade', GRANTABLE);
    await client.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId: 'clx0000000000000000000000' },
    });
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(1);
    await db.user.delete({ where: { id: user.id } });
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe('GET /api/mcp-tokens/[id]/audit', () => {
  it('returns the recent calls of an owned connection, and 404 for a stranger', async () => {
    const { user, programId } = await seed('mcp-audit-route-a@test.dev');
    const stranger = await db.user.create({
      data: { email: 'mcp-audit-route-b@test.dev', passwordHash: 'x' },
    });
    const token = await db.mcpAccessToken.create({
      data: {
        userId: user.id,
        name: 'ChatGPT',
        tokenHash: 'hash-route-a',
        tokenPrefix: 'gmc_route...',
        scopes: ['programs:write'],
      },
    });
    const client = await connect(user.id, token.id, ['programs:write']);
    await client.callTool({ name: 'activate_program', arguments: { confirmed: true, programId } });
    const readOnly = await connect(user.id, token.id, []);
    await readOnly.callTool({
      name: 'activate_program',
      arguments: { confirmed: true, programId },
    });

    const params = { params: Promise.resolve({ id: token.id }) };
    mockUserId.mockResolvedValue(user.id);
    const res = await getTokenAudit(new Request('http://t/api'), params);
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      entries: Array<{ tool: string; outcome: string; errorCode: string | null }>;
    };
    expect(body.entries.map(({ tool, outcome, errorCode }) => [tool, outcome, errorCode])).toEqual([
      ['activate_program', 'refused', 'missing_scope'],
      ['activate_program', 'ok', null],
    ]);
    // Settings gets what was called and how it ended, not the argument digest.
    expect(JSON.stringify(body)).not.toContain('argsHash');

    mockUserId.mockResolvedValue(stranger.id);
    const foreign = await getTokenAudit(new Request('http://t/api'), {
      params: Promise.resolve({ id: token.id }),
    });
    expect(foreign.status).toBe(404);
  });
});
