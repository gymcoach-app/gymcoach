import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, describe, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer } from '@/lib/mcp/server';
import {
  MCP_NAME_MAX_CHARS,
  MCP_SESSION_LIST_MAX_LIMIT,
  MCP_SESSION_MAX_SETS,
  MCP_SESSION_NOTES_MAX_CHARS,
  MCP_SET_NOTES_MAX_CHARS,
} from '@/lib/mcp/limits';
import { MCP_SCOPES, type McpScope } from '@/lib/mcp/scopes';

// Issue #331, step "session reads": list_sessions and get_session give an
// external agent the workout history. Both are read-only, work on a read-only
// token, and never return a session of another user.

const openServers: Array<ReturnType<typeof createGymCoachMcpServer>> = [];
const openClients: Client[] = [];

afterEach(async () => {
  await Promise.allSettled(openClients.splice(0).map((client) => client.close()));
  await Promise.allSettled(openServers.splice(0).map((server) => server.close()));
});

// Read-only by default: the session tools must not need write access.
async function connect(userId: string, scopes: readonly McpScope[] = []) {
  const server = createGymCoachMcpServer({
    principal: { tokenId: `token-${userId}`, userId, scopes },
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

interface SessionSummary {
  id: string;
  startedAt: string;
  finishedAt: string | null;
  finished: boolean;
  durationSec: number | null;
  workout: { id: string; name: string } | null;
  program: { id: string; name: string } | null;
  freestyle: boolean;
  exerciseCount: number;
  setCount: number;
}

interface SessionList {
  sessions: SessionSummary[];
  nextCursor: string | null;
}

interface SessionDetail {
  session: SessionSummary & {
    notes: string | null;
    returnedSetCount: number;
    truncated: boolean;
    exercises: Array<{
      exerciseId: string;
      name: string;
      category: string;
      sets: Array<Record<string, unknown>>;
    }>;
  };
}

async function seedUser(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x' } });
  const bench = await db.exercise.create({
    data: { userId: user.id, name: 'Bench', muscleGroup: 'CHEST', category: 'COMPOUND' },
  });
  const treadmill = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Treadmill',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
    },
  });
  const program = await db.program.create({
    data: { userId: user.id, name: 'Upper / Lower', phase: 'Base' },
  });
  const workout = await db.workout.create({
    data: { programId: program.id, name: 'Upper', order: 1 },
  });
  return { user, bench, treadmill, program, workout };
}

type Seeded = Awaited<ReturnType<typeof seedUser>>;

// A finished one-hour session on the seeded workout: two bench sets (one
// warm-up) and one cardio set with machine settings.
async function seedSession(seeded: Seeded, startedAt: string, notes: string | null = null) {
  const start = new Date(startedAt);
  const session = await db.session.create({
    data: {
      userId: seeded.user.id,
      programId: seeded.program.id,
      workoutId: seeded.workout.id,
      startedAt: start,
      finishedAt: new Date(start.getTime() + 60 * 60 * 1000),
      notes,
    },
  });
  const at = (minutes: number) => new Date(start.getTime() + minutes * 60 * 1000);
  await db.set.create({
    data: {
      sessionId: session.id,
      exerciseId: seeded.bench.id,
      setNumber: 1,
      weight: 40,
      reps: 10,
      isWarmup: true,
      completedAt: at(5),
    },
  });
  await db.set.create({
    data: {
      sessionId: session.id,
      exerciseId: seeded.bench.id,
      setNumber: 2,
      weight: 82.5,
      reps: 8,
      rir: 2,
      notes: 'paused',
      completedAt: at(10),
    },
  });
  await db.set.create({
    data: {
      sessionId: session.id,
      exerciseId: seeded.treadmill.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      durationSec: 1200,
      distanceM: 3200,
      speedKmh: 9.6,
      inclinePct: 1.5,
      resistanceLevel: 4,
      avgHr: 148,
      maxHr: 171,
      completedAt: at(40),
    },
  });
  return session;
}

async function listSessions(client: Client, args: Record<string, unknown> = {}) {
  const response = await client.callTool({ name: 'list_sessions', arguments: args });
  expect(response.isError).toBeFalsy();
  return response.structuredContent as unknown as SessionList;
}

describe('MCP list_sessions', () => {
  it('lists the sessions newest first with a compact summary, on a read-only token', async () => {
    const seeded = await seedUser('list@test.dev');
    const older = await seedSession(seeded, '2026-11-02T18:00:00Z');
    const newer = await seedSession(seeded, '2026-11-04T18:00:00Z');
    const inProgress = await db.session.create({
      data: {
        userId: seeded.user.id,
        freestyle: true,
        startedAt: new Date('2026-11-05T07:00:00Z'),
      },
    });
    const client = await connect(seeded.user.id);

    const { sessions, nextCursor } = await listSessions(client);

    expect(sessions.map((s) => s.id)).toEqual([inProgress.id, newer.id, older.id]);
    expect(nextCursor).toBeNull();
    expect(sessions[1]).toEqual({
      id: newer.id,
      startedAt: '2026-11-04T18:00:00.000Z',
      finishedAt: '2026-11-04T19:00:00.000Z',
      finished: true,
      durationSec: 3600,
      workout: { id: seeded.workout.id, name: 'Upper' },
      program: { id: seeded.program.id, name: 'Upper / Lower' },
      freestyle: false,
      gym: null,
      exerciseCount: 2,
      setCount: 3,
    });
    expect(sessions[0]).toMatchObject({
      finished: false,
      finishedAt: null,
      durationSec: null,
      workout: null,
      freestyle: true,
      exerciseCount: 0,
      setCount: 0,
    });

    const finished = await listSessions(client, { finishedOnly: true });
    expect(finished.sessions.map((s) => s.id)).toEqual([newer.id, older.id]);
  });

  it('pages through the history with the cursor, without a repeat or a gap', async () => {
    const seeded = await seedUser('page@test.dev');
    const ids: string[] = [];
    for (let day = 1; day <= 5; day++) {
      const session = await db.session.create({
        data: { userId: seeded.user.id, startedAt: new Date(`2026-10-0${day}T10:00:00Z`) },
      });
      ids.unshift(session.id);
    }
    const client = await connect(seeded.user.id);

    const first = await listSessions(client, { limit: 2 });
    expect(first.sessions.map((s) => s.id)).toEqual(ids.slice(0, 2));
    expect(first.nextCursor).toBe(ids[1]);

    const second = await listSessions(client, { limit: 2, cursor: first.nextCursor });
    expect(second.sessions.map((s) => s.id)).toEqual(ids.slice(2, 4));

    const third = await listSessions(client, { limit: 2, cursor: second.nextCursor });
    expect(third.sessions.map((s) => s.id)).toEqual(ids.slice(4));
    expect(third.nextCursor).toBeNull();
  });

  it('pages sessions that share one start time without a repeat or a skip', async () => {
    // An import can write several sessions with the same startedAt: the id is
    // the tie-break, and a page boundary falls inside the tie.
    const seeded = await seedUser('ties@test.dev');
    const sameInstant = new Date('2026-10-10T10:00:00Z');
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      const session = await db.session.create({
        data: { userId: seeded.user.id, startedAt: sameInstant, finishedAt: sameInstant },
      });
      created.push(session.id);
    }
    const older = await db.session.create({
      data: { userId: seeded.user.id, startedAt: new Date('2026-10-09T10:00:00Z') },
    });
    const client = await connect(seeded.user.id);

    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: SessionList = await listSessions(client, {
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      expect(page.sessions.length).toBeLessThanOrEqual(2);
      seen.push(...page.sessions.map((s) => s.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);

    expect(pages).toBe(3);
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    // Every tied session exactly once, before the older one.
    expect([...seen.slice(0, 5)].sort()).toEqual([...created].sort());
    expect(seen[5]).toBe(older.id);
  });

  it('refuses a cursor that is not a row of the filtered list', async () => {
    const seeded = await seedUser('cursor-filters@test.dev');
    const oldest = await seedSession(seeded, '2026-11-01T08:00:00Z');
    const middle = await seedSession(seeded, '2026-11-02T08:00:00Z');
    const inProgress = await db.session.create({
      data: { userId: seeded.user.id, startedAt: new Date('2026-11-03T08:00:00Z') },
    });
    const client = await connect(seeded.user.id);

    // The first page of the unfiltered list ends on the in-progress session.
    const first = await listSessions(client, { limit: 1 });
    expect(first.nextCursor).toBe(inProgress.id);

    // Reused with finishedOnly, that cursor is outside the list: skip: 1 would
    // silently drop `middle`, which no page has returned yet.
    const withOtherFlag = await client.callTool({
      name: 'list_sessions',
      arguments: { limit: 1, finishedOnly: true, cursor: inProgress.id },
    });
    expect(withOtherFlag.isError).toBe(true);
    expect(JSON.stringify(withOtherFlag.content)).toContain('Unknown cursor for these filters');

    // Same for a date range the cursor's session is not in.
    const withOtherRange = await client.callTool({
      name: 'list_sessions',
      arguments: { limit: 1, to: '2026-11-01', cursor: middle.id },
    });
    expect(withOtherRange.isError).toBe(true);
    expect(JSON.stringify(withOtherRange.content)).toContain('Unknown cursor for these filters');

    // A cursor inside the same filters still pages on.
    const page = await listSessions(client, { limit: 1, finishedOnly: true });
    expect(page.sessions.map((s) => s.id)).toEqual([middle.id]);
    const next = await listSessions(client, {
      limit: 1,
      finishedOnly: true,
      cursor: page.nextCursor,
    });
    expect(next.sessions.map((s) => s.id)).toEqual([oldest.id]);
    expect(next.nextCursor).toBeNull();
  });

  it('filters on a date range; a date-only upper bound includes that whole day', async () => {
    const seeded = await seedUser('range@test.dev');
    await seedSession(seeded, '2026-11-01T08:00:00Z');
    const second = await seedSession(seeded, '2026-11-02T08:00:00Z');
    const third = await seedSession(seeded, '2026-11-03T21:30:00Z');
    await seedSession(seeded, '2026-11-04T08:00:00Z');
    const client = await connect(seeded.user.id);

    const { sessions } = await listSessions(client, { from: '2026-11-02', to: '2026-11-03' });
    expect(sessions.map((s) => s.id)).toEqual([third.id, second.id]);

    const reversed = await client.callTool({
      name: 'list_sessions',
      arguments: { from: '2026-11-03', to: '2026-11-02' },
    });
    expect(reversed.isError).toBe(true);
    expect(JSON.stringify(reversed.content)).toContain('from to be before to');
  });

  it('refuses a page size over the cap and a date that is not ISO', async () => {
    const seeded = await seedUser('caps@test.dev');
    const client = await connect(seeded.user.id);

    const tooMany = await client.callTool({
      name: 'list_sessions',
      arguments: { limit: MCP_SESSION_LIST_MAX_LIMIT + 1 },
    });
    expect(tooMany.isError).toBe(true);

    const badDate = await client.callTool({
      name: 'list_sessions',
      arguments: { from: 'last week' },
    });
    expect(badDate.isError).toBe(true);
  });

  it("never lists another user's sessions, and refuses their session id as a cursor", async () => {
    const victim = await seedUser('victim-list@test.dev');
    const victimSession = await seedSession(victim, '2026-11-04T18:00:00Z', 'private note');
    const attacker = await seedUser('attacker-list@test.dev');
    const own = await seedSession(attacker, '2026-11-01T18:00:00Z');
    const client = await connect(attacker.user.id);

    const { sessions } = await listSessions(client);
    expect(sessions.map((s) => s.id)).toEqual([own.id]);

    // The victim's session is newer than the attacker's: used as a cursor it
    // would page the attacker's own sessions from the victim's start time.
    const response = await client.callTool({
      name: 'list_sessions',
      arguments: { cursor: victimSession.id },
    });
    expect(response.isError).toBe(true);
    expect(JSON.stringify(response.content)).toContain('Unknown cursor');
    expect(JSON.stringify(response)).not.toContain('private note');
  });
});

describe('MCP get_session', () => {
  it('returns the session with its exercises and sets, cardio fields included', async () => {
    const seeded = await seedUser('detail@test.dev');
    const session = await seedSession(seeded, '2026-11-04T18:00:00Z', 'Felt strong');
    const client = await connect(seeded.user.id);

    const response = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: session.id },
    });
    expect(response.isError).toBeFalsy();
    const detail = (response.structuredContent as unknown as SessionDetail).session;

    expect(detail).toMatchObject({
      id: session.id,
      finished: true,
      durationSec: 3600,
      workout: { id: seeded.workout.id, name: 'Upper' },
      notes: 'Felt strong',
      setCount: 3,
      returnedSetCount: 3,
      truncated: false,
      units: { weight: 'kg', duration: 's', distance: 'm', speed: 'km/h' },
    });
    expect(detail.exercises.map((e) => [e.name, e.category])).toEqual([
      ['Bench', 'COMPOUND'],
      ['Treadmill', 'CARDIO'],
    ]);

    const [warmup, working] = detail.exercises[0]!.sets;
    expect(warmup).toMatchObject({ setNumber: 1, weight: 40, reps: 10, rir: null, isWarmup: true });
    expect(working).toMatchObject({
      setNumber: 2,
      weight: 82.5,
      reps: 8,
      rir: 2,
      isWarmup: false,
      isDropSet: false,
      notes: 'paused',
      completedAt: '2026-11-04T18:10:00.000Z',
    });
    // A strength set carries no empty cardio field.
    expect(working).not.toHaveProperty('durationSec');
    expect(working).not.toHaveProperty('speedKmh');
    expect(warmup).not.toHaveProperty('notes');

    expect(detail.exercises[1]!.sets).toHaveLength(1);
    expect(detail.exercises[1]!.sets[0]).toMatchObject({
      durationSec: 1200,
      distanceM: 3200,
      speedKmh: 9.6,
      inclinePct: 1.5,
      resistanceLevel: 4,
      avgHr: 148,
      maxHr: 171,
    });
  });

  it('cuts imported notes and names to the caps of the app and flags the cut', async () => {
    // The forms cap what a user types; an import does not. One call must not
    // return megabytes of text.
    const seeded = await seedUser('long-text@test.dev');
    const longName = await db.exercise.create({
      data: {
        userId: seeded.user.id,
        name: 'N'.repeat(5000),
        muscleGroup: 'OTHER',
        category: 'COMPOUND',
      },
    });
    const start = new Date('2026-11-04T18:00:00Z');
    const session = await db.session.create({
      data: {
        userId: seeded.user.id,
        startedAt: start,
        finishedAt: start,
        notes: 'S'.repeat(200_000),
      },
    });
    await db.set.create({
      data: {
        sessionId: session.id,
        exerciseId: longName.id,
        setNumber: 1,
        weight: 50,
        reps: 5,
        notes: 'T'.repeat(200_000),
        equipmentNameSnapshot: 'E'.repeat(5000),
        completedAt: start,
      },
    });
    await db.set.create({
      data: {
        sessionId: session.id,
        exerciseId: longName.id,
        setNumber: 2,
        weight: 50,
        reps: 5,
        // Exactly at the cap: returned whole, with no flag.
        notes: 'U'.repeat(MCP_SET_NOTES_MAX_CHARS),
        completedAt: new Date(start.getTime() + 1000),
      },
    });
    const client = await connect(seeded.user.id);

    const response = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: session.id },
    });
    expect(response.isError).toBeFalsy();
    const detail = (response.structuredContent as unknown as SessionDetail).session;

    expect(detail.notes).toBe(`${'S'.repeat(MCP_SESSION_NOTES_MAX_CHARS)}...`);
    expect(detail).toMatchObject({ notesTruncated: true });
    const exercise = detail.exercises[0]!;
    expect(exercise.name).toBe(`${'N'.repeat(MCP_NAME_MAX_CHARS)}...`);
    const [cut, whole] = exercise.sets;
    expect(cut!.notes).toBe(`${'T'.repeat(MCP_SET_NOTES_MAX_CHARS)}...`);
    expect(cut!.notesTruncated).toBe(true);
    expect(cut!.equipmentName).toBe(`${'E'.repeat(MCP_NAME_MAX_CHARS)}...`);
    expect(whole!.notes).toBe('U'.repeat(MCP_SET_NOTES_MAX_CHARS));
    expect(whole).not.toHaveProperty('notesTruncated');
    // The whole response stays small.
    expect(JSON.stringify(response).length).toBeLessThan(20_000);
  });

  it('caps the sets of one session and says it was cut', async () => {
    const seeded = await seedUser('big@test.dev');
    const start = new Date('2026-11-04T18:00:00Z');
    const session = await db.session.create({
      data: { userId: seeded.user.id, startedAt: start, finishedAt: start },
    });
    const total = MCP_SESSION_MAX_SETS + 5;
    await db.set.createMany({
      data: Array.from({ length: total }, (_, i) => ({
        sessionId: session.id,
        exerciseId: seeded.bench.id,
        setNumber: i + 1,
        weight: 50,
        reps: 5,
        completedAt: new Date(start.getTime() + i * 1000),
      })),
    });
    const client = await connect(seeded.user.id);

    const response = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: session.id },
    });
    expect(response.isError).toBeFalsy();
    const detail = (response.structuredContent as unknown as SessionDetail).session;
    expect(detail.truncated).toBe(true);
    expect(detail.setCount).toBe(total);
    expect(detail.returnedSetCount).toBe(MCP_SESSION_MAX_SETS);
    expect(detail.exercises[0]!.sets).toHaveLength(MCP_SESSION_MAX_SETS);
    // The first sets logged are the ones returned.
    expect(detail.exercises[0]!.sets[0]).toMatchObject({ setNumber: 1 });
  });

  it("never returns another user's session: it reads as a session that does not exist", async () => {
    const victim = await seedUser('victim-get@test.dev');
    const victimSession = await seedSession(victim, '2026-11-04T18:00:00Z', 'private note');
    const attacker = await seedUser('attacker-get@test.dev');
    // A token holding every scope gets no further than a read-only one.
    const client = await connect(attacker.user.id, MCP_SCOPES);

    const foreign = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: victimSession.id },
    });
    const missing = await client.callTool({
      name: 'get_session',
      arguments: { sessionId: 'clxxxxxxxxxxxxxxxxxxxxxxxx' },
    });

    expect(foreign.isError).toBe(true);
    expect(JSON.stringify(foreign.content)).toContain('Session not found.');
    expect(foreign.content).toEqual(missing.content);
    expect(JSON.stringify(foreign)).not.toContain('private note');
    expect(JSON.stringify(foreign)).not.toContain('Bench');

    // The owner still reads it.
    const ownerClient = await connect(victim.user.id);
    const owned = await ownerClient.callTool({
      name: 'get_session',
      arguments: { sessionId: victimSession.id },
    });
    expect(owned.isError).toBeFalsy();
  });
});
