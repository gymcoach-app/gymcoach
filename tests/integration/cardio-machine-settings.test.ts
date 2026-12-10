import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { buildCoachPayload } from '@/lib/coach';
import { duplicateWorkout } from '@/lib/programs/duplicate';

// Machine settings of a cardio exercise (issue #558, slice 3): an optional
// speed (km/h), incline (percent) and resistance level, prescribed on a
// programmed exercise and logged on a cardio set. Pinned here against a real
// database: the program routes and the set routes store and return them,
// refuse them on a strength exercise, bound them and stay owner-scoped; the
// backup carries them both ways and still imports older files; the coach
// payload names the targets; a copied workout keeps them.

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

import { POST as postProgramExercise } from '@/app/api/workouts/[id]/program-exercises/route';
import { PUT as putProgramExercise } from '@/app/api/program-exercises/[id]/route';
import { POST as postSet } from '@/app/api/sessions/[id]/sets/route';
import { PATCH as patchSet } from '@/app/api/sets/[id]/route';
import { GET as getBackup, POST as postBackup } from '@/app/api/backup/route';

function actAs(userId: string) {
  mockUserId.mockResolvedValue(userId);
}

function jsonReq(method: string, body: unknown): Request {
  return new Request('http://test.local/api', {
    method,
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

// The strength columns stay required: a cardio row keeps sending them.
const placeholders = {
  targetSets: 1,
  targetRepsMin: 1,
  targetRepsMax: 1,
  targetRIR: 0,
  restSec: 120,
};

// The treadmill of the request: 5 km/h at 2% for 20 minutes.
const treadmill = { targetSpeedKmh: 5, targetInclinePct: 2, targetResistanceLevel: null };
const noMachine = { targetSpeedKmh: null, targetInclinePct: null, targetResistanceLevel: null };
const noSettings = { speedKmh: null, inclinePct: null, resistanceLevel: null };

const MINUTE = 60_000;

async function seed(email: string) {
  const user = await db.user.create({ data: { email, passwordHash: 'x' } });
  const running = await db.exercise.create({
    data: { userId: user.id, name: 'Treadmill', muscleGroup: 'OTHER', category: 'CARDIO' },
  });
  const bike = await db.exercise.create({
    data: { userId: user.id, name: 'Stationary Bike', muscleGroup: 'OTHER', category: 'CARDIO' },
  });
  const bench = await db.exercise.create({
    data: { userId: user.id, name: 'Bench', muscleGroup: 'CHEST', category: 'COMPOUND' },
  });
  const program = await db.program.create({
    data: { userId: user.id, name: 'Hybrid', phase: 'Base', isActive: true },
  });
  const workout = await db.workout.create({
    data: { programId: program.id, name: 'Day A', order: 1 },
  });
  return { user, running, bike, bench, program, workout };
}

function post(workoutId: string, body: unknown) {
  return postProgramExercise(jsonReq('POST', body), idParams(workoutId));
}

function put(id: string, body: unknown) {
  return putProgramExercise(jsonReq('PUT', body), idParams(id));
}

async function stored(id: string) {
  return db.programExercise.findUniqueOrThrow({
    where: { id },
    select: {
      targetDurationSec: true,
      targetSpeedKmh: true,
      targetInclinePct: true,
      targetResistanceLevel: true,
      exerciseId: true,
    },
  });
}

async function storedSet(id: string) {
  return db.set.findUniqueOrThrow({
    where: { id },
    select: { durationSec: true, speedKmh: true, inclinePct: true, resistanceLevel: true },
  });
}

beforeEach(() => {
  mockUserId.mockReset();
});

describe('POST /api/workouts/[id]/program-exercises - machine settings (issue #558)', () => {
  it('stores and returns the speed and the incline of a cardio exercise', async () => {
    const { user, running, workout } = await seed('machine-create@test.dev');
    actAs(user.id);

    const res = await post(workout.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetRpe: 5,
    });
    expect(res.status).toBe(201);
    const body = await res.json();
    expect(body).toMatchObject({ targetDurationSec: 1200, targetRpe: 5, ...treadmill });
    expect(await stored(body.id)).toMatchObject({ targetDurationSec: 1200, ...treadmill });
  });

  it('stores each setting alone, a flat belt included, and none when none is sent', async () => {
    const { user, running, bike, workout } = await seed('machine-create-partial@test.dev');
    actAs(user.id);

    const levelOnly = await post(workout.id, {
      exerciseId: bike.id,
      ...placeholders,
      targetDurationSec: 900,
      targetResistanceLevel: 6,
    });
    expect(levelOnly.status).toBe(201);
    expect(await levelOnly.json()).toMatchObject({
      targetSpeedKmh: null,
      targetInclinePct: null,
      targetResistanceLevel: 6,
    });

    // A slice 2 writer, which does not know the settings.
    const none = await post(workout.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      targetRpe: 6,
    });
    expect(none.status).toBe(201);
    const noneBody = await none.json();
    expect(noneBody).toMatchObject({ targetDurationSec: 1200, targetRpe: 6, ...noMachine });

    // Incline 0 is a setting, not "nothing": it is stored as 0.
    const flat = await put(noneBody.id, {
      exerciseId: running.id,
      ...placeholders,
      targetInclinePct: 0,
    });
    expect(flat.status).toBe(200);
    expect((await stored(noneBody.id)).targetInclinePct).toBe(0);
  });

  it('refuses a setting on a strength exercise, and writes nothing', async () => {
    const { user, bench, workout } = await seed('machine-create-strength@test.dev');
    actAs(user.id);

    for (const setting of [
      { targetSpeedKmh: 5 },
      { targetInclinePct: 0 },
      { targetResistanceLevel: 6 },
    ]) {
      const res = await post(workout.id, {
        exerciseId: bench.id,
        targetSets: 3,
        targetRepsMin: 8,
        targetRepsMax: 12,
        targetRIR: 2,
        restSec: 90,
        ...setting,
      });
      expect(res.status, JSON.stringify(setting)).toBe(400);
    }
    expect(await db.programExercise.count({ where: { workoutId: workout.id } })).toBe(0);
  });

  it('refuses a setting without a duration', async () => {
    const { user, running, workout } = await seed('machine-create-no-duration@test.dev');
    actAs(user.id);

    const res = await post(workout.id, {
      exerciseId: running.id,
      ...placeholders,
      targetSpeedKmh: 5,
    });
    expect(res.status).toBe(400);
    expect(await db.programExercise.count({ where: { workoutId: workout.id } })).toBe(0);
  });

  it('bounds the speed, the incline and the resistance level', async () => {
    const { user, running, workout } = await seed('machine-create-bounds@test.dev');
    actAs(user.id);

    for (const bad of [
      { targetSpeedKmh: 0 },
      { targetSpeedKmh: -5 },
      { targetSpeedKmh: 100.5 },
      { targetSpeedKmh: '5' },
      { targetInclinePct: -15.5 },
      { targetInclinePct: 41 },
      { targetInclinePct: '2' },
      { targetResistanceLevel: 0 },
      { targetResistanceLevel: 101 },
      { targetResistanceLevel: 6.5 },
    ]) {
      const res = await post(workout.id, {
        exerciseId: running.id,
        ...placeholders,
        targetDurationSec: 1200,
        ...bad,
      });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await db.programExercise.count({ where: { workoutId: workout.id } })).toBe(0);

    // The edges themselves are accepted.
    const edges = await post(workout.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      targetSpeedKmh: 100,
      targetInclinePct: -15,
      targetResistanceLevel: 100,
    });
    expect(edges.status).toBe(201);
  });

  it("is a 404 on a stranger's workout, even with valid settings", async () => {
    const owner = await seed('machine-create-owner@test.dev');
    const stranger = await seed('machine-create-stranger@test.dev');
    actAs(stranger.user.id);

    const res = await post(owner.workout.id, {
      exerciseId: stranger.running.id,
      ...placeholders,
      targetDurationSec: 1200,
      ...treadmill,
    });
    expect(res.status).toBe(404);
    expect(await db.programExercise.count({ where: { workoutId: owner.workout.id } })).toBe(0);
  });
});

describe('PUT /api/program-exercises/[id] - machine settings (issue #558)', () => {
  async function seedRow(email: string, data: Record<string, unknown> = {}) {
    const ctx = await seed(email);
    const row = await db.programExercise.create({
      data: {
        workoutId: ctx.workout.id,
        exerciseId: ctx.running.id,
        order: 1,
        ...placeholders,
        ...data,
      },
    });
    return { ...ctx, row };
  }

  it('sets, changes and returns the settings of a cardio row', async () => {
    const { user, running, row } = await seedRow('machine-update@test.dev', {
      targetDurationSec: 1200,
    });
    actAs(user.id);

    const set = await put(row.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      ...treadmill,
    });
    expect(set.status).toBe(200);
    expect(await set.json()).toMatchObject({ targetDurationSec: 1200, ...treadmill });

    const changed = await put(row.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      targetSpeedKmh: 6.5,
      targetInclinePct: -1.5,
      targetResistanceLevel: 3,
    });
    expect(changed.status).toBe(200);
    expect(await stored(row.id)).toMatchObject({
      targetSpeedKmh: 6.5,
      targetInclinePct: -1.5,
      targetResistanceLevel: 3,
    });
  });

  it('leaves the settings unchanged when the body does not name them, and clears on null', async () => {
    const { user, running, row } = await seedRow('machine-update-absent@test.dev', {
      targetDurationSec: 1200,
      ...treadmill,
    });
    actAs(user.id);

    // A writer that only knows the earlier fields (the superset pairing, an
    // older client): the settings stay.
    const untouched = await put(row.id, {
      exerciseId: running.id,
      ...placeholders,
      notes: 'easy pace',
    });
    expect(untouched.status).toBe(200);
    expect(await stored(row.id)).toMatchObject({ targetDurationSec: 1200, ...treadmill });

    const cleared = await put(row.id, {
      exerciseId: running.id,
      ...placeholders,
      targetInclinePct: null,
    });
    expect(cleared.status).toBe(200);
    expect(await stored(row.id)).toMatchObject({
      targetDurationSec: 1200,
      targetSpeedKmh: 5,
      targetInclinePct: null,
    });
  });

  it('clears the settings with the duration', async () => {
    const { user, running, row } = await seedRow('machine-update-clear@test.dev', {
      targetDurationSec: 1200,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetResistanceLevel: 4,
    });
    actAs(user.id);

    const res = await put(row.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: null,
    });
    expect(res.status).toBe(200);
    expect(await stored(row.id)).toMatchObject({ targetDurationSec: null, ...noMachine });
  });

  it('accepts a setting alone only when the row already has a duration', async () => {
    const without = await seedRow('machine-update-alone-a@test.dev');
    actAs(without.user.id);
    const refused = await put(without.row.id, {
      exerciseId: without.running.id,
      ...placeholders,
      targetResistanceLevel: 6,
    });
    expect(refused.status).toBe(400);
    expect(await stored(without.row.id)).toMatchObject({ targetDurationSec: null, ...noMachine });

    const withDuration = await seedRow('machine-update-alone-b@test.dev', {
      targetDurationSec: 900,
    });
    actAs(withDuration.user.id);
    const accepted = await put(withDuration.row.id, {
      exerciseId: withDuration.running.id,
      ...placeholders,
      targetResistanceLevel: 6,
    });
    expect(accepted.status).toBe(200);
    expect(await stored(withDuration.row.id)).toMatchObject({
      targetDurationSec: 900,
      targetResistanceLevel: 6,
    });
  });

  it('refuses a setting on a strength exercise and keeps the row as it was', async () => {
    const { user, bench, running, row } = await seedRow('machine-update-strength@test.dev', {
      targetDurationSec: 1200,
      ...treadmill,
    });
    actAs(user.id);

    const res = await put(row.id, {
      exerciseId: bench.id,
      targetSets: 3,
      targetRepsMin: 8,
      targetRepsMax: 12,
      targetRIR: 2,
      restSec: 90,
      targetSpeedKmh: 5,
    });
    expect(res.status).toBe(400);
    expect(await stored(row.id)).toMatchObject({
      exerciseId: running.id,
      targetDurationSec: 1200,
      ...treadmill,
    });
  });

  it('drops the settings when the row is switched to a strength exercise', async () => {
    const { user, bench, row } = await seedRow('machine-update-switch@test.dev', {
      targetDurationSec: 1200,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetResistanceLevel: 4,
    });
    actAs(user.id);

    const res = await put(row.id, {
      exerciseId: bench.id,
      targetSets: 3,
      targetRepsMin: 8,
      targetRepsMax: 12,
      targetRIR: 2,
      restSec: 90,
    });
    expect(res.status).toBe(200);
    expect(await stored(row.id)).toMatchObject({
      exerciseId: bench.id,
      targetDurationSec: null,
      ...noMachine,
    });
  });

  it('bounds the settings and changes nothing on a refusal', async () => {
    const { user, running, row } = await seedRow('machine-update-bounds@test.dev', {
      targetDurationSec: 1200,
      ...treadmill,
    });
    actAs(user.id);

    for (const bad of [
      { targetSpeedKmh: 0 },
      { targetSpeedKmh: 101 },
      { targetInclinePct: -16 },
      { targetInclinePct: 40.5 },
      { targetResistanceLevel: 0 },
      { targetResistanceLevel: 101 },
      { targetResistanceLevel: 2.5 },
    ]) {
      const res = await put(row.id, { exerciseId: running.id, ...placeholders, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await stored(row.id)).toMatchObject({ targetDurationSec: 1200, ...treadmill });
  });

  it("is a 404 on a stranger's row and changes nothing", async () => {
    const owner = await seedRow('machine-update-owner@test.dev', {
      targetDurationSec: 1200,
      ...treadmill,
    });
    const stranger = await seed('machine-update-stranger@test.dev');
    actAs(stranger.user.id);

    const res = await put(owner.row.id, {
      exerciseId: stranger.running.id,
      ...placeholders,
      targetDurationSec: 600,
      targetSpeedKmh: 12,
      targetInclinePct: 10,
      targetResistanceLevel: 9,
    });
    expect(res.status).toBe(404);
    expect(await stored(owner.row.id)).toMatchObject({
      exerciseId: owner.running.id,
      targetDurationSec: 1200,
      ...treadmill,
    });
  });
});

describe('POST /api/sessions/[id]/sets - machine settings (issue #558)', () => {
  async function seedSession(email: string) {
    const ctx = await seed(email);
    const session = await db.session.create({ data: { userId: ctx.user.id } });
    return { ...ctx, session };
  }

  function log(sessionId: string, body: unknown) {
    return postSet(jsonReq('POST', body), idParams(sessionId));
  }

  it('logs a cardio set with the speed, the incline and the resistance level', async () => {
    const { user, running, bike, session } = await seedSession('machine-log@test.dev');
    actAs(user.id);

    const run = await log(session.id, {
      exerciseId: running.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      durationSec: 1200,
      speedKmh: 5,
      inclinePct: 2,
    });
    expect(run.status).toBe(201);
    const runBody = await run.json();
    expect(runBody).toMatchObject({
      durationSec: 1200,
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: null,
    });
    expect(await storedSet(runBody.id)).toEqual({
      durationSec: 1200,
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: null,
    });

    const ride = await log(session.id, {
      exerciseId: bike.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      durationSec: 900,
      resistanceLevel: 6,
      inclinePct: null,
    });
    expect(ride.status).toBe(201);
    expect(await ride.json()).toMatchObject({
      durationSec: 900,
      speedKmh: null,
      inclinePct: null,
      resistanceLevel: 6,
    });
  });

  it('keeps a decline and a flat belt apart from "no incline"', async () => {
    const { user, running, session } = await seedSession('machine-log-incline@test.dev');
    actAs(user.id);

    const stored: Array<number | null> = [];
    for (const [setNumber, inclinePct] of [
      [1, -3],
      [2, 0],
      [3, null],
    ] as const) {
      const res = await log(session.id, {
        exerciseId: running.id,
        setNumber,
        weight: 0,
        reps: 1,
        durationSec: 600,
        inclinePct,
      });
      expect(res.status).toBe(201);
      stored.push((await storedSet((await res.json()).id)).inclinePct);
    }
    expect(stored).toEqual([-3, 0, null]);
  });

  it('logs a cardio set without settings exactly as before', async () => {
    const { user, running, session } = await seedSession('machine-log-none@test.dev');
    actAs(user.id);

    // The body of a client that does not know the settings.
    const res = await log(session.id, {
      exerciseId: running.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      durationSec: 750,
      distanceM: 2500,
    });
    expect(res.status).toBe(201);
    expect(await res.json()).toMatchObject({ durationSec: 750, distanceM: 2500, ...noSettings });
  });

  it('refuses a setting on a strength set, and writes nothing', async () => {
    const { user, bench, session } = await seedSession('machine-log-strength@test.dev');
    actAs(user.id);

    for (const setting of [{ speedKmh: 5 }, { inclinePct: 0 }, { resistanceLevel: 6 }]) {
      const res = await log(session.id, {
        exerciseId: bench.id,
        setNumber: 1,
        weight: 100,
        reps: 5,
        ...setting,
      });
      expect(res.status, JSON.stringify(setting)).toBe(400);
    }
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(0);

    // The strength path itself is unchanged, nulls included.
    const plain = await log(session.id, {
      exerciseId: bench.id,
      setNumber: 1,
      weight: 100,
      reps: 5,
      ...noSettings,
    });
    expect(plain.status).toBe(201);
    expect(await plain.json()).toMatchObject({ weight: 100, reps: 5, ...noSettings });
  });

  it('bounds each setting and writes nothing on a refusal', async () => {
    const { user, running, session } = await seedSession('machine-log-bounds@test.dev');
    actAs(user.id);

    for (const bad of [
      { speedKmh: 0 },
      { speedKmh: -1 },
      { speedKmh: 100.01 },
      { speedKmh: '5' },
      { inclinePct: -15.1 },
      { inclinePct: 41 },
      { inclinePct: '2' },
      { resistanceLevel: 0 },
      { resistanceLevel: 101 },
      { resistanceLevel: 6.5 },
    ]) {
      const res = await log(session.id, {
        exerciseId: running.id,
        setNumber: 1,
        weight: 0,
        reps: 1,
        durationSec: 600,
        ...bad,
      });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await db.set.count({ where: { sessionId: session.id } })).toBe(0);
  });

  it("is a 404 on a stranger's session, even with valid settings", async () => {
    const owner = await seedSession('machine-log-owner@test.dev');
    const stranger = await seed('machine-log-stranger@test.dev');
    actAs(stranger.user.id);

    const res = await log(owner.session.id, {
      exerciseId: stranger.running.id,
      setNumber: 1,
      weight: 0,
      reps: 1,
      durationSec: 600,
      speedKmh: 5,
    });
    expect(res.status).toBe(404);
    expect(await db.set.count({ where: { sessionId: owner.session.id } })).toBe(0);
  });
});

describe('PATCH /api/sets/[id] - machine settings of a finished session (issue #558)', () => {
  async function seedLoggedSet(email: string, data: Record<string, unknown> = {}) {
    const ctx = await seed(email);
    const startedAt = new Date(Date.now() - 3 * 24 * 60 * MINUTE);
    const session = await db.session.create({
      data: {
        userId: ctx.user.id,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + 60 * MINUTE),
      },
    });
    const set = await db.set.create({
      data: {
        sessionId: session.id,
        exerciseId: ctx.running.id,
        setNumber: 1,
        weight: 0,
        reps: 1,
        durationSec: 1200,
        completedAt: new Date(startedAt.getTime() + 30 * MINUTE),
        ...data,
      },
    });
    return { ...ctx, session, set };
  }

  function amend(setId: string, body: Record<string, unknown>) {
    return patchSet(jsonReq('PATCH', { amend: true, ...body }), idParams(setId));
  }

  it('corrects the settings of a logged cardio set', async () => {
    const { user, set } = await seedLoggedSet('machine-amend@test.dev', {
      speedKmh: 5,
      inclinePct: 2,
    });
    actAs(user.id);

    const res = await amend(set.id, {
      durationSec: 1260,
      speedKmh: 5.5,
      inclinePct: 1,
      resistanceLevel: 4,
    });
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({
      durationSec: 1260,
      speedKmh: 5.5,
      inclinePct: 1,
      resistanceLevel: 4,
    });
    expect(await storedSet(set.id)).toEqual({
      durationSec: 1260,
      speedKmh: 5.5,
      inclinePct: 1,
      resistanceLevel: 4,
    });
  });

  it('leaves a setting the body does not name, and clears one sent as null', async () => {
    const { user, set } = await seedLoggedSet('machine-amend-absent@test.dev', {
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: 4,
    });
    actAs(user.id);

    // An editor that does not know the settings corrects the duration only.
    const untouched = await amend(set.id, { durationSec: 1500, distanceM: 2000 });
    expect(untouched.status).toBe(200);
    expect(await storedSet(set.id)).toEqual({
      durationSec: 1500,
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: 4,
    });

    const cleared = await amend(set.id, { durationSec: 1500, inclinePct: null });
    expect(cleared.status).toBe(200);
    expect(await storedSet(set.id)).toEqual({
      durationSec: 1500,
      speedKmh: 5,
      inclinePct: null,
      resistanceLevel: 4,
    });
  });

  it('bounds the settings and changes nothing on a refusal', async () => {
    const { user, set } = await seedLoggedSet('machine-amend-bounds@test.dev', { speedKmh: 5 });
    actAs(user.id);

    for (const bad of [
      { speedKmh: 0 },
      { speedKmh: 250 },
      { inclinePct: 60 },
      { resistanceLevel: 0 },
      { resistanceLevel: 1.5 },
    ]) {
      const res = await amend(set.id, { durationSec: 600, ...bad });
      expect(res.status, JSON.stringify(bad)).toBe(400);
    }
    expect(await storedSet(set.id)).toEqual({
      durationSec: 1200,
      speedKmh: 5,
      inclinePct: null,
      resistanceLevel: null,
    });
  });

  it("is a 404 on a stranger's set and changes nothing", async () => {
    const owner = await seedLoggedSet('machine-amend-owner@test.dev', {
      speedKmh: 5,
      inclinePct: 2,
    });
    const stranger = await seed('machine-amend-stranger@test.dev');
    actAs(stranger.user.id);

    const res = await amend(owner.set.id, { durationSec: 60, speedKmh: 20, inclinePct: 15 });
    expect(res.status).toBe(404);
    expect(await storedSet(owner.set.id)).toEqual({
      durationSec: 1200,
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: null,
    });
  });
});

describe('backup - machine settings (issue #558)', () => {
  type DumpExercise = {
    exerciseName: string;
    targetDurationSec?: number | null;
    targetSpeedKmh?: number | null;
    targetInclinePct?: number | null;
    targetResistanceLevel?: number | null;
  };
  type DumpSet = {
    exerciseName: string | null;
    completedAt: string;
    durationSec?: number | null;
    speedKmh?: number | null;
    inclinePct?: number | null;
    resistanceLevel?: number | null;
  };
  type Dump = {
    version: number;
    programs: Array<{ workouts: Array<{ exercises: DumpExercise[] }> }>;
    sessions: Array<{ sets: DumpSet[] }>;
  };

  async function seedBackupUser(email: string) {
    const ctx = await seed(email);
    await db.programExercise.createMany({
      data: [
        {
          workoutId: ctx.workout.id,
          exerciseId: ctx.running.id,
          order: 1,
          ...placeholders,
          targetDurationSec: 1200,
          targetSpeedKmh: 5,
          targetInclinePct: 2,
        },
        {
          workoutId: ctx.workout.id,
          exerciseId: ctx.bike.id,
          order: 2,
          ...placeholders,
          targetDurationSec: 900,
          targetResistanceLevel: 6,
        },
        {
          workoutId: ctx.workout.id,
          exerciseId: ctx.bench.id,
          order: 3,
          targetSets: 3,
          targetRepsMin: 8,
          targetRepsMax: 12,
          targetRIR: 2,
          restSec: 90,
        },
      ],
    });
    const startedAt = new Date('2026-12-01T08:00:00.000Z');
    const session = await db.session.create({
      data: {
        userId: ctx.user.id,
        workoutId: ctx.workout.id,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + 60 * MINUTE),
      },
    });
    await db.set.createMany({
      data: [
        {
          sessionId: session.id,
          exerciseId: ctx.running.id,
          setNumber: 1,
          weight: 0,
          reps: 1,
          durationSec: 1200,
          speedKmh: 5.5,
          inclinePct: -1,
          completedAt: new Date(startedAt.getTime() + 20 * MINUTE),
        },
        {
          sessionId: session.id,
          exerciseId: ctx.bike.id,
          setNumber: 1,
          weight: 0,
          reps: 1,
          durationSec: 900,
          resistanceLevel: 7,
          completedAt: new Date(startedAt.getTime() + 40 * MINUTE),
        },
        {
          sessionId: session.id,
          exerciseId: ctx.bench.id,
          setNumber: 1,
          weight: 80,
          reps: 8,
          completedAt: new Date(startedAt.getTime() + 50 * MINUTE),
        },
      ],
    });
    return ctx;
  }

  async function exportOf(userId: string): Promise<Dump> {
    actAs(userId);
    const res = await getBackup();
    expect(res.status).toBe(200);
    return (await res.json()) as Dump;
  }

  function rowsOf(dump: Dump): DumpExercise[] {
    return dump.programs[0]!.workouts[0]!.exercises;
  }

  // In the order they were logged: the export does not promise one.
  function setsOf(dump: Dump): DumpSet[] {
    return [...dump.sessions[0]!.sets].sort((a, b) => a.completedAt.localeCompare(b.completedAt));
  }

  async function restoredRows(userId: string) {
    const rows = await db.programExercise.findMany({
      where: { workout: { program: { userId } } },
      orderBy: { order: 'asc' },
      select: {
        targetDurationSec: true,
        targetSpeedKmh: true,
        targetInclinePct: true,
        targetResistanceLevel: true,
        exercise: { select: { name: true } },
      },
    });
    return rows.map((r) => [
      r.exercise.name,
      r.targetDurationSec,
      r.targetSpeedKmh,
      r.targetInclinePct,
      r.targetResistanceLevel,
    ]);
  }

  async function restoredSets(userId: string) {
    const sets = await db.set.findMany({
      where: { session: { userId } },
      orderBy: { completedAt: 'asc' },
      select: {
        durationSec: true,
        speedKmh: true,
        inclinePct: true,
        resistanceLevel: true,
        exercise: { select: { name: true } },
      },
    });
    return sets.map((s) => [
      s.exercise.name,
      s.durationSec,
      s.speedKmh,
      s.inclinePct,
      s.resistanceLevel,
    ]);
  }

  const seededRows = [
    ['Treadmill', 1200, 5, 2, null],
    ['Stationary Bike', 900, null, null, 6],
    ['Bench', null, null, null, null],
  ];
  const seededSets = [
    ['Treadmill', 1200, 5.5, -1, null],
    ['Stationary Bike', 900, null, null, 7],
    ['Bench', null, null, null, null],
  ];

  async function restore(userId: string, dump: Dump) {
    actAs(userId);
    return postBackup(jsonReq('POST', { payload: dump, confirmReplace: true }));
  }

  it('exports format version 16 with the settings and restores them into another account', async () => {
    const source = await seedBackupUser('machine-backup-a@test.dev');
    const dump = await exportOf(source.user.id);

    expect(dump.version).toBe(18);
    expect(
      rowsOf(dump).map((r) => [
        r.exerciseName,
        r.targetDurationSec,
        r.targetSpeedKmh,
        r.targetInclinePct,
        r.targetResistanceLevel,
      ]),
    ).toEqual(seededRows);
    expect(
      setsOf(dump).map((s) => [
        s.exerciseName,
        s.durationSec,
        s.speedKmh,
        s.inclinePct,
        s.resistanceLevel,
      ]),
    ).toEqual(seededSets);

    const target = await db.user.create({
      data: { email: 'machine-backup-b@test.dev', passwordHash: 'x' },
    });
    expect((await restore(target.id, dump)).status).toBe(200);
    expect(await restoredRows(target.id)).toEqual(seededRows);
    expect(await restoredSets(target.id)).toEqual(seededSets);

    // Lossless: the restored account exports the same rows and sets.
    const again = await exportOf(target.id);
    expect(rowsOf(again)).toEqual(rowsOf(dump));
    expect(setsOf(again)).toEqual(setsOf(dump));
  });

  it('still imports a version 15 backup without the six fields', async () => {
    const source = await seedBackupUser('machine-backup-old@test.dev');
    const dump = await exportOf(source.user.id);
    dump.version = 15;
    for (const row of rowsOf(dump)) {
      delete row.targetSpeedKmh;
      delete row.targetInclinePct;
      delete row.targetResistanceLevel;
    }
    for (const set of setsOf(dump)) {
      delete set.speedKmh;
      delete set.inclinePct;
      delete set.resistanceLevel;
    }

    expect((await restore(source.user.id, dump)).status).toBe(200);
    // What the older format carries is kept, with no machine setting.
    expect(await restoredRows(source.user.id)).toEqual([
      ['Treadmill', 1200, null, null, null],
      ['Stationary Bike', 900, null, null, null],
      ['Bench', null, null, null, null],
    ]);
    expect(await restoredSets(source.user.id)).toEqual([
      ['Treadmill', 1200, null, null, null],
      ['Stationary Bike', 900, null, null, null],
      ['Bench', null, null, null, null],
    ]);
  });

  it('refuses a backup of a newer format version', async () => {
    const source = await seedBackupUser('machine-backup-newer@test.dev');
    const dump = await exportOf(source.user.id);
    dump.version = 19;

    expect((await restore(source.user.id, dump)).status).toBe(400);
    expect(await restoredRows(source.user.id)).toEqual(seededRows);
    expect(await restoredSets(source.user.id)).toEqual(seededSets);
  });

  it('rejects an out-of-bounds setting without touching existing data', async () => {
    const source = await seedBackupUser('machine-backup-bounds@test.dev');

    for (const bad of [
      { targetSpeedKmh: 0 },
      { targetSpeedKmh: 100.5 },
      { targetInclinePct: -16 },
      { targetInclinePct: 41 },
      { targetResistanceLevel: 0 },
      { targetResistanceLevel: 6.5 },
      { targetResistanceLevel: '6' },
    ]) {
      const dump = await exportOf(source.user.id);
      Object.assign(rowsOf(dump)[0]!, bad);
      expect((await restore(source.user.id, dump)).status, JSON.stringify(bad)).toBe(400);
      expect(await restoredRows(source.user.id)).toEqual(seededRows);
    }

    for (const bad of [
      { speedKmh: 0 },
      { speedKmh: 500 },
      { inclinePct: 90 },
      { resistanceLevel: 101 },
      { resistanceLevel: 2.5 },
    ]) {
      const dump = await exportOf(source.user.id);
      Object.assign(setsOf(dump)[0]!, bad);
      expect((await restore(source.user.id, dump)).status, JSON.stringify(bad)).toBe(400);
      expect(await restoredSets(source.user.id)).toEqual(seededSets);
    }
  });

  it('never restores a setting the live routes refuse', async () => {
    const source = await seedBackupUser('machine-backup-edited@test.dev');
    const dump = await exportOf(source.user.id);
    // A hand-edited file: settings on the strength row and on the strength
    // set, and a setting on a cardio row whose duration was removed.
    Object.assign(rowsOf(dump)[1]!, { targetDurationSec: null });
    Object.assign(rowsOf(dump)[2]!, {
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetResistanceLevel: 6,
    });
    Object.assign(setsOf(dump)[2]!, { speedKmh: 5, inclinePct: 2, resistanceLevel: 6 });

    expect((await restore(source.user.id, dump)).status).toBe(200);
    expect(await restoredRows(source.user.id)).toEqual([
      ['Treadmill', 1200, 5, 2, null],
      ['Stationary Bike', null, null, null, null],
      ['Bench', null, null, null, null],
    ]);
    expect(await restoredSets(source.user.id)).toEqual(seededSets);
  });
});

describe('buildCoachPayload - machine settings in the active program (issue #558)', () => {
  it('carries the settings on a cardio exercise that has them', async () => {
    const { user, running, bike, bench, workout } = await seed('machine-coach@test.dev');
    await db.programExercise.createMany({
      data: [
        {
          workoutId: workout.id,
          exerciseId: running.id,
          order: 1,
          ...placeholders,
          targetDurationSec: 1200,
          targetSpeedKmh: 5,
          targetInclinePct: 2,
          targetRpe: 5,
        },
        {
          workoutId: workout.id,
          exerciseId: bike.id,
          order: 2,
          ...placeholders,
          targetDurationSec: 900,
          targetResistanceLevel: 6,
        },
        {
          workoutId: workout.id,
          exerciseId: bench.id,
          order: 3,
          targetSets: 3,
          targetRepsMin: 8,
          targetRepsMax: 12,
          targetRIR: 2,
          restSec: 90,
        },
      ],
    });

    const payload = await buildCoachPayload(user.id);
    // Serialized, so a key carrying undefined or null would show up.
    expect(JSON.stringify(payload.activeProgram?.workouts[0]?.exercises)).toBe(
      JSON.stringify([
        {
          exerciseName: 'Treadmill',
          targetSets: 1,
          targetRepsMin: 1,
          targetRepsMax: 1,
          targetRIR: 0,
          targetDurationMin: 20,
          targetRpe: 5,
          targetSpeedKmh: 5,
          targetInclinePct: 2,
        },
        {
          exerciseName: 'Stationary Bike',
          targetSets: 1,
          targetRepsMin: 1,
          targetRepsMax: 1,
          targetRIR: 0,
          targetDurationMin: 15,
          targetResistanceLevel: 6,
        },
        { exerciseName: 'Bench', targetSets: 3, targetRepsMin: 8, targetRepsMax: 12, targetRIR: 2 },
      ]),
    );
  });
});

describe('copying a workout - machine settings (issue #558)', () => {
  it('keeps the settings on the copied row', async () => {
    const { user, running, workout } = await seed('machine-copy@test.dev');
    await db.programExercise.create({
      data: {
        workoutId: workout.id,
        exerciseId: running.id,
        order: 1,
        ...placeholders,
        targetDurationSec: 1200,
        targetSpeedKmh: 5,
        targetInclinePct: 2,
        targetResistanceLevel: 4,
      },
    });

    const copy = await duplicateWorkout(user.id, workout.id, 'Day A (copy)');
    const rows = await db.programExercise.findMany({
      where: { workoutId: copy.id },
      select: {
        targetDurationSec: true,
        targetSpeedKmh: true,
        targetInclinePct: true,
        targetResistanceLevel: true,
      },
    });
    expect(rows).toEqual([
      {
        targetDurationSec: 1200,
        targetSpeedKmh: 5,
        targetInclinePct: 2,
        targetResistanceLevel: 4,
      },
    ]);
  });
});

// Review of #612: the incline is stored to one decimal by every writer, the
// precision its fields show, so a stored value always reads back unchanged.
describe('incline precision - one decimal at every input (issue #558)', () => {
  it('rounds the incline of a programmed exercise on create and on update', async () => {
    const { user, running, workout } = await seed('machine-precision-program@test.dev');
    actAs(user.id);

    const created = await post(workout.id, {
      exerciseId: running.id,
      ...placeholders,
      targetDurationSec: 1200,
      targetInclinePct: 2.25,
    });
    expect(created.status).toBe(201);
    const body = await created.json();
    expect(body.targetInclinePct).toBe(2.3);
    expect((await stored(body.id)).targetInclinePct).toBe(2.3);

    const updated = await put(body.id, {
      exerciseId: running.id,
      ...placeholders,
      targetInclinePct: -1.44,
    });
    expect(updated.status).toBe(200);
    expect((await stored(body.id)).targetInclinePct).toBe(-1.4);
  });

  it('rounds the incline of a logged set on create and on amend', async () => {
    const { user, running } = await seed('machine-precision-set@test.dev');
    const startedAt = new Date(Date.now() - 2 * 24 * 60 * MINUTE);
    const session = await db.session.create({ data: { userId: user.id, startedAt } });
    actAs(user.id);

    const logged = await postSet(
      jsonReq('POST', {
        exerciseId: running.id,
        setNumber: 1,
        weight: 0,
        reps: 1,
        durationSec: 600,
        inclinePct: 2.25,
      }),
      idParams(session.id),
    );
    expect(logged.status).toBe(201);
    const set = await logged.json();
    expect(set.inclinePct).toBe(2.3);
    expect((await storedSet(set.id)).inclinePct).toBe(2.3);

    await db.session.update({
      where: { id: session.id },
      data: { finishedAt: new Date(startedAt.getTime() + 60 * MINUTE) },
    });
    const amended = await patchSet(
      jsonReq('PATCH', { amend: true, durationSec: 600, inclinePct: 7.77 }),
      idParams(set.id),
    );
    expect(amended.status).toBe(200);
    expect((await storedSet(set.id)).inclinePct).toBe(7.8);
  });

  it('rounds the inclines of an imported backup the same way', async () => {
    const { user, running, workout } = await seed('machine-precision-backup@test.dev');
    await db.programExercise.create({
      data: {
        workoutId: workout.id,
        exerciseId: running.id,
        order: 1,
        ...placeholders,
        targetDurationSec: 1200,
        targetInclinePct: 2,
      },
    });
    const startedAt = new Date('2026-12-01T08:00:00.000Z');
    const session = await db.session.create({
      data: {
        userId: user.id,
        workoutId: workout.id,
        startedAt,
        finishedAt: new Date(startedAt.getTime() + 60 * MINUTE),
      },
    });
    await db.set.create({
      data: {
        sessionId: session.id,
        exerciseId: running.id,
        setNumber: 1,
        weight: 0,
        reps: 1,
        durationSec: 1200,
        inclinePct: 2,
        completedAt: new Date(startedAt.getTime() + 20 * MINUTE),
      },
    });

    actAs(user.id);
    const dump = await (await getBackup()).json();
    // A hand-edited file, or one written by another tool.
    dump.programs[0].workouts[0].exercises[0].targetInclinePct = 2.25;
    dump.sessions[0].sets[0].inclinePct = 3.14159;
    const res = await postBackup(jsonReq('POST', { payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const row = await db.programExercise.findFirstOrThrow({
      where: { workout: { program: { userId: user.id } } },
      select: { targetInclinePct: true },
    });
    expect(row.targetInclinePct).toBe(2.3);
    const set = await db.set.findFirstOrThrow({
      where: { session: { userId: user.id } },
      select: { inclinePct: true },
    });
    expect(set.inclinePct).toBe(3.1);
  });
});
