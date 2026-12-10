import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import {
  MCP_LOG_SESSION_MAX_EXERCISES,
  MCP_LOG_SESSION_MAX_SETS,
  MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE,
} from '@/lib/mcp/limits';
import { createGymCoachMcpServer, GYMCOACH_MCP_SCOPE_TOOLS } from '@/lib/mcp/server';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';
import { logOwnedSession, type LogSessionInput } from '@/lib/mcp/session-writes';
import type { Prisma } from '@/lib/prisma-client';
import { resetMcpWriteAuditThrottles } from '@/lib/mcp/write-audit';
import type { PreviewChange } from '@/lib/mcp/write-preview';
import { resetRateLimits } from '@/lib/rate-limit';

// Issue #331, step 6: session and set writes over MCP. log_session writes one
// finished past session with its sets behind sessions:write; it is
// append-only, idempotent on its importKey, previewable with dryRun, audited,
// size-capped, and every id it takes must be the caller's.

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

async function connect(
  userId: string,
  scopes: readonly McpScope[] = ['sessions:write'],
  tokenId = `token-${userId}-${scopes.join('+') || 'none'}`,
) {
  const server = createGymCoachMcpServer({
    principal: { tokenId, userId, scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const client = new Client({ name: 'session-writes-test', version: '1.0.0' });
  openServers.push(server);
  openClients.push(client);
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  return client;
}

const textOf = (response: unknown) =>
  JSON.stringify((response as { content?: unknown }).content ?? '');

const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(Date.now() - days * DAY);
// One fixed start for every call of the file: a retried import, a preview and
// its confirmation send exactly the same arguments.
const SHEET_START = daysAgo(3).toISOString();

interface LogResult {
  ok: true;
  saved: boolean;
  duplicate: boolean;
  session: {
    id: string;
    importKey: string;
    startedAt: string;
    finishedAt: string;
    workoutId: string | null;
    programId: string | null;
    gymId: string | null;
    freestyle: boolean;
    exerciseCount: number;
    setCount: number;
  };
}

interface PreviewResult {
  dryRun: true;
  saved: false;
  previewToken: string;
  summary: { create: number; update: number; delete: number };
  changes: PreviewChange[];
}

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x', bodyweight: 80 } });
  const gym = await db.gym.create({ data: { userId: user.id, name: `Gym ${email}` } });
  await db.user.update({ where: { id: user.id }, data: { activeGymId: gym.id } });
  const squat = await db.exercise.create({
    data: { userId: user.id, name: 'Back Squat', muscleGroup: 'QUADS', category: 'COMPOUND' },
  });
  const rower = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Rowing Machine',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
    },
  });
  // Adds the bodyweight to its load: the only kind of exercise whose logged
  // sets make log_session read the bodyweight.
  const pullUp = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Pull-up',
      muscleGroup: 'BACK_WIDTH',
      category: 'COMPOUND',
      usesBodyweight: true,
    },
  });
  const program = await db.program.create({
    data: { userId: user.id, name: `Program ${email}`, phase: 'Base' },
  });
  // The workout programs the squat twice (main sets, then back-off sets).
  const workout = await db.workout.create({
    data: {
      programId: program.id,
      name: 'Legs',
      order: 1,
      exercises: {
        create: [
          {
            exerciseId: squat.id,
            order: 1,
            targetSets: 3,
            targetRepsMin: 3,
            targetRepsMax: 5,
            targetRIR: 2,
            restSec: 180,
          },
          {
            exerciseId: squat.id,
            order: 2,
            targetSets: 3,
            targetRepsMin: 8,
            targetRepsMax: 10,
            targetRIR: 2,
            restSec: 120,
          },
        ],
      },
    },
  });
  const rack = await db.gymEquipment.create({
    data: {
      gymId: gym.id,
      name: 'Squat rack',
      equipmentType: 'BARBELL',
      exerciseLinks: { create: { exerciseId: squat.id } },
    },
  });
  // A session the trainee logged in the app, with one set: log_session must
  // never touch it.
  const existing = await db.session.create({
    data: {
      userId: user.id,
      gymId: gym.id,
      startedAt: daysAgo(10),
      finishedAt: new Date(daysAgo(10).getTime() + 60 * 60 * 1000),
    },
  });
  await db.set.create({
    data: {
      sessionId: existing.id,
      exerciseId: squat.id,
      setNumber: 1,
      weight: 90,
      reps: 5,
      completedAt: new Date(daysAgo(10).getTime() + 30 * 60 * 1000),
    },
  });
  return { user, gym, squat, rower, pullUp, program, workout, rack, existing };
}

function sheet(overrides: Record<string, unknown> = {}) {
  return {
    importKey: 'paper-sheet-2026-12-01',
    startedAt: SHEET_START,
    durationMin: 75,
    exercises: [
      {
        name: 'back squat',
        sets: [
          { weight: 100, reps: 5, rir: 2 },
          { weight: 100, reps: 5, rir: 1 },
        ],
      },
      {
        name: 'Rowing Machine',
        sets: [{ durationSec: 600, distanceM: 2500, avgHr: 150, resistanceLevel: 6 }],
      },
    ],
    ...overrides,
  };
}

function logSession(client: Client, args: Record<string, unknown>, controls = { confirmed: true }) {
  return client.callTool({ name: 'log_session', arguments: { ...args, ...controls } });
}

// Every session and set of the user, and the goals, as one comparable value.
async function trainingState(userId: string) {
  const [sessions, sets, goals] = await Promise.all([
    db.session.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
    db.set.findMany({ where: { session: { userId } }, orderBy: { id: 'asc' } }),
    db.exerciseGoal.findMany({ where: { userId }, orderBy: { id: 'asc' } }),
  ]);
  return JSON.stringify({ sessions, sets, goals });
}

describe('MCP log_session', () => {
  it('is the only session write, and it rides on sessions:write alone', () => {
    expect(GYMCOACH_MCP_SCOPE_TOOLS['sessions:write']).toEqual(['log_session']);
    for (const scope of MCP_SCOPES.filter((candidate) => candidate !== 'sessions:write')) {
      expect(GYMCOACH_MCP_SCOPE_TOOLS[scope]).not.toContain('log_session');
    }
  });

  it('saves one finished session with its strength and cardio sets, dated inside the window', async () => {
    const { user, gym, squat, rower } = await seed('log-basic@test.dev');
    const client = await connect(user.id);
    const args = sheet({ notes: 'From the notebook' });

    const response = await logSession(client, args);
    expect(response.isError, textOf(response)).toBeFalsy();
    const saved = response.structuredContent as unknown as LogResult;
    expect(saved).toMatchObject({
      ok: true,
      saved: true,
      duplicate: false,
      session: {
        importKey: 'paper-sheet-2026-12-01',
        freestyle: true,
        workoutId: null,
        gymId: gym.id,
        exerciseCount: 2,
        setCount: 3,
      },
    });

    const row = await db.session.findUniqueOrThrow({
      where: { id: saved.session.id },
      include: { sets: { orderBy: { completedAt: 'asc' } } },
    });
    const startedAt = new Date(args.startedAt as string);
    expect(row.startedAt).toEqual(startedAt);
    expect(row.finishedAt).toEqual(new Date(startedAt.getTime() + 75 * 60 * 1000));
    expect(row.notes).toBe('From the notebook');
    expect(row.sets).toHaveLength(3);
    for (const set of row.sets) {
      expect(set.completedAt.getTime()).toBeGreaterThan(row.startedAt.getTime());
      expect(set.completedAt.getTime()).toBeLessThanOrEqual(row.finishedAt!.getTime());
    }
    expect(row.sets[0]).toMatchObject({
      exerciseId: squat.id,
      setNumber: 1,
      weight: 100,
      reps: 5,
      rir: 2,
      durationSec: null,
    });
    expect(row.sets[1]).toMatchObject({ exerciseId: squat.id, setNumber: 2, rir: 1 });
    // A cardio set is stored like the app stores one: weight 0, 1 rep, no RIR.
    expect(row.sets[2]).toMatchObject({
      exerciseId: rower.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      rir: null,
      durationSec: 600,
      distanceM: 2500,
      avgHr: 150,
      resistanceLevel: 6,
    });
    expect(row.sets[2]!.completedAt).toEqual(row.finishedAt);

    // The read tool returns it.
    const read = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: saved.session.id },
    });
    expect(read.isError).toBeFalsy();
  });

  it('links a workout of the trainee and logs repeated exercises in their blocks', async () => {
    const { user, workout, program } = await seed('log-workout@test.dev');
    const client = await connect(user.id);

    const response = await logSession(
      client,
      sheet({
        workoutId: workout.id,
        exercises: [
          {
            name: 'Back Squat',
            sets: [
              { weight: 120, reps: 3 },
              { weight: 120, reps: 3 },
            ],
          },
          { name: 'Back Squat', sets: [{ weight: 80, reps: 10 }] },
        ],
      }),
    );
    expect(response.isError, textOf(response)).toBeFalsy();
    const saved = response.structuredContent as unknown as LogResult;
    expect(saved.session).toMatchObject({
      workoutId: workout.id,
      programId: program.id,
      freestyle: false,
    });
    const sets = await db.set.findMany({
      where: { sessionId: saved.session.id },
      orderBy: { completedAt: 'asc' },
    });
    expect(sets.map((set) => [set.block, set.setNumber, set.weight])).toEqual([
      [0, 1, 120],
      [0, 2, 120],
      [1, 1, 80],
    ]);
  });

  it('is idempotent on its importKey: a retried import returns the saved session and writes nothing', async () => {
    const { user } = await seed('log-idempotent@test.dev');
    const client = await connect(user.id);

    const first = (await logSession(client, sheet())).structuredContent as unknown as LogResult;
    const after = await trainingState(user.id);

    // The same import again, then the same key with different content: the
    // saved session stays exactly as it is.
    for (const args of [
      sheet(),
      sheet({
        durationMin: 30,
        exercises: [{ name: 'Back Squat', sets: [{ weight: 5, reps: 1 }] }],
      }),
    ]) {
      const retry = await logSession(client, args);
      expect(retry.isError, textOf(retry)).toBeFalsy();
      expect(retry.structuredContent).toMatchObject({
        saved: false,
        duplicate: true,
        session: { id: first.session.id, setCount: 3 },
      });
      expect(await trainingState(user.id)).toBe(after);
    }

    // Another key is another workout.
    const other = await logSession(client, sheet({ importKey: 'paper-sheet-2026-12-02' }));
    expect(other.structuredContent).toMatchObject({ saved: true, duplicate: false });
    expect(await db.session.count({ where: { userId: user.id } })).toBe(3);
  });

  it('keeps one session when two calls with one importKey race', async () => {
    const { user } = await seed('log-race@test.dev');
    const a = await connect(user.id, ['sessions:write'], 'token-race-a');
    const b = await connect(user.id, ['sessions:write'], 'token-race-b');

    const responses = await Promise.all([logSession(a, sheet()), logSession(b, sheet())]);
    expect(
      await db.session.count({ where: { userId: user.id, importKey: sheet().importKey } }),
    ).toBe(1);
    // At least one call saved it; the other either saw it or was refused
    // with a conflict that tells the agent to call again.
    expect(responses.some((response) => !response.isError)).toBe(true);
    for (const response of responses.filter((candidate) => candidate.isError)) {
      expect(textOf(response)).toMatch(/importKey|already exists/);
    }
    // Each user has their own keys.
    const { user: other } = await seed('log-race-other@test.dev');
    const otherClient = await connect(other.id);
    expect((await logSession(otherClient, sheet())).structuredContent).toMatchObject({
      saved: true,
    });
  });

  it('never modifies an existing session or set, whatever it is sent', async () => {
    const { user, existing } = await seed('log-append-only@test.dev');
    const client = await connect(user.id, MCP_SCOPES);
    const before = await db.set.findMany({ where: { sessionId: existing.id } });
    const sessionBefore = await db.session.findUniqueOrThrow({ where: { id: existing.id } });

    // No argument names an existing session or set: an extra key such as a
    // sessionId is not part of the schema and is stripped, so the call can
    // only ever create.
    const response = await logSession(client, {
      ...sheet(),
      sessionId: existing.id,
      setId: before[0]!.id,
    });
    expect(response.isError, textOf(response)).toBeFalsy();
    const saved = response.structuredContent as unknown as LogResult;
    expect(saved.session.id).not.toBe(existing.id);

    expect(await db.set.findMany({ where: { sessionId: existing.id } })).toEqual(before);
    expect(await db.session.findUniqueOrThrow({ where: { id: existing.id } })).toEqual(
      sessionBefore,
    );
    // No tool of the server takes a set id to change.
    const tools = await client.listTools();
    for (const tool of tools.tools) {
      if (tool.annotations?.readOnlyHint) continue;
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).not.toContain('setId');
      expect(Object.keys(tool.inputSchema.properties ?? {}), tool.name).not.toContain('sessionId');
    }
  });

  it('refuses a token without sessions:write, for a write and a dry run, and audits it', async () => {
    const { user } = await seed('log-scope@test.dev');
    const before = await trainingState(user.id);

    for (const scopes of [
      [],
      ['programs:write', 'equipment:write', 'profile:write'],
    ] as McpScope[][]) {
      const client = await connect(user.id, scopes);
      for (const controls of [{ confirmed: true }, { dryRun: true }]) {
        const denied = await logSession(client, sheet(), controls as { confirmed: true });
        expect(denied.isError).toBe(true);
        expect(textOf(denied)).toMatch(
          /requires the sessions:write scope|lacks the sessions:write scope/,
        );
      }
    }
    expect(await trainingState(user.id)).toBe(before);
    const audit = await db.mcpWriteAudit.findMany({
      where: { userId: user.id, tool: 'log_session' },
    });
    expect(audit.length).toBeGreaterThan(0);
    for (const row of audit) {
      expect(row).toMatchObject({
        outcome: 'REFUSED',
        errorCode: 'missing_scope',
        scope: 'sessions:write',
      });
    }
  });

  it("refuses another user's workout, gym and exercise, and drops their equipment", async () => {
    const owner = await seed('log-owner@test.dev');
    const intruder = await seed('log-intruder@test.dev');
    const client = await connect(intruder.user.id);
    const ownerBefore = await trainingState(owner.user.id);
    const intruderBefore = await trainingState(intruder.user.id);

    const refusals: Array<[Record<string, unknown>, RegExp]> = [
      [sheet({ workoutId: owner.workout.id }), /Workout not found/],
      [sheet({ gymId: owner.gym.id }), /Invalid gym/],
      [
        sheet({ exercises: [{ exerciseId: owner.squat.id, sets: [{ weight: 1, reps: 1 }] }] }),
        /Not in the trainee exercise catalog/,
      ],
    ];
    for (const [args, message] of refusals) {
      for (const controls of [{ confirmed: true }, { dryRun: true }]) {
        const response = await logSession(client, args, controls as { confirmed: true });
        expect(response.isError, textOf(response)).toBe(true);
        expect(textOf(response)).toMatch(message);
        expect(textOf(response)).not.toContain(owner.user.email);
      }
    }
    expect(await trainingState(owner.user.id)).toBe(ownerBefore);
    expect(await trainingState(intruder.user.id)).toBe(intruderBefore);

    // A foreign equipment id on a set is decoration, dropped like the set
    // route drops it; the owner's own rack is kept.
    const foreign = await logSession(
      client,
      sheet({
        exercises: [
          { name: 'Back Squat', sets: [{ weight: 100, reps: 5, gymEquipmentId: owner.rack.id }] },
        ],
      }),
    );
    expect(foreign.isError, textOf(foreign)).toBeFalsy();
    const foreignSet = await db.set.findFirstOrThrow({
      where: { sessionId: (foreign.structuredContent as unknown as LogResult).session.id },
    });
    expect(foreignSet.gymEquipmentId).toBeNull();

    const ownClient = await connect(owner.user.id);
    const own = await logSession(
      ownClient,
      sheet({
        exercises: [
          { name: 'Back Squat', sets: [{ weight: 100, reps: 5, gymEquipmentId: owner.rack.id }] },
        ],
      }),
    );
    const ownSet = await db.set.findFirstOrThrow({
      where: { sessionId: (own.structuredContent as unknown as LogResult).session.id },
    });
    expect(ownSet).toMatchObject({
      gymEquipmentId: owner.rack.id,
      equipmentNameSnapshot: 'Squat rack',
    });
  });

  it('applies the rules of the app: catalog only, cardio fields on cardio only, no future session', async () => {
    const { user } = await seed('log-rules@test.dev');
    const client = await connect(user.id);
    const before = await trainingState(user.id);

    const refusals: Array<[Record<string, unknown>, RegExp]> = [
      [
        sheet({ exercises: [{ name: 'Leg Press 3000', sets: [{ weight: 1, reps: 1 }] }] }),
        /Not in the trainee exercise catalog: .*Leg Press 3000.*Nothing was saved/,
      ],
      [
        sheet({
          exercises: [{ name: 'Back Squat', sets: [{ weight: 100, reps: 5, durationSec: 60 }] }],
        }),
        /only valid on cardio exercises/,
      ],
      [
        sheet({ exercises: [{ name: 'Rowing Machine', sets: [{ distanceM: 1000 }] }] }),
        /A cardio set requires a duration/,
      ],
      [
        sheet({ exercises: [{ name: 'Back Squat', sets: [{ reps: 5 }] }] }),
        /a strength set requires weight and reps/,
      ],
      [sheet({ startedAt: new Date(Date.now() + DAY).toISOString() }), /cannot be in the future/],
      [sheet({ startedAt: '1999-12-31T10:00:00Z' }), /Invalid start date/],
      [
        sheet({ exercises: [{ name: 'Back Squat', sets: [{ weight: 501, reps: 5 }] }] }),
        /weight|500/i,
      ],
      [sheet({ importKey: 'has spaces' }), /importKey/],
      [
        sheet({
          exercises: [{ exerciseId: 'x', name: 'Back Squat', sets: [{ weight: 1, reps: 1 }] }],
        }),
        /exactly one of exerciseId or name/,
      ],
    ];
    for (const [args, message] of refusals) {
      const response = await logSession(client, args);
      expect(response.isError, JSON.stringify(args)).toBe(true);
      expect(textOf(response), JSON.stringify(args)).toMatch(message);
    }
    expect(await trainingState(user.id)).toBe(before);
  });

  it('caps the size of one call', async () => {
    const { user } = await seed('log-caps@test.dev');
    const client = await connect(user.id);
    const before = await trainingState(user.id);
    const set = { weight: 60, reps: 10 };

    const tooManyInOneExercise = sheet({
      exercises: [
        { name: 'Back Squat', sets: Array(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE + 1).fill(set) },
      ],
    });
    const tooManyExercises = sheet({
      exercises: Array(MCP_LOG_SESSION_MAX_EXERCISES + 1).fill({ name: 'Back Squat', sets: [set] }),
    });
    const perEntry = Math.ceil((MCP_LOG_SESSION_MAX_SETS + 1) / 4);
    const tooManySets = sheet({
      exercises: Array(4).fill({ name: 'Back Squat', sets: Array(perEntry).fill(set) }),
    });
    // Repeated entries of one exercise still hold at most 50 sets in one block.
    const tooManyInOneBlock = sheet({
      exercises: [
        { name: 'Back Squat', sets: Array(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE).fill(set) },
        { name: 'Back Squat', sets: [set] },
      ],
    });
    for (const args of [tooManyInOneExercise, tooManyExercises, tooManySets, tooManyInOneBlock]) {
      const response = await logSession(client, args);
      expect(response.isError).toBe(true);
    }
    expect(textOf(await logSession(client, tooManyInOneBlock))).toContain(
      `at most ${MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE} sets`,
    );
    expect(await trainingState(user.id)).toBe(before);

    // The largest single exercise and two full blocks go through.
    const allowed = await logSession(
      client,
      sheet({
        exercises: [
          { name: 'Back Squat', sets: Array(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE).fill(set) },
          {
            name: 'Rowing Machine',
            sets: Array(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE).fill({ durationSec: 60 }),
          },
        ],
      }),
    );
    expect(allowed.isError, textOf(allowed)).toBeFalsy();
    expect((allowed.structuredContent as unknown as LogResult).session.setCount).toBe(
      2 * MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE,
    );
  });

  it('previews without saving anything, then confirms exactly the preview with its token', async () => {
    const { user, squat } = await seed('log-preview@test.dev');
    await db.exerciseGoal.create({
      data: { userId: user.id, exerciseId: squat.id, targetWeight: 100, targetReps: 5 },
    });
    const client = await connect(user.id);
    const before = await trainingState(user.id);
    const auditBefore = await db.mcpWriteAudit.count({ where: { userId: user.id } });

    const dry = await logSession(client, sheet(), { dryRun: true } as unknown as {
      confirmed: true;
    });
    expect(dry.isError, textOf(dry)).toBeFalsy();
    const preview = dry.structuredContent as unknown as PreviewResult;
    expect(preview).toMatchObject({ dryRun: true, saved: false });
    // One session, three sets, and the goal the squat sets now achieve.
    expect(preview.summary).toEqual({ create: 4, update: 1, delete: 0 });
    expect(preview.changes.find((change) => change.entity === 'session')).toMatchObject({
      action: 'create',
      id: 'new:session:1',
      values: { importKey: 'paper-sheet-2026-12-01' },
    });
    expect(preview.changes.find((change) => change.entity === 'exerciseGoal')).toMatchObject({
      action: 'update',
      fields: { achievedAt: { before: null } },
    });
    for (const change of preview.changes.filter((candidate) => candidate.entity === 'set')) {
      expect(change).toMatchObject({ action: 'create', values: { sessionId: 'new:session:1' } });
    }
    // Nothing saved, and a dry run leaves no audit row.
    expect(await trainingState(user.id)).toBe(before);
    expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(auditBefore);

    const confirmed = await logSession(client, sheet(), {
      confirmed: true,
      previewToken: preview.previewToken,
    } as { confirmed: true });
    expect(confirmed.isError, textOf(confirmed)).toBeFalsy();
    const saved = confirmed.structuredContent as unknown as LogResult;
    expect(saved.session.setCount).toBe(3);
    const goal = await db.exerciseGoal.findFirstOrThrow({ where: { userId: user.id } });
    expect(goal.achievedAt).not.toBeNull();

    // A dry run of the same import now shows nothing to do.
    const again = (
      await logSession(client, sheet(), { dryRun: true } as unknown as {
        confirmed: true;
      })
    ).structuredContent as unknown as PreviewResult;
    expect(again.changes).toEqual([]);
  });

  it('refuses a confirmation whose preview went stale because the import landed meanwhile', async () => {
    const { user } = await seed('log-stale@test.dev');
    const client = await connect(user.id);
    const preview = (
      await logSession(client, sheet(), { dryRun: true } as unknown as {
        confirmed: true;
      })
    ).structuredContent as unknown as PreviewResult;

    // The same import confirmed by another call first.
    expect((await logSession(client, sheet())).isError).toBeFalsy();
    const after = await trainingState(user.id);

    const stale = await logSession(client, sheet(), {
      confirmed: true,
      previewToken: preview.previewToken,
    } as { confirmed: true });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain('Preview conflict');
    expect(await trainingState(user.id)).toBe(after);
    const rows = await db.mcpWriteAudit.findMany({
      where: { userId: user.id, tool: 'log_session' },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(rows.map((row) => row.outcome)).toEqual(['OK', 'ERROR']);
    expect(rows[1]?.errorCode).toBe('conflict');
  });

  it('audits every call: one OK row per write, ERROR for a refused input, none for a dry run', async () => {
    const { user } = await seed('log-audit@test.dev');
    const client = await connect(user.id, ['sessions:write'], 'token-log-audit');

    await logSession(client, sheet());
    await logSession(client, sheet()); // the duplicate is still an audited call
    await logSession(
      client,
      sheet({
        importKey: 'bad-one',
        exercises: [{ name: 'Nope', sets: [{ weight: 1, reps: 1 }] }],
      }),
    );
    await logSession(client, sheet({ importKey: 'unconfirmed' }), {} as { confirmed: true });
    await logSession(client, sheet({ importKey: 'dry' }), { dryRun: true } as unknown as {
      confirmed: true;
    });

    const rows = await db.mcpWriteAudit.findMany({
      where: { userId: user.id },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    expect(rows.map((row) => [row.tool, row.scope, row.tokenId, row.outcome])).toEqual([
      ['log_session', 'sessions:write', 'token-log-audit', 'OK'],
      ['log_session', 'sessions:write', 'token-log-audit', 'OK'],
      ['log_session', 'sessions:write', 'token-log-audit', 'ERROR'],
      ['log_session', 'sessions:write', 'token-log-audit', 'ERROR'],
    ]);
    expect(rows[0]!.argsHash).toBe(rows[1]!.argsHash);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(2);
  });

  // Issue #632 (regression of #633): catalogNameLookup now matches a
  // near-duplicate spelling for the program paths; log_session keeps its
  // exact-name contract and refuses one.
  it('refuses a near-duplicate of a catalog name instead of guessing it', async () => {
    const { user } = await seed('log-near-duplicate@test.dev');
    const client = await connect(user.id);
    const before = await trainingState(user.id);

    for (const name of ['Back Squats', 'Back-Squat', 'BackSquat']) {
      const response = await logSession(
        client,
        sheet({ exercises: [{ name, sets: [{ weight: 100, reps: 5 }] }] }),
      );
      expect(response.isError, name).toBe(true);
      expect(textOf(response), name).toMatch(
        /Not in the trainee exercise catalog: .*use an exact name or id/,
      );
    }
    expect(await trainingState(user.id)).toBe(before);
  });

  // Issue #632: the unique (userId, importKey) index answers a 409 when
  // another call saved the key between this call's lookup and its insert.
  // Deterministic: the lookup is made to miss the session already saved.
  it('answers 409 and saves nothing when the importKey lands between the lookup and the insert', async () => {
    const { user } = await seed('log-409@test.dev');
    const client = await connect(user.id);
    expect((await logSession(client, sheet())).isError).toBeFalsy();
    const before = await trainingState(user.id);

    const input = sheet() as unknown as LogSessionInput;
    // The transaction client, with a session lookup that sees nothing.
    const missLookup = (tx: Prisma.TransactionClient) =>
      new Proxy(tx, {
        get(target, prop) {
          const value = Reflect.get(target, prop, target) as unknown;
          if (prop !== 'session') {
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return new Proxy(value as object, {
            get(delegate, method) {
              if (method === 'findFirst') return async () => null;
              const fn = Reflect.get(delegate, method, delegate) as unknown;
              return typeof fn === 'function' ? fn.bind(delegate) : fn;
            },
          });
        },
      });

    const failure = await db
      .$transaction((tx) => logOwnedSession(missLookup(tx), user.id, input))
      .then(
        () => null,
        (err: unknown) => err,
      );
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).status).toBe(409);
    expect((failure as ApiError).message).toMatch(/importKey was just saved by another call/);
    expect(await trainingState(user.id)).toBe(before);
  });

  // Issue #632: a start written with a non-UTC offset is the same instant.
  it('reads a start with a non-UTC offset as the instant it names', async () => {
    const { user } = await seed('log-offset@test.dev');
    const client = await connect(user.id);
    const instant = new Date(Math.floor(daysAgo(2).getTime() / 1000) * 1000);
    // The same instant, written as a wall-clock time at +01:00.
    const local = new Date(instant.getTime() + 60 * 60 * 1000).toISOString().slice(0, 19);
    const startedAt = `${local}+01:00`;
    expect(new Date(startedAt).getTime()).toBe(instant.getTime());

    const response = await logSession(client, sheet({ importKey: 'offset-sheet', startedAt }));
    expect(response.isError, textOf(response)).toBeFalsy();
    const saved = response.structuredContent as unknown as LogResult;
    expect(saved.session.startedAt).toBe(instant.toISOString());
    expect(saved.session.finishedAt).toBe(
      new Date(instant.getTime() + 75 * 60 * 1000).toISOString(),
    );
    const sets = await db.set.findMany({ where: { sessionId: saved.session.id } });
    for (const set of sets) {
      expect(set.completedAt.getTime()).toBeGreaterThan(instant.getTime());
      expect(set.completedAt.getTime()).toBeLessThanOrEqual(instant.getTime() + 75 * 60 * 1000);
    }
  });

  // Issue #632: the preview token also covers the rows log_session only reads,
  // so a change to one of them between the preview and the confirmation is a
  // conflict, and nothing is saved.
  it('refuses a confirmation when a row the write reads changed since the preview', async () => {
    type Seeded = Awaited<ReturnType<typeof seed>>;
    const cases: Array<
      [string, (seeded: Seeded) => Record<string, unknown>, (seeded: Seeded) => Promise<unknown>]
    > = [
      [
        'active gym',
        () => sheet(),
        async ({ user }) => {
          const other = await db.gym.create({ data: { userId: user.id, name: 'Other gym' } });
          await db.user.update({ where: { id: user.id }, data: { activeGymId: other.id } });
        },
      ],
      [
        // Read for an exercise that adds the bodyweight (issue #636).
        'bodyweight',
        () => sheet({ exercises: [{ name: 'Pull-up', sets: [{ weight: 0, reps: 8 }] }] }),
        ({ user }) => db.user.update({ where: { id: user.id }, data: { bodyweight: 81 } }),
      ],
      [
        'workout exercise list',
        ({ workout }) => sheet({ workoutId: workout.id }),
        async ({ workout }) => {
          const last = await db.programExercise.findFirstOrThrow({
            where: { workoutId: workout.id },
            orderBy: { order: 'desc' },
          });
          await db.programExercise.delete({ where: { id: last.id } });
        },
      ],
      [
        'equipment',
        ({ rack }) =>
          sheet({
            exercises: [
              { name: 'Back Squat', sets: [{ weight: 100, reps: 5, gymEquipmentId: rack.id }] },
            ],
          }),
        ({ rack }) => db.gymEquipment.update({ where: { id: rack.id }, data: { name: 'Rack 2' } }),
      ],
    ];
    for (const [label, args, change] of cases) {
      const seeded = await seed(`log-reads-${label.replace(/\s+/g, '-')}@test.dev`);
      const client = await connect(seeded.user.id);
      const preview = (
        await logSession(client, args(seeded), { dryRun: true } as unknown as {
          confirmed: true;
        })
      ).structuredContent as unknown as PreviewResult;
      expect(preview.previewToken, label).toMatch(/^[0-9a-f]{64}$/);
      await change(seeded);
      const before = await trainingState(seeded.user.id);

      const stale = await logSession(client, args(seeded), {
        confirmed: true,
        previewToken: preview.previewToken,
      } as { confirmed: true });
      expect(stale.isError, label).toBe(true);
      expect(textOf(stale), label).toContain('Preview conflict');
      expect(await trainingState(seeded.user.id), label).toBe(before);
    }
  });

  // Issue #636: the token covers what the write reads, nothing more. Without
  // an exercise that adds the bodyweight, a weigh-in is not read; a link of
  // the named equipment to an exercise outside the call is not read either.
  it('keeps a preview valid across a weigh-in and a link the write does not read', async () => {
    const seeded = await seed('log-reads-unread@test.dev');
    const client = await connect(seeded.user.id);
    const args = sheet({
      exercises: [
        { name: 'Back Squat', sets: [{ weight: 100, reps: 5, gymEquipmentId: seeded.rack.id }] },
      ],
    });
    const preview = (
      await logSession(client, args, { dryRun: true } as unknown as { confirmed: true })
    ).structuredContent as unknown as PreviewResult;
    await db.user.update({ where: { id: seeded.user.id }, data: { bodyweight: 81 } });
    await db.gymEquipmentExercise.create({
      data: { equipmentId: seeded.rack.id, exerciseId: seeded.pullUp.id },
    });

    const confirmed = await logSession(client, args, {
      confirmed: true,
      previewToken: preview.previewToken,
    } as { confirmed: true });
    expect(confirmed.isError, textOf(confirmed)).toBeFalsy();
    expect((confirmed.structuredContent as unknown as LogResult).session.setCount).toBe(1);
  });

  it('refuses a confirmation when the named equipment lost its link to an exercise of the call', async () => {
    const seeded = await seed('log-reads-link@test.dev');
    const client = await connect(seeded.user.id);
    const args = sheet({
      exercises: [
        { name: 'Back Squat', sets: [{ weight: 100, reps: 5, gymEquipmentId: seeded.rack.id }] },
      ],
    });
    const preview = (
      await logSession(client, args, { dryRun: true } as unknown as { confirmed: true })
    ).structuredContent as unknown as PreviewResult;
    await db.gymEquipmentExercise.deleteMany({
      where: { equipmentId: seeded.rack.id, exerciseId: seeded.squat.id },
    });
    const before = await trainingState(seeded.user.id);

    const stale = await logSession(client, args, {
      confirmed: true,
      previewToken: preview.previewToken,
    } as { confirmed: true });
    expect(stale.isError).toBe(true);
    expect(textOf(stale)).toContain('Preview conflict');
    expect(await trainingState(seeded.user.id)).toBe(before);
  });

  it('keeps a preview valid when only the active gym changed and the call names its gym', async () => {
    const seeded = await seed('log-reads-explicit-gym@test.dev');
    const client = await connect(seeded.user.id);
    const args = sheet({ gymId: seeded.gym.id });
    const preview = (
      await logSession(client, args, { dryRun: true } as unknown as { confirmed: true })
    ).structuredContent as unknown as PreviewResult;
    const other = await db.gym.create({ data: { userId: seeded.user.id, name: 'Other gym' } });
    await db.user.update({ where: { id: seeded.user.id }, data: { activeGymId: other.id } });

    const confirmed = await logSession(client, args, {
      confirmed: true,
      previewToken: preview.previewToken,
    } as { confirmed: true });
    expect(confirmed.isError, textOf(confirmed)).toBeFalsy();
    expect((confirmed.structuredContent as unknown as LogResult).session.gymId).toBe(seeded.gym.id);
  });
});
