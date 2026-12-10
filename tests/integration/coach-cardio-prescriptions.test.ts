import { describe, it, expect, vi, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';
import { buildCoachPayload } from '@/lib/coach';
import { buildProgramFromGenerated, generateProgramDraft } from '@/lib/program-generation';
import { LlmError } from '@/lib/llm';
import { parseGeneratedProgram, type GeneratedProgram } from '@/lib/schemas/program-generation';

// Cardio prescriptions written by the AI (issue #558, slice 4), against a real
// database: a generated program and a "Plan today" session save a cardio
// exercise with its duration and what goes with it; the coach's adjustments
// retune those targets under the rules of the program editor; nothing is
// written on a strength exercise or when a rule would break.

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);

import { POST as buildProgram } from '@/app/api/programs/build/route';
import { POST as planToday } from '@/app/api/coach/today/route';
import { POST as startToday } from '@/app/api/coach/today/start/route';
import { POST as applyAdjustments } from '@/app/api/coach/[id]/apply/route';

const OPENROUTER_URL = 'https://openrouter.ai/api/v1/chat/completions';
const ENV_KEYS = ['LLM_PROVIDER', 'OPENROUTER_API_KEY', 'OPENROUTER_MODEL'] as const;
const savedEnv: Record<string, string | undefined> = {};

beforeAll(() => {
  for (const key of ENV_KEYS) savedEnv[key] = process.env[key];
});
afterAll(() => {
  for (const key of ENV_KEYS) {
    if (savedEnv[key] === undefined) delete process.env[key];
    else process.env[key] = savedEnv[key];
  }
});

// Switches to the OpenRouter provider and answers its endpoint with `content`
// as the model's text. Any other fetch goes to the real one.
function useModelAnswer(content: string) {
  process.env.LLM_PROVIDER = 'openrouter';
  process.env.OPENROUTER_API_KEY = 'sk-or-v1-test';
  process.env.OPENROUTER_MODEL = 'test/model';
  const realFetch = globalThis.fetch;
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input) === OPENROUTER_URL) {
      return Response.json({ choices: [{ message: { role: 'assistant', content } }] });
    }
    return realFetch(input, init);
  });
}

beforeEach(() => {
  mockUserId.mockReset();
  vi.spyOn(console, 'error').mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function actAs(userId: string) {
  mockUserId.mockResolvedValue(userId);
}

function jsonReq(body: unknown): Request {
  return new Request('http://test.local/api', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

const idParams = (id: string) => ({ params: Promise.resolve({ id }) });

// "Plan today" drafts, then saves on Start (issue #611): the draft is sent
// back as the card sends it, and the saved session is returned with the
// draft's adjustments.
async function planAndStart(body: { minutes: number; focus?: string }) {
  const planned = await planToday(jsonReq(body));
  if (planned.status !== 200) return { status: planned.status, programId: '', adjustments: [] };
  const draft = (await planned.json()) as { draftId: string; workout: unknown; adjustments: unknown[] };
  const started = await startToday(
    jsonReq({ draftId: draft.draftId, minutes: body.minutes, gymId: null, workout: draft.workout }),
  );
  const out = (await started.json()) as { programId: string };
  return { status: started.status, programId: out.programId, adjustments: draft.adjustments };
}

const CARDIO_COLUMNS = {
  targetDurationSec: true,
  targetDistanceM: true,
  targetRpe: true,
  targetHrMin: true,
  targetHrMax: true,
  targetSpeedKmh: true,
  targetInclinePct: true,
  targetResistanceLevel: true,
} as const;

const NO_TARGET = {
  targetDurationSec: null,
  targetDistanceM: null,
  targetRpe: null,
  targetHrMin: null,
  targetHrMax: null,
  targetSpeedKmh: null,
  targetInclinePct: null,
  targetResistanceLevel: null,
};

const placeholders = { targetSets: 1, targetRepsMin: 1, targetRepsMax: 1, targetRIR: 0, restSec: 60 };

const bench = {
  name: 'Bench',
  muscleGroup: 'CHEST',
  category: 'COMPOUND',
  equipmentType: 'BARBELL',
  targetSets: 4,
  targetRepsMin: 6,
  targetRepsMax: 10,
  targetRIR: 2,
  restSec: 120,
} as const;

function programOf(exercises: unknown[]): GeneratedProgram {
  const parsed = parseGeneratedProgram(
    JSON.stringify({ name: 'Hybrid', phase: 'General', workouts: [{ name: 'Day A', exercises }] }),
  );
  if (!parsed.ok) throw new Error(parsed.error);
  return parsed.program;
}

async function rowsOf(programId: string) {
  const rows = await db.programExercise.findMany({
    where: { workout: { programId } },
    orderBy: { order: 'asc' },
    select: {
      ...CARDIO_COLUMNS,
      targetSets: true,
      targetRepsMin: true,
      targetRepsMax: true,
      targetRIR: true,
      restSec: true,
      notes: true,
      exercise: { select: { name: true, category: true, equipmentType: true } },
    },
  });
  return new Map(rows.map((row) => [row.exercise.name, row]));
}

describe('a generated program saves cardio in cardio terms', () => {
  it('writes the duration and what goes with it, converted to seconds and meters', async () => {
    const user = await db.user.create({ data: { email: 'gen-cardio@test.dev', passwordHash: 'x' } });
    // What a model writes when it follows the prompt: no reps, RIR or rest.
    const program = programOf([
      bench,
      {
        name: 'Treadmill',
        muscleGroup: 'OTHER',
        category: 'CARDIO',
        equipmentType: 'CARDIO',
        targetSets: 1,
        targetDurationMin: 20,
        targetDistanceKm: 3.2,
        targetSpeedKmh: 9.5,
        targetInclinePct: 1.25,
        targetRpe: 5,
        targetHrMinBpm: 130,
        targetHrMaxBpm: 150,
      },
      {
        name: 'Stationary bike',
        muscleGroup: 'OTHER',
        category: 'CARDIO',
        equipmentType: 'CARDIO',
        targetSets: 1,
        targetDurationMin: 12.5,
        targetResistanceLevel: 6,
      },
    ]);
    const programId = await buildProgramFromGenerated(user.id, program);
    const rows = await rowsOf(programId);

    expect(rows.get('Treadmill')).toMatchObject({
      ...placeholders,
      targetDurationSec: 1200,
      targetDistanceM: 3200,
      targetSpeedKmh: 9.5,
      targetInclinePct: 1.3,
      targetResistanceLevel: null,
      targetRpe: 5,
      targetHrMin: 130,
      targetHrMax: 150,
      exercise: { category: 'CARDIO', equipmentType: 'CARDIO' },
    });
    expect(rows.get('Stationary bike')).toMatchObject({
      ...NO_TARGET,
      targetDurationSec: 750,
      targetResistanceLevel: 6,
    });
    // The strength exercise is untouched by all this.
    expect(rows.get('Bench')).toMatchObject({ ...NO_TARGET, targetSets: 4, targetRepsMin: 6 });

    // The coach then reads back exactly what was prescribed.
    await db.program.update({ where: { id: programId }, data: { isActive: true } });
    const payload = await buildCoachPayload(user.id);
    const treadmill = payload.activeProgram?.workouts[0]?.exercises.find(
      (e) => e.exerciseName === 'Treadmill',
    );
    expect(treadmill).toMatchObject({
      targetDurationMin: 20,
      targetDistanceKm: 3.2,
      targetSpeedKmh: 9.5,
      targetInclinePct: 1.3,
      targetRpe: 5,
      targetHrMinBpm: 130,
      targetHrMaxBpm: 150,
    });
  });

  it('saves a cardio exercise the model still wrote with sets and reps', async () => {
    const user = await db.user.create({ data: { email: 'gen-old@test.dev', passwordHash: 'x' } });
    const program = programOf([
      {
        name: 'Rower',
        muscleGroup: 'OTHER',
        category: 'CARDIO',
        equipmentType: 'CARDIO',
        targetSets: 3,
        targetRepsMin: 10,
        targetRepsMax: 12,
        targetRIR: 2,
        restSec: 90,
        targetDurationMin: 4,
      },
      // The old way, with no cardio field at all: still saved, without a target.
      {
        name: 'Jump rope',
        muscleGroup: 'OTHER',
        category: 'CARDIO',
        equipmentType: 'CARDIO',
        ...placeholders,
        notes: '5 min easy',
      },
    ]);
    const rows = await rowsOf(await buildProgramFromGenerated(user.id, program));
    expect(rows.get('Rower')).toMatchObject({
      targetSets: 3,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 90,
      targetDurationSec: 240,
    });
    expect(rows.get('Jump rope')).toMatchObject({ ...NO_TARGET, ...placeholders, notes: '5 min easy' });
  });

  // The catalog is the single source of truth on what is cardio. A strength
  // exercise of the user's catalog that the model labels CARDIO must never be
  // saved with the cardio placeholders (N sets of 1 rep at RIR 0).
  describe('a catalog strength exercise the model labelled CARDIO', () => {
    async function seedSled(email: string) {
      const user = await db.user.create({ data: { email, passwordHash: 'x' } });
      // The user files sled pushes as a strength exercise.
      await db.exercise.create({
        data: {
          userId: user.id,
          name: 'Sled push',
          muscleGroup: 'QUADS',
          category: 'COMPOUND',
          equipmentType: 'OTHER',
        },
      });
      return user;
    }

    const sledAsCardio = {
      name: 'Sled push',
      muscleGroup: 'QUADS',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 4,
      targetDurationMin: 1,
      targetRpe: 8,
    };
    // A new exercise on a cardio machine is created as cardio, whatever
    // category the model gave it.
    const airBike = {
      name: 'Air bike',
      muscleGroup: 'OTHER',
      category: 'COMPOUND',
      equipmentType: 'CARDIO',
      targetSets: 1,
      targetDurationMin: 10,
      targetRpe: 6,
    };
    const answerWith = (exercises: unknown[]) =>
      JSON.stringify({ name: 'Hybrid', phase: 'General', workouts: [{ name: 'Day A', exercises }] });

    it('is generated and saved with the strength plan the model wrote, nothing else', async () => {
      const user = await seedSled('gen-catalog@test.dev');
      useModelAnswer(
        answerWith([
          { ...sledAsCardio, targetRepsMin: 8, targetRepsMax: 10, targetRIR: 2, restSec: 90 },
          airBike,
        ]),
      );
      const draft = await generateProgramDraft(user.id, 'Conditioning with sled pushes');
      // The draft already reads as strength, and says what was not kept.
      expect(draft.program.workouts[0]!.exercises[0]).toMatchObject({
        category: 'COMPOUND',
        equipmentType: 'OTHER',
      });
      expect(draft.adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
        ['targetDurationMin', 1, null],
        ['targetRpe', 8, null],
      ]);

      const rows = await rowsOf(await buildProgramFromGenerated(user.id, draft.program));
      expect(rows.get('Sled push')).toMatchObject({
        ...NO_TARGET,
        targetSets: 4,
        targetRepsMin: 8,
        targetRepsMax: 10,
        targetRIR: 2,
        restSec: 90,
        exercise: { category: 'COMPOUND', equipmentType: 'OTHER' },
      });
      expect(rows.get('Air bike')).toMatchObject({
        ...placeholders,
        targetDurationSec: 600,
        targetRpe: 6,
        exercise: { category: 'CARDIO' },
      });
    });

    // Issue #617: before, "Sled push " missed the catalog, the draft kept the
    // cardio placeholders, and saving the reviewed draft failed with a 400.
    it('matches a name with outer spaces or another case, and saves it on the catalog exercise', async () => {
      const user = await seedSled('gen-catalog-trim@test.dev');
      useModelAnswer(
        answerWith([
          {
            ...sledAsCardio,
            name: 'SLED PUSH ',
            targetRepsMin: 8,
            targetRepsMax: 10,
            targetRIR: 2,
            restSec: 90,
          },
        ]),
      );
      const draft = await generateProgramDraft(user.id, 'Conditioning with sled pushes');
      expect(draft.program.workouts[0]!.exercises[0]).toMatchObject({
        name: 'Sled push',
        category: 'COMPOUND',
        targetRepsMin: 8,
      });
      actAs(user.id);
      const res = await buildProgram(jsonReq(draft.program));
      expect(res.status).toBe(201);
      const { id } = (await res.json()) as { id: string };
      expect((await rowsOf(id)).get('Sled push')).toMatchObject({
        ...NO_TARGET,
        targetSets: 4,
        targetRepsMin: 8,
        exercise: { category: 'COMPOUND' },
      });
      expect(await db.exercise.count({ where: { userId: user.id } })).toBe(1);
    });

    it('fails the generation when the model wrote no strength plan for it', async () => {
      const user = await seedSled('gen-catalog-refuse@test.dev');
      // Cardio terms only: no reps and no RIR to keep, and none is invented.
      useModelAnswer(answerWith([sledAsCardio, airBike]));
      const failure = await generateProgramDraft(user.id, 'Conditioning with sled pushes').catch(
        (err: unknown) => err,
      );
      expect(failure).toBeInstanceOf(LlmError);
      expect((failure as LlmError).detail).toMatchObject({
        field: 'workouts.0.exercises.0.targetRepsMin',
      });
      expect(await db.program.count({ where: { userId: user.id } })).toBe(0);
    });

    it('is refused by the save when a caller skipped the repair step', async () => {
      const user = await seedSled('gen-catalog-bypass@test.dev');
      // Parsed without the catalog: the row carries a duration and the cardio
      // placeholders (4 x 1 rep at RIR 0).
      const program = programOf([airBike, sledAsCardio]);
      expect(program.workouts[0]!.exercises[1]).toMatchObject({
        targetRepsMin: 1,
        targetRIR: 0,
        targetDurationMin: 1,
      });
      await expect(buildProgramFromGenerated(user.id, program)).rejects.toMatchObject({
        status: 400,
        message: expect.stringContaining('"Sled push" is not a cardio exercise in your catalog'),
      });
      // Rolled back whole: no program, no half-written workout, no new exercise.
      expect(await db.program.count({ where: { userId: user.id } })).toBe(0);
      expect(await db.programExercise.count({ where: { workout: { program: { userId: user.id } } } })).toBe(0);
      expect(await db.exercise.count({ where: { userId: user.id } })).toBe(1);

      actAs(user.id);
      const res = await buildProgram(jsonReq(program));
      expect(res.status).toBe(400);
      expect(await db.program.count({ where: { userId: user.id } })).toBe(0);
    });

    it('is saved by "Plan today" with its strength plan, or not at all', async () => {
      const user = await seedSled('today-catalog@test.dev');
      actAs(user.id);
      // The model names it without the catalog's capital and calls it cardio.
      const sled = { ...sledAsCardio, name: 'sled push' };
      useModelAnswer(JSON.stringify({ name: 'Sleds - 20 min', exercises: [sled] }));
      const refused = await planAndStart({ minutes: 20 });
      expect(refused.status).toBe(502);
      expect(await db.program.count({ where: { userId: user.id } })).toBe(0);

      vi.unstubAllGlobals();
      useModelAnswer(
        JSON.stringify({
          name: 'Sleds - 20 min',
          exercises: [{ ...sled, targetRepsMin: 8, targetRepsMax: 10, targetRIR: 2, restSec: 90 }],
        }),
      );
      const out = await planAndStart({ minutes: 20 });
      expect(out.status).toBe(201);
      expect(out.adjustments).toEqual([
        { exerciseIndex: 0, field: 'targetDurationMin', received: 1, used: null },
        { exerciseIndex: 0, field: 'targetRpe', received: 8, used: null },
      ]);
      expect((await rowsOf(out.programId)).get('Sled push')).toMatchObject({
        ...NO_TARGET,
        targetSets: 4,
        targetRepsMin: 8,
        targetRepsMax: 10,
        targetRIR: 2,
        restSec: 90,
        exercise: { category: 'COMPOUND' },
      });
    });
  });
});

describe('POST /api/programs/build with a cardio prescription', () => {
  const cardio = {
    name: 'Treadmill',
    muscleGroup: 'OTHER',
    category: 'CARDIO',
    equipmentType: 'CARDIO',
    ...placeholders,
    targetDurationMin: 20,
  };
  const body = (exercise: unknown) => ({
    name: 'Reviewed draft',
    phase: 'General',
    workouts: [{ name: 'Day A', exercises: [exercise] }],
  });

  it('saves the draft the user reviewed, cardio targets included', async () => {
    const user = await db.user.create({ data: { email: 'build-cardio@test.dev', passwordHash: 'x' } });
    actAs(user.id);
    const res = await buildProgram(jsonReq(body({ ...cardio, targetSpeedKmh: 8, targetInclinePct: 0 })));
    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    expect((await rowsOf(id)).get('Treadmill')).toMatchObject({
      targetDurationSec: 1200,
      targetSpeedKmh: 8,
      // A flat belt is a value, not "no incline".
      targetInclinePct: 0,
    });
  });

  it.each([
    ['a speed without a duration', { targetDurationMin: null, targetSpeedKmh: 8 }],
    ['half a heart rate range', { targetHrMinBpm: 130 }],
    ['a heart rate range written backwards', { targetHrMinBpm: 150, targetHrMaxBpm: 130 }],
    ['an RPE out of range', { targetRpe: 11 }],
    ['a duration over a day', { targetDurationMin: 1441 }],
    ['an incline off the scale', { targetInclinePct: 41 }],
    ['a level that is not whole', { targetResistanceLevel: 2.5 }],
    ['a distance of zero', { targetDistanceKm: 0 }],
  ])('refuses %s and writes nothing', async (_label, patch) => {
    const user = await db.user.create({ data: { email: 'build-refuse@test.dev', passwordHash: 'x' } });
    actAs(user.id);
    const res = await buildProgram(jsonReq(body({ ...cardio, ...patch })));
    expect(res.status).toBe(400);
    expect(await db.program.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.exercise.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe('POST /api/coach/today with a cardio exercise', () => {
  it('saves the cardio exercise of the session with its targets and lists the repairs', async () => {
    const user = await db.user.create({ data: { email: 'today-cardio@test.dev', passwordHash: 'x' } });
    await db.exercise.create({
      data: {
        userId: user.id,
        name: 'Rowing machine',
        muscleGroup: 'OTHER',
        category: 'CARDIO',
        equipmentType: 'CARDIO',
      },
    });
    await db.exercise.create({
      data: {
        userId: user.id,
        name: 'Bench',
        muscleGroup: 'CHEST',
        category: 'COMPOUND',
        equipmentType: 'BARBELL',
      },
    });
    actAs(user.id);
    useModelAnswer(
      JSON.stringify({
        name: 'Push and row - 30 min',
        exercises: [
          { ...bench, targetSets: 3 },
          {
            name: 'rowing machine',
            muscleGroup: 'OTHER',
            category: 'CARDIO',
            equipmentType: 'CARDIO',
            targetSets: 1,
            targetDurationMin: 10,
            targetResistanceLevel: 5,
            targetRpe: 14,
            targetSpeedKmh: 0,
            targetHrMinBpm: 130,
            targetHrMaxBpm: 150,
          },
        ],
      }),
    );
    const out = await planAndStart({ minutes: 30 });
    expect(out.status).toBe(201);
    // Out of range is removed, never moved to a bound; and this path keeps
    // no heart rate target, even a valid one.
    expect(out.adjustments).toEqual([
      { exerciseIndex: 1, field: 'targetRpe', received: 14, used: null },
      { exerciseIndex: 1, field: 'targetSpeedKmh', received: 0, used: null },
      { exerciseIndex: 1, field: 'targetHrMinBpm', received: 130, used: null },
      { exerciseIndex: 1, field: 'targetHrMaxBpm', received: 150, used: null },
    ]);
    const rows = await rowsOf(out.programId);
    // Saved on the catalog exercise, under its own spelling.
    expect(rows.get('Rowing machine')).toMatchObject({
      ...NO_TARGET,
      ...placeholders,
      targetDurationSec: 600,
      targetResistanceLevel: 5,
    });
    expect(rows.get('Bench')).toMatchObject({ ...NO_TARGET, targetSets: 3 });
  });

  // Issue #617: the rules the prompt states are held in code.
  it('removes implausible cardio values and a bout longer than the session', async () => {
    const user = await db.user.create({ data: { email: 'today-plausible@test.dev', passwordHash: 'x' } });
    actAs(user.id);
    const treadmill = {
      name: 'Treadmill',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 1,
    };
    useModelAnswer(
      JSON.stringify({
        name: 'Run - 30 min',
        exercises: [
          { ...treadmill, targetDurationMin: 20, targetSpeedKmh: 40, targetInclinePct: 40, targetRpe: 10 },
          { ...treadmill, name: 'Rowing machine', targetDurationMin: 300, targetRpe: 5 },
        ],
      }),
    );
    const out = await planAndStart({ minutes: 30 });
    expect(out.status).toBe(201);
    expect(out.adjustments).toEqual([
      { exerciseIndex: 0, field: 'targetRpe', received: 10, used: null },
      { exerciseIndex: 0, field: 'targetSpeedKmh', received: 40, used: null },
      { exerciseIndex: 0, field: 'targetInclinePct', received: 40, used: null },
      { exerciseIndex: 1, field: 'targetDurationMin', received: 300, used: null },
      { exerciseIndex: 1, field: 'targetRpe', received: 5, used: null },
    ]);
    const rows = await rowsOf(out.programId);
    expect(rows.get('Treadmill')).toMatchObject({ ...NO_TARGET, targetDurationSec: 1200 });
    expect(rows.get('Rowing machine')).toMatchObject({ ...NO_TARGET, ...placeholders });
  });

  // Issue #611 on top of #617: the draft comes back from the client, so Start
  // holds it to the same rules for the length it was drafted for. A value the
  // draft step would have removed is refused, never saved.
  it('refuses on Start a cardio value the draft step would have removed', async () => {
    const user = await db.user.create({ data: { email: 'today-start-cardio@test.dev', passwordHash: 'x' } });
    await db.exercise.create({
      data: { userId: user.id, name: 'Treadmill', muscleGroup: 'OTHER', category: 'CARDIO', equipmentType: 'CARDIO' },
    });
    actAs(user.id);
    const treadmill = {
      name: 'Treadmill',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 1,
      targetDurationMin: 10,
      targetRpe: 5,
    };
    useModelAnswer(JSON.stringify({ name: 'Run - 20 min', exercises: [treadmill] }));
    const planned = await planToday(jsonReq({ minutes: 20 }));
    expect(planned.status).toBe(200);
    const draft = (await planned.json()) as {
      draftId: string;
      workout: { name: string; exercises: Array<Record<string, unknown>> };
      adjustments: unknown[];
    };
    expect(draft.adjustments).toEqual([]);
    const withExercise = (changes: Record<string, unknown>) => ({
      ...draft.workout,
      exercises: [{ ...draft.workout.exercises[0], ...changes }],
    });

    for (const [workout, field] of [
      [withExercise({ targetRpe: 9 }), 'targetRpe'],
      [withExercise({ targetSpeedKmh: 40 }), 'targetSpeedKmh'],
      [withExercise({ targetInclinePct: 30 }), 'targetInclinePct'],
      // This path keeps no heart rate target (the model does not know the
      // user's maximum heart rate).
      [withExercise({ targetHrMinBpm: 120, targetHrMaxBpm: 140 }), 'targetHrMinBpm'],
      // 120 cardio minutes in a 20-minute session.
      [withExercise({ targetDurationMin: 120 }), 'targetDurationMin'],
      [withExercise({ targetDurationMin: 10, targetSets: 4 }), 'targetDurationMin'],
      // The catalog decides what is cardio, not the label sent back.
      [withExercise({ category: 'COMPOUND', equipmentType: 'MACHINE', targetRpe: 9 }), 'targetRpe'],
    ] as const) {
      const res = await startToday(
        jsonReq({ draftId: draft.draftId, minutes: 20, gymId: null, workout }),
      );
      expect(res.status, field).toBe(400);
      expect((await res.json()).error).toContain(`exercises.0.${field}`);
    }
    // The minutes sent back are the bound: the draft does not fit in less.
    const shorter = await startToday(
      jsonReq({ draftId: draft.draftId, minutes: 15, gymId: null, workout: withExercise({ targetDurationMin: 20 }) }),
    );
    expect(shorter.status).toBe(400);
    expect(await db.program.count({ where: { userId: user.id } })).toBe(0);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(0);

    // The draft as it was shown starts.
    const started = await startToday(
      jsonReq({ draftId: draft.draftId, minutes: 20, gymId: null, workout: draft.workout }),
    );
    expect(started.status).toBe(201);
    const { programId } = (await started.json()) as { programId: string };
    expect((await rowsOf(programId)).get('Treadmill')).toMatchObject({
      targetDurationSec: 600,
      targetRpe: 5,
    });
  });

  // Issue #617: one list decides both what is cardio and the spelling the
  // save reuses, so case twins of the catalog cannot make them disagree.
  it('classifies and spells a name against the same catalog exercise', async () => {
    const user = await db.user.create({ data: { email: 'today-twins@test.dev', passwordHash: 'x' } });
    // The focus lists the strength twin first; the catalog's own order may
    // put either one first.
    await db.exercise.create({
      data: { userId: user.id, name: 'ROWER', muscleGroup: 'OTHER', category: 'CARDIO', equipmentType: 'CARDIO' },
    });
    await db.exercise.create({
      data: {
        userId: user.id,
        name: 'Rower',
        muscleGroup: 'BACK_WIDTH',
        category: 'COMPOUND',
        equipmentType: 'MACHINE',
      },
    });
    actAs(user.id);
    useModelAnswer(
      JSON.stringify({
        name: 'Pull - 30 min',
        exercises: [
          {
            name: 'rower',
            muscleGroup: 'BACK_WIDTH',
            category: 'CARDIO',
            equipmentType: 'CARDIO',
            targetSets: 3,
            targetRepsMin: 8,
            targetRepsMax: 10,
            targetRIR: 2,
            restSec: 90,
            targetDurationMin: 10,
          },
        ],
      }),
    );
    const { status, programId } = await planAndStart({ minutes: 30, focus: 'PULL' });
    expect(status).toBe(201);
    const [row] = [...(await rowsOf(programId)).values()];
    // Saved on one of the two catalog exercises, never a third, and in the
    // terms of the one it was saved on.
    expect(await db.exercise.count({ where: { userId: user.id } })).toBe(2);
    if (row!.exercise.category === 'CARDIO') {
      expect(row).toMatchObject({
        targetRepsMin: 1,
        targetRepsMax: 1,
        targetRIR: 0,
        targetDurationSec: 600,
        exercise: { name: 'ROWER' },
      });
    } else {
      expect(row).toMatchObject({
        ...NO_TARGET,
        targetSets: 3,
        targetRepsMin: 8,
        exercise: { name: 'Rower' },
      });
    }
  });
});

describe('POST /api/coach/[id]/apply with cardio targets', () => {
  async function seed(email: string) {
    const user = await db.user.create({ data: { email, passwordHash: 'x' } });
    const exercise = (name: string, category: 'CARDIO' | 'COMPOUND') =>
      db.exercise.create({
        data: { userId: user.id, name, muscleGroup: category === 'CARDIO' ? 'OTHER' : 'CHEST', category },
      });
    const [treadmill, bike, benchPress] = await Promise.all([
      exercise('Treadmill', 'CARDIO'),
      exercise('Stationary bike', 'CARDIO'),
      exercise('Bench', 'COMPOUND'),
    ]);
    const program = await db.program.create({
      data: { userId: user.id, name: 'Hybrid', phase: 'Base', isActive: true },
    });
    const workout = await db.workout.create({
      data: { programId: program.id, name: 'Day A', order: 1 },
    });
    const row = (exerciseId: string, order: number, data: Record<string, unknown>) =>
      db.programExercise.create({
        data: { workoutId: workout.id, exerciseId, order, ...placeholders, ...data },
      });
    await row(treadmill!.id, 1, {
      targetDurationSec: 1200,
      targetSpeedKmh: 9,
      targetHrMin: 130,
      targetHrMax: 150,
      notes: 'Easy',
    });
    // A cardio row from before targets existed: no duration.
    await row(bike!.id, 2, {});
    await row(benchPress!.id, 3, { targetSets: 4, targetRepsMin: 6, targetRepsMax: 10, targetRIR: 2 });
    const debrief = await db.coachSession.create({
      data: {
        userId: user.id,
        weekStart: new Date('2026-11-30T00:00:00.000Z'),
        weekEnd: new Date('2026-12-06T00:00:00.000Z'),
        prompt: '{}',
        response: 'Debrief',
      },
    });
    actAs(user.id);
    return { user, program, debrief };
  }

  async function apply(debriefId: string, adjustments: unknown[]) {
    const res = await applyAdjustments(jsonReq({ adjustments }), idParams(debriefId));
    const body = (await res.json()) as {
      applied?: { exerciseName: string }[];
      skipped?: { exerciseName: string; reason: string }[];
    };
    return { status: res.status, ...body };
  }

  it('retunes a cardio exercise and keeps every value it does not carry', async () => {
    const { program, debrief } = await seed('apply-cardio@test.dev');
    const out = await apply(debrief.id, [
      {
        exerciseName: 'Treadmill',
        summary: 'Five more minutes, a touch of incline',
        suggestedDurationMin: 25,
        suggestedInclinePct: 1.25,
        suggestedHrMaxBpm: 155,
        suggestedRpe: null,
      },
    ]);
    expect(out.status).toBe(200);
    expect(out.skipped).toEqual([]);
    const row = (await rowsOf(program.id)).get('Treadmill')!;
    expect(row).toMatchObject({
      ...placeholders,
      targetDurationSec: 1500,
      targetSpeedKmh: 9,
      targetInclinePct: 1.3,
      // One bound moved, against the stored other one.
      targetHrMin: 130,
      targetHrMax: 155,
      targetRpe: null,
      targetDistanceM: null,
      targetResistanceLevel: null,
    });
    expect(row.notes).toMatch(/^\[Coach \d{4}-\d{2}-\d{2}\] Five more minutes, a touch of incline\nEasy$/);
    expect((await db.coachSession.findUnique({ where: { id: debrief.id } }))?.appliedAt).not.toBeNull();
  });

  it('gives a cardio exercise its first target only with a duration', async () => {
    const { program, debrief } = await seed('apply-first@test.dev');
    const refused = await apply(debrief.id, [
      { exerciseName: 'Stationary bike', summary: 'Level 6', suggestedResistanceLevel: 6 },
    ]);
    expect(refused.applied).toEqual([]);
    expect(refused.skipped).toEqual([
      {
        exerciseName: 'Stationary bike',
        reason: 'Invalid cardio target: A cardio target needs a duration.',
      },
    ]);
    // Refused whole: not even the note is written.
    expect((await rowsOf(program.id)).get('Stationary bike')).toMatchObject({ ...NO_TARGET, notes: null });

    const accepted = await apply(debrief.id, [
      {
        exerciseName: 'Stationary bike',
        summary: '15 minutes at level 6',
        suggestedDurationMin: 15,
        suggestedResistanceLevel: 6,
      },
    ]);
    expect(accepted.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Stationary bike')).toMatchObject({
      ...NO_TARGET,
      targetDurationSec: 900,
      targetResistanceLevel: 6,
    });
  });

  it.each([
    [
      'half a heart rate range on a row that has none',
      { exerciseName: 'Stationary bike', suggestedDurationMin: 15, suggestedHrMinBpm: 130 },
      'A heart rate target needs both bounds',
    ],
    [
      'a heart rate bound that crosses the stored one',
      { exerciseName: 'Treadmill', suggestedHrMaxBpm: 120 },
      'Heart rate max must be >= heart rate min',
    ],
  ])('skips %s and changes nothing', async (_label, adjustment, message) => {
    const { program, debrief } = await seed('apply-rule@test.dev');
    const before = await rowsOf(program.id);
    const out = await apply(debrief.id, [{ summary: 'x', ...adjustment }]);
    expect(out.status).toBe(200);
    expect(out.applied).toEqual([]);
    expect(out.skipped).toEqual([
      { exerciseName: adjustment.exerciseName, reason: `Invalid cardio target: ${message}.` },
    ]);
    expect(await rowsOf(program.id)).toEqual(before);
  });

  it('puts a proposed heart rate range written backwards in order', async () => {
    const { program, debrief } = await seed('apply-swap@test.dev');
    await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'x', suggestedHrMinBpm: 160, suggestedHrMaxBpm: 140 },
    ]);
    expect((await rowsOf(program.id)).get('Treadmill')).toMatchObject({
      targetHrMin: 140,
      targetHrMax: 160,
    });
  });

  it.each([
    ['a duration of zero', { suggestedDurationMin: 0 }],
    ['a duration over a day', { suggestedDurationMin: 1441 }],
    ['a speed over the machine bound', { suggestedSpeedKmh: 101 }],
    ['an RPE over 10', { suggestedRpe: 11 }],
    ['a level that is not whole', { suggestedResistanceLevel: 2.5 }],
    ['a heart rate over the window', { suggestedHrMinBpm: 130, suggestedHrMaxBpm: 251 }],
    ['a duration sent as text', { suggestedDurationMin: '25' }],
  ])('refuses the request on %s, before any write', async (_label, patch) => {
    const { program, debrief } = await seed('apply-bounds@test.dev');
    const before = await rowsOf(program.id);
    const out = await apply(debrief.id, [{ exerciseName: 'Treadmill', summary: 'x', ...patch }]);
    expect(out.status).toBe(400);
    expect(await rowsOf(program.id)).toEqual(before);
    expect((await db.coachSession.findUnique({ where: { id: debrief.id } }))?.appliedAt).toBeNull();
  });

  it('never writes a cardio target on a strength exercise', async () => {
    const { program, debrief } = await seed('apply-strength@test.dev');
    const out = await apply(debrief.id, [
      {
        exerciseName: 'Bench',
        summary: 'One more set',
        suggestedSets: 5,
        suggestedDurationMin: 20,
        suggestedRpe: 7,
      },
    ]);
    expect(out.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Bench')).toMatchObject({ ...NO_TARGET, targetSets: 5 });
  });

  it('leaves the placeholder sets, reps, RIR and rest of a cardio exercise alone', async () => {
    const { program, debrief } = await seed('apply-placeholders@test.dev');
    const out = await apply(debrief.id, [
      {
        exerciseName: 'Treadmill',
        summary: 'Longer',
        suggestedSets: 4,
        suggestedRepsMin: 8,
        suggestedRepsMax: 12,
        suggestedRIR: 2,
        suggestedRestSec: 120,
        suggestedDurationMin: 22,
      },
    ]);
    expect(out.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Treadmill')).toMatchObject({
      ...placeholders,
      targetDurationSec: 1320,
    });
  });

  // Issue #617: nothing of such an adjustment applies to a cardio row, so it
  // is not reported as applied, and its summary is not written as a note.
  it('skips a cardio adjustment that only suggests strength values', async () => {
    const { program, debrief } = await seed('apply-strength-only@test.dev');
    const before = await rowsOf(program.id);
    const out = await apply(debrief.id, [
      {
        exerciseName: 'Treadmill',
        summary: 'More sets',
        suggestedSets: 4,
        suggestedRepsMin: 8,
        suggestedRIR: 2,
        suggestedRestSec: 120,
      },
      { exerciseName: 'Stationary bike', summary: 'Heavier', suggestedLoad: 40 },
    ]);
    expect(out.status).toBe(200);
    expect(out.applied).toEqual([]);
    const reason =
      'Only sets, reps, RIR, rest or load were suggested, and they do not apply to a cardio exercise.';
    expect(out.skipped).toEqual([
      { exerciseName: 'Treadmill', reason },
      { exerciseName: 'Stationary bike', reason },
    ]);
    expect(await rowsOf(program.id)).toEqual(before);
  });

  it('still applies a note of its own next to strength values on a cardio row', async () => {
    const { program, debrief } = await seed('apply-strength-note@test.dev');
    const out = await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'x', suggestedSets: 4, note: 'Keep it conversational' },
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.applied?.map((a) => a.exerciseName)).toEqual(['Treadmill']);
    const row = (await rowsOf(program.id)).get('Treadmill')!;
    expect(row).toMatchObject({ ...placeholders, targetDurationSec: 1200 });
    expect(row.notes).toMatch(/^\[Coach \d{4}-\d{2}-\d{2}\] Keep it conversational\nEasy$/);
  });

  // Issue #624: a load means nothing on a cardio row, so its note never says
  // "Target: N kg"; a strength row of the same request still gets it.
  it('writes no load target into the note of a cardio row', async () => {
    const { program, debrief } = await seed('apply-cardio-load-note@test.dev');
    const out = await apply(debrief.id, [
      {
        exerciseName: 'Treadmill',
        summary: 'x',
        note: 'Keep it conversational',
        suggestedLoad: 40,
        suggestedDurationMin: 25,
      },
      { exerciseName: 'Bench', summary: 'Heavier', suggestedLoad: 80 },
    ]);
    expect(out.skipped).toEqual([]);
    expect(out.applied?.map((a) => a.exerciseName)).toEqual(['Treadmill', 'Bench']);
    const rows = await rowsOf(program.id);
    expect(rows.get('Treadmill')).toMatchObject({ targetDurationSec: 1500 });
    expect(rows.get('Treadmill')!.notes).toMatch(
      /^\[Coach \d{4}-\d{2}-\d{2}\] Keep it conversational\nEasy$/,
    );
    expect(rows.get('Bench')!.notes).toMatch(/^\[Coach \d{4}-\d{2}-\d{2}\] Heavier · Target: 80 kg$/);
  });

  it('applies the valid adjustments of a request next to one it skips', async () => {
    const { program, debrief } = await seed('apply-mixed@test.dev');
    const out = await apply(debrief.id, [
      { exerciseName: 'Bench', summary: 'One more set', suggestedSets: 5 },
      // No duration on this row: a level alone cannot stand.
      { exerciseName: 'Stationary bike', summary: 'Level 6', suggestedResistanceLevel: 6 },
      { exerciseName: 'Treadmill', summary: 'Longer', suggestedDurationMin: 25 },
      { exerciseName: 'Gone', summary: 'x', suggestedSets: 3 },
    ]);
    expect(out.status).toBe(200);
    expect(out.applied?.map((a) => a.exerciseName)).toEqual(['Bench', 'Treadmill']);
    expect(out.skipped).toEqual([
      {
        exerciseName: 'Stationary bike',
        reason: 'Invalid cardio target: A cardio target needs a duration.',
      },
      { exerciseName: 'Gone', reason: 'Exercise not found in the active program.' },
    ]);
    const rows = await rowsOf(program.id);
    expect(rows.get('Bench')).toMatchObject({ targetSets: 5 });
    expect(rows.get('Treadmill')).toMatchObject({ targetDurationSec: 1500, targetSpeedKmh: 9 });
    expect(rows.get('Stationary bike')).toMatchObject({ ...NO_TARGET, notes: null });
  });

  // The same exercise in two workouts is one adjustment: both rows or neither.
  it('changes no row of an exercise when one of its rows would break a rule', async () => {
    const { program, debrief } = await seed('apply-duplicate@test.dev');
    const treadmill = await db.exercise.findFirstOrThrow({
      where: { userId: program.userId, name: 'Treadmill' },
    });
    const dayB = await db.workout.create({
      data: { programId: program.id, name: 'Day B', order: 2 },
    });
    // The second Treadmill row has no target yet.
    const second = await db.programExercise.create({
      data: { workoutId: dayB.id, exerciseId: treadmill.id, order: 1, ...placeholders },
    });
    const first = await db.programExercise.findFirstOrThrow({
      where: { exerciseId: treadmill.id, id: { not: second.id } },
    });
    const snapshot = () =>
      db.programExercise.findMany({
        where: { exerciseId: treadmill.id },
        orderBy: { id: 'asc' },
        select: { id: true, notes: true, ...CARDIO_COLUMNS },
      });
    const before = await snapshot();

    // Fine on the first row (it has a duration), refused on the second.
    const refused = await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'Faster', suggestedSpeedKmh: 10 },
    ]);
    expect(refused.applied).toEqual([]);
    expect(refused.skipped).toEqual([
      { exerciseName: 'Treadmill', reason: 'Invalid cardio target: A cardio target needs a duration.' },
    ]);
    expect(await snapshot()).toEqual(before);

    // With a duration the adjustment stands on both rows, and both are written.
    const accepted = await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'Faster', suggestedDurationMin: 15, suggestedSpeedKmh: 10 },
    ]);
    expect(accepted.skipped).toEqual([]);
    const after = new Map((await snapshot()).map((row) => [row.id, row]));
    expect(after.get(first.id)).toMatchObject({
      targetDurationSec: 900,
      targetSpeedKmh: 10,
      targetHrMin: 130,
      targetHrMax: 150,
    });
    expect(after.get(second.id)).toMatchObject({
      ...NO_TARGET,
      targetDurationSec: 900,
      targetSpeedKmh: 10,
    });
  });

  // Clearing is explicit: a field sent as null clears the value, an absent
  // one leaves it unchanged.
  it('clears a value sent as null and keeps the ones not sent', async () => {
    const { program, debrief } = await seed('apply-clear@test.dev');
    const out = await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'No fixed speed', suggestedSpeedKmh: null },
    ]);
    expect(out.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Treadmill')).toMatchObject({
      targetDurationSec: 1200,
      targetSpeedKmh: null,
      targetHrMin: 130,
      targetHrMax: 150,
    });

    // The two heart rate bounds are cleared together, another value set.
    await apply(debrief.id, [
      {
        exerciseName: 'Treadmill',
        summary: 'By feel',
        suggestedHrMinBpm: null,
        suggestedHrMaxBpm: null,
        suggestedRpe: 5,
      },
    ]);
    expect((await rowsOf(program.id)).get('Treadmill')).toMatchObject({
      ...NO_TARGET,
      targetDurationSec: 1200,
      targetRpe: 5,
    });
  });

  it('clears the whole target with the duration, as the editor does', async () => {
    const { program, debrief } = await seed('apply-clear-all@test.dev');
    const out = await apply(debrief.id, [
      { exerciseName: 'Treadmill', summary: 'No plan', suggestedDurationMin: null },
    ]);
    expect(out.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Treadmill')).toMatchObject(NO_TARGET);
  });

  it.each([
    ['one heart rate bound without the other', { suggestedHrMinBpm: null }, 'A heart rate target needs both bounds'],
    [
      'the duration while setting a distance',
      { suggestedDurationMin: null, suggestedDistanceKm: 5 },
      'A cardio target needs a duration',
    ],
  ])('skips a request to clear %s', async (_label, patch, message) => {
    const { program, debrief } = await seed('apply-clear-rule@test.dev');
    const before = await rowsOf(program.id);
    const out = await apply(debrief.id, [{ exerciseName: 'Treadmill', summary: 'x', ...patch }]);
    expect(out.applied).toEqual([]);
    expect(out.skipped).toEqual([
      { exerciseName: 'Treadmill', reason: `Invalid cardio target: ${message}.` },
    ]);
    expect(await rowsOf(program.id)).toEqual(before);
  });

  it('clears nothing on a strength exercise', async () => {
    const { program, debrief } = await seed('apply-clear-strength@test.dev');
    const before = (await rowsOf(program.id)).get('Bench');
    const out = await apply(debrief.id, [
      { exerciseName: 'Bench', summary: 'x', suggestedDurationMin: null, suggestedRpe: null },
    ]);
    expect(out.skipped).toEqual([]);
    expect((await rowsOf(program.id)).get('Bench')).toMatchObject({
      ...NO_TARGET,
      targetSets: before!.targetSets,
      targetRepsMin: before!.targetRepsMin,
    });
  });

  it("does not reach another user's program", async () => {
    const { program } = await seed('apply-owner@test.dev');
    const before = await rowsOf(program.id);
    const stranger = await seed('apply-stranger@test.dev');
    // The stranger applies to their own debrief: only their own rows move.
    const out = await apply(stranger.debrief.id, [
      { exerciseName: 'Treadmill', summary: 'x', suggestedDurationMin: 40 },
    ]);
    expect(out.skipped).toEqual([]);
    expect(await rowsOf(program.id)).toEqual(before);
    expect((await rowsOf(stranger.program.id)).get('Treadmill')?.targetDurationSec).toBe(2400);
  });
});
