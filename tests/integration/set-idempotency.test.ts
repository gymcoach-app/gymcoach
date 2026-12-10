import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

// Idempotent set creation (issue #496): the offline queue sends each queued
// set with its local id as `clientKey`, and a flush that took over a row from
// a tab that died mid-request sends it again. The server answers a replay with
// the set it already recorded, refuses a different set under the same key with
// a 409 naming the stored one, and treats a request without a key as before.

// Auth is read through getCurrentUserId (via requireApiUserId in @/lib/api).
vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

// A seam for the race of two sends of one key (issue #628). The route reads
// the equipment snapshot inside its insert transaction, after the replay
// check and just before the insert. While `insertGate` is set, every request
// that gets there waits until `expected` of them have, so all of them passed
// the replay check before any insert runs: the unique index on
// (sessionId, clientKey), not the check, has to settle the race.
interface InsertGate {
  expected: number;
  arrived: number;
  release: () => void;
  all: Promise<void>;
}
const insertGate = vi.hoisted(() => ({ current: null as InsertGate | null }));

vi.mock('@/lib/set-equipment', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/set-equipment')>();
  type SnapshotArgs = Parameters<typeof actual.resolveSetEquipmentSnapshot>;
  return {
    ...actual,
    resolveSetEquipmentSnapshot: async (...args: SnapshotArgs) => {
      const gate = insertGate.current;
      if (gate) {
        gate.arrived += 1;
        if (gate.arrived >= gate.expected) gate.release();
        await gate.all;
      }
      return actual.resolveSetEquipmentSnapshot(...args);
    },
  };
});

// Holds the next `expected` requests between their replay check and their
// insert until all of them got there. Returns how many arrived. The gate
// opens on its own after GATE_TIMEOUT_MS (well inside the transaction
// timeout), so a request that never gets there fails the test on the
// `arrived` count rather than hanging it.
const GATE_TIMEOUT_MS = 2000;
let gateTimer: ReturnType<typeof setTimeout> | null = null;
function holdInsertsUntil(expected: number): () => number {
  let release = () => {};
  const all = new Promise<void>((resolve) => {
    release = resolve;
  });
  const gate = { expected, arrived: 0, release, all };
  insertGate.current = gate;
  gateTimer = setTimeout(release, GATE_TIMEOUT_MS);
  return () => gate.arrived;
}

function openInsertGate() {
  insertGate.current?.release();
  insertGate.current = null;
  if (gateTimer) clearTimeout(gateTimer);
  gateTimer = null;
}

import { POST as postSet } from '@/app/api/sessions/[id]/sets/route';

function actAs(userId: string) {
  mockUserId.mockResolvedValue(userId);
}

function post(sessionId: string, body: unknown) {
  return postSet(
    new Request('http://test.local/api', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ id: sessionId }) },
  );
}

async function seed(email = 'idem@test.dev') {
  const user = await db.user.create({ data: { email, passwordHash: 'x' } });
  const bench = await db.exercise.create({
    data: { userId: user.id, name: 'Bench', muscleGroup: 'CHEST', category: 'COMPOUND' },
  });
  const running = await db.exercise.create({
    data: { userId: user.id, name: 'Running', muscleGroup: 'OTHER', category: 'CARDIO' },
  });
  const session = await db.session.create({ data: { userId: user.id } });
  return { user, bench, running, session };
}

function benchSet(exerciseId: string, extra: Record<string, unknown> = {}) {
  return {
    exerciseId,
    gymEquipmentId: null,
    setNumber: 1,
    weight: 82.5,
    reps: 7,
    rir: 2,
    notes: 'offline set',
    isWarmup: false,
    isDropSet: false,
    block: null,
    clientKey: 'loc_0123456789abcdef',
    ...extra,
  };
}

beforeEach(() => {
  mockUserId.mockReset();
  insertGate.current = null;
});

afterEach(() => {
  openInsertGate();
});

describe('POST /api/sessions/[id]/sets - idempotency key (#496)', () => {
  it('records the set with its key, and answers a replay with that set without a second row', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const first = await post(session.id, benchSet(bench.id));
    expect(first.status).toBe(201);
    const recorded = await first.json();
    expect(recorded.clientKey).toBe('loc_0123456789abcdef');

    const replay = await post(session.id, benchSet(bench.id));
    expect(replay.status).toBe(200);
    expect((await replay.json()).id).toBe(recorded.id);
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
  });

  it('treats a replay that drops the equipment, as the queue retries, as the same set', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const first = await post(session.id, benchSet(bench.id));
    const recorded = await first.json();
    // Equipment is decoration the server may drop: it is not compared.
    const replay = await post(session.id, benchSet(bench.id, { gymEquipmentId: 'gone' }));

    expect(replay.status).toBe(200);
    expect((await replay.json()).id).toBe(recorded.id);
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
  });

  it('compares a cardio set on its stored values, not on the ignored strength fields', async () => {
    const { user, running, session } = await seed();
    actAs(user.id);
    const cardio = (weight: number, reps: number) => ({
      exerciseId: running.id,
      setNumber: 1,
      weight,
      reps,
      rir: null,
      durationSec: 750,
      distanceM: 2500,
      clientKey: 'loc_cardio',
    });

    const first = await post(session.id, cardio(0, 0));
    expect(first.status).toBe(201);
    const replay = await post(session.id, cardio(40, 8));

    expect(replay.status).toBe(200);
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
  });

  it('refuses a different set under the same key with a 409 naming the stored set', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const recorded = await (await post(session.id, benchSet(bench.id))).json();
    const edited = await post(session.id, benchSet(bench.id, { weight: 85 }));

    expect(edited.status).toBe(409);
    expect(await edited.json()).toMatchObject({ existingId: recorded.id });
    const rows = await db.set.findMany({ where: { sessionId: session.id } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: recorded.id, weight: 82.5 });
  });

  it('answers a replay even after the session was finished', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const recorded = await (await post(session.id, benchSet(bench.id))).json();
    await db.session.update({ where: { id: session.id }, data: { finishedAt: new Date() } });

    const replay = await post(session.id, benchSet(bench.id));
    expect(replay.status).toBe(200);
    expect((await replay.json()).id).toBe(recorded.id);
    // A new key is still refused on a finished session.
    const fresh = await post(session.id, benchSet(bench.id, { clientKey: 'loc_other' }));
    expect(fresh.status).toBe(400);
  });

  describe('a repeated exercise whose workout was edited between the sends', () => {
    // The block a set is stored in depends on how often the session's workout
    // holds the exercise, and the program can be edited between the first
    // send and its replay. The replay is still the same set.
    async function seedWorkout(occurrences: number) {
      const base = await seed();
      const program = await db.program.create({
        data: { userId: base.user.id, name: 'P', phase: 'Base' },
      });
      const workout = await db.workout.create({
        data: { programId: program.id, name: 'Day A', order: 1 },
      });
      const rows = [];
      for (let order = 0; order < occurrences; order += 1) {
        rows.push(
          await db.programExercise.create({
            data: {
              workoutId: workout.id,
              exerciseId: base.bench.id,
              order,
              targetSets: 3,
              targetRepsMin: 6,
              targetRepsMax: 8,
              targetRIR: 2,
              restSec: 120,
            },
          }),
        );
      }
      const session = await db.session.update({
        where: { id: base.session.id },
        data: { workoutId: workout.id },
      });
      return { ...base, session, workout, rows };
    }

    it('answers a replay after an occurrence was removed', async () => {
      const { user, bench, session, rows } = await seedWorkout(2);
      actAs(user.id);

      const first = await post(session.id, benchSet(bench.id, { block: 1 }));
      expect(first.status).toBe(201);
      const recorded = await first.json();
      expect(recorded.block).toBe(1);
      await db.programExercise.delete({ where: { id: rows[1]!.id } });

      const replay = await post(session.id, benchSet(bench.id, { block: 1 }));
      expect(replay.status).toBe(200);
      expect((await replay.json()).id).toBe(recorded.id);
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('answers a replay after an occurrence was added', async () => {
      const { user, bench, session, workout } = await seedWorkout(1);
      actAs(user.id);

      const recorded = await (await post(session.id, benchSet(bench.id))).json();
      expect(recorded.block).toBeNull();
      await db.programExercise.create({
        data: {
          workoutId: workout.id,
          exerciseId: bench.id,
          order: 1,
          targetSets: 3,
          targetRepsMin: 6,
          targetRepsMax: 8,
          targetRIR: 2,
          restSec: 120,
        },
      });

      const replay = await post(session.id, benchSet(bench.id));
      expect(replay.status).toBe(200);
      expect((await replay.json()).id).toBe(recorded.id);
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('still refuses a request for another block under the same key', async () => {
      const { user, bench, session } = await seedWorkout(2);
      actAs(user.id);

      const recorded = await (await post(session.id, benchSet(bench.id, { block: 1 }))).json();
      const other = await post(session.id, benchSet(bench.id, { block: 0 }));

      expect(other.status).toBe(409);
      expect(await other.json()).toMatchObject({ existingId: recorded.id });
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });
  });

  it('records two sets with two keys, and keyless sets as before', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    expect((await post(session.id, benchSet(bench.id))).status).toBe(201);
    expect(
      (await post(session.id, benchSet(bench.id, { clientKey: 'loc_second', setNumber: 2 }))).status,
    ).toBe(201);
    const legacy = benchSet(bench.id, { setNumber: 3 }) as Record<string, unknown>;
    delete legacy.clientKey;
    expect((await post(session.id, legacy)).status).toBe(201);
    expect((await post(session.id, legacy)).status).toBe(201);

    const rows = await db.set.findMany({ where: { sessionId: session.id } });
    expect(rows).toHaveLength(4);
    expect(rows.filter((row) => row.clientKey === null)).toHaveLength(2);
  });

  it('scopes the key to the session: another session or user may reuse it', async () => {
    const a = await seed('a@test.dev');
    const b = await seed('b@test.dev');
    const otherSession = await db.session.create({ data: { userId: a.user.id } });

    actAs(a.user.id);
    expect((await post(a.session.id, benchSet(a.bench.id))).status).toBe(201);
    expect((await post(otherSession.id, benchSet(a.bench.id))).status).toBe(201);
    actAs(b.user.id);
    expect((await post(b.session.id, benchSet(b.bench.id))).status).toBe(201);
    // And user b never sees user a's set through the key.
    const crossUser = await post(a.session.id, benchSet(b.bench.id));
    expect(crossUser.status).toBe(404);

    expect(await db.set.count()).toBe(3);
  });

  it('rejects a malformed key', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    for (const clientKey of ['', 'has space', 'x'.repeat(65), 42]) {
      const res = await post(session.id, benchSet(bench.id, { clientKey }));
      expect(res.status).toBe(400);
    }
    expect(await db.set.count()).toBe(0);
  });

  it('records one set for concurrent duplicate POSTs, and answers every one with it', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const responses = await Promise.all(
      Array.from({ length: 6 }, () => post(session.id, benchSet(bench.id))),
    );

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses.filter((status) => status === 201)).toHaveLength(1);
    expect(statuses.filter((status) => status === 200)).toHaveLength(5);
    const ids = new Set(await Promise.all(responses.map(async (res) => (await res.json()).id)));
    expect(ids.size).toBe(1);
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
  });

  it('answers concurrent POSTs with different payloads under one key with one set and 409s', async () => {
    const { user, bench, session } = await seed();
    actAs(user.id);

    const responses = await Promise.all([
      post(session.id, benchSet(bench.id, { weight: 80 })),
      post(session.id, benchSet(bench.id, { weight: 90 })),
    ]);

    const statuses = responses.map((res) => res.status).sort();
    expect(statuses).toEqual([201, 409]);
    const rows = await db.set.findMany({ where: { sessionId: session.id } });
    expect(rows).toHaveLength(1);
    const conflict = responses.find((res) => res.status === 409)!;
    expect((await conflict.json()).existingId).toBe(rows[0]!.id);
  });

  it('refuses another weight under the key of a stored 0 kg x 1 set (#628)', async () => {
    // The cardio normalization blanks weight, reps and RIR to 0 / 1 / null:
    // it must not be tried on a strength request, or this edit would be
    // answered as a replay and lost.
    const { user, bench, session } = await seed();
    actAs(user.id);
    const zero = { weight: 0, reps: 1, rir: null };

    const recorded = await (await post(session.id, benchSet(bench.id, zero))).json();
    expect(recorded).toMatchObject(zero);
    expect((await post(session.id, benchSet(bench.id, zero))).status).toBe(200);

    const edited = await post(session.id, benchSet(bench.id, { weight: 20, reps: 8, rir: 2 }));
    expect(edited.status).toBe(409);
    expect(await edited.json()).toMatchObject({ existingId: recorded.id });
    expect(await db.set.findUnique({ where: { id: recorded.id } })).toMatchObject(zero);
  });

  describe('two sends that both passed the replay check (#628)', () => {
    // Forced race: both requests are held between the replay check and the
    // insert until both got there, so the second insert is refused by the
    // unique index and answered from the unique-violation path.
    it('answers the losing insert as a replay of the winning one', async () => {
      const { user, bench, session } = await seed();
      actAs(user.id);
      const arrived = holdInsertsUntil(2);

      const responses = await Promise.all([
        post(session.id, benchSet(bench.id)),
        post(session.id, benchSet(bench.id)),
      ]);

      // Both reached the insert, so neither was answered by the replay check.
      expect(arrived()).toBe(2);
      const statuses = responses.map((res) => res.status).sort();
      expect(statuses).toEqual([200, 201]);
      const ids = new Set(await Promise.all(responses.map(async (res) => (await res.json()).id)));
      expect(ids.size).toBe(1);
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('answers a losing insert with another payload as a 409 naming the stored set', async () => {
      const { user, bench, session } = await seed();
      actAs(user.id);
      const arrived = holdInsertsUntil(2);

      const responses = await Promise.all([
        post(session.id, benchSet(bench.id, { weight: 80 })),
        post(session.id, benchSet(bench.id, { weight: 90 })),
      ]);

      expect(arrived()).toBe(2);
      const statuses = responses.map((res) => res.status).sort();
      expect(statuses).toEqual([201, 409]);
      const rows = await db.set.findMany({ where: { sessionId: session.id } });
      expect(rows).toHaveLength(1);
      const conflict = await responses.find((res) => res.status === 409)!.json();
      expect(conflict).toMatchObject({
        existingId: rows[0]!.id,
        existing: { id: rows[0]!.id, weight: rows[0]!.weight },
      });
    });
  });

  describe('an exercise whose category changed between the sends (#628)', () => {
    it('answers a strength set replayed after its exercise became cardio', async () => {
      const { user, bench, session } = await seed();
      actAs(user.id);

      const recorded = await (await post(session.id, benchSet(bench.id))).json();
      await db.exercise.update({ where: { id: bench.id }, data: { category: 'CARDIO' } });

      const replay = await post(session.id, benchSet(bench.id));
      expect(replay.status).toBe(200);
      expect((await replay.json()).id).toBe(recorded.id);
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('answers a cardio set replayed after its exercise became a strength one', async () => {
      const { user, running, session } = await seed();
      actAs(user.id);
      const cardio = {
        exerciseId: running.id,
        setNumber: 1,
        weight: 0,
        reps: 0,
        rir: null,
        durationSec: 750,
        distanceM: 2500,
        clientKey: 'loc_cardio',
      };

      const first = await post(session.id, cardio);
      expect(first.status).toBe(201);
      const recorded = await first.json();
      await db.exercise.update({ where: { id: running.id }, data: { category: 'ISOLATION' } });

      const replay = await post(session.id, cardio);
      expect(replay.status).toBe(200);
      expect((await replay.json()).id).toBe(recorded.id);
      expect(await db.set.count({ where: { sessionId: session.id } })).toBe(1);
    });

    it('still refuses a different set under the same key', async () => {
      const { user, bench, session } = await seed();
      actAs(user.id);

      const recorded = await (await post(session.id, benchSet(bench.id))).json();
      await db.exercise.update({ where: { id: bench.id }, data: { category: 'CARDIO' } });

      const other = await post(session.id, benchSet(bench.id, { weight: 85 }));
      expect(other.status).toBe(409);
      expect(await other.json()).toMatchObject({ existingId: recorded.id });
    });
  });
});
