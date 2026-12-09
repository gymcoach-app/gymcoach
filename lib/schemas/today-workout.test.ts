import { describe, it, expect } from 'vitest';
import {
  TODAY_FOCUS_MUSCLES,
  TODAY_FOCUS_VALUES,
  TODAY_MAX_EXERCISES,
  TODAY_MINUTES_MAX,
  TODAY_MINUTES_MIN,
  TODAY_MINUTES_OPTIONS,
  TODAY_DEFAULT_MINUTES,
  TODAY_CARDIO_RPE_MAX,
  TODAY_CARDIO_RPE_MIN,
  parseTodayWorkout,
  restrictToAllowedExercises,
  todayCardioLimits,
  todayCatalog,
  todayDraftAdjustments,
  todayWorkoutRequestSchema,
  withCatalogSpelling,
  type TodayWorkout,
} from './today-workout';
import {
  GENERATED_INCLINE_PCT_MAX,
  GENERATED_INCLINE_PCT_MIN,
  GENERATED_SPEED_KMH_CAP,
} from './cardio-target';

function exercise(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Barbell bench press',
    muscleGroup: 'CHEST',
    category: 'COMPOUND',
    equipmentType: 'BARBELL',
    targetSets: 3,
    targetRepsMin: 6,
    targetRepsMax: 10,
    targetRIR: 2,
    restSec: 120,
    ...overrides,
  };
}

function answer(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({ name: 'Push - 45 min', exercises: [exercise()], ...overrides });
}

describe('todayWorkoutRequestSchema (issue #539)', () => {
  it('accepts minutes alone, and with a gym and a focus', () => {
    expect(todayWorkoutRequestSchema.parse({ minutes: 45 })).toEqual({ minutes: 45 });
    expect(
      todayWorkoutRequestSchema.parse({ minutes: 20, gymId: ' gym_1 ', focus: 'PULL' }),
    ).toEqual({ minutes: 20, gymId: 'gym_1', focus: 'PULL' });
    expect(todayWorkoutRequestSchema.parse({ minutes: 60, gymId: null, focus: null })).toEqual({
      minutes: 60,
      gymId: null,
      focus: null,
    });
  });

  it('refuses minutes that are missing, fractional, a string or out of range', () => {
    for (const minutes of [undefined, 45.5, '45', TODAY_MINUTES_MIN - 1, TODAY_MINUTES_MAX + 1]) {
      expect(todayWorkoutRequestSchema.safeParse({ minutes }).success).toBe(false);
    }
    expect(todayWorkoutRequestSchema.safeParse({ minutes: TODAY_MINUTES_MIN }).success).toBe(true);
    expect(todayWorkoutRequestSchema.safeParse({ minutes: TODAY_MINUTES_MAX }).success).toBe(true);
  });

  it('refuses an unknown focus, an empty gym id and an oversized gym id', () => {
    expect(todayWorkoutRequestSchema.safeParse({ minutes: 45, focus: 'ARMS' }).success).toBe(false);
    expect(todayWorkoutRequestSchema.safeParse({ minutes: 45, gymId: '  ' }).success).toBe(false);
    expect(
      todayWorkoutRequestSchema.safeParse({ minutes: 45, gymId: 'x'.repeat(65) }).success,
    ).toBe(false);
  });

  it('offers session lengths the schema accepts, the default among them', () => {
    for (const minutes of TODAY_MINUTES_OPTIONS) {
      expect(todayWorkoutRequestSchema.safeParse({ minutes }).success).toBe(true);
    }
    expect(TODAY_MINUTES_OPTIONS).toContain(TODAY_DEFAULT_MINUTES);
  });

  it('maps every focus to at least one muscle group', () => {
    for (const focus of TODAY_FOCUS_VALUES) {
      expect(TODAY_FOCUS_MUSCLES[focus].length).toBeGreaterThan(0);
    }
  });
});

describe('parseTodayWorkout', () => {
  it('accepts a valid workout, bare or inside a code fence with prose around', () => {
    const bare = parseTodayWorkout(answer());
    expect(bare.ok).toBe(true);
    const fenced = parseTodayWorkout(`Here you go:\n\`\`\`json\n${answer()}\n\`\`\`\nEnjoy.`);
    expect(fenced).toEqual(bare);
  });

  it('keeps only the contract fields', () => {
    const parsed = parseTodayWorkout(
      answer({
        dayOfWeek: 3,
        userId: 'someone-else',
        programId: 'p_1',
        isActive: true,
        exercises: [exercise({ id: 'ex_1', userId: 'someone-else', weight: 500 })],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(Object.keys(parsed.workout).sort()).toEqual(['exercises', 'name']);
    expect(parsed.workout.exercises[0]).not.toHaveProperty('id');
    expect(parsed.workout.exercises[0]).not.toHaveProperty('userId');
    expect(parsed.workout.exercises[0]).not.toHaveProperty('weight');
  });

  it('reports text without JSON and JSON that does not parse', () => {
    expect(parseTodayWorkout('I cannot help with that.')).toMatchObject({
      ok: false,
      rule: 'no_json',
    });
    expect(parseTodayWorkout('{ "name": "x", "exercises": [ }')).toMatchObject({
      ok: false,
      rule: 'invalid_json',
    });
  });

  it.each([
    ['no exercise', { exercises: [] }],
    [
      'more exercises than a session holds',
      { exercises: Array.from({ length: TODAY_MAX_EXERCISES + 1 }, () => exercise()) },
    ],
    // No safe repair: raising these would add volume or intensity.
    ['zero sets', { exercises: [exercise({ targetSets: 0 })] }],
    ['negative sets', { exercises: [exercise({ targetSets: -3 })] }],
    ['zero reps', { exercises: [exercise({ targetRepsMin: 0, targetRepsMax: 0 })] }],
    ['reps in reserve above the scale', { exercises: [exercise({ targetRIR: 9 })] }],
    [
      'a backwards rep range holding an invalid count',
      { exercises: [exercise({ targetRepsMin: 60, targetRepsMax: 8 })] },
    ],
    ['a set count that is not a number', { exercises: [exercise({ targetSets: null })] }],
    ['an unknown muscle group', { exercises: [exercise({ muscleGroup: 'WINGS' })] }],
    ['an unknown category', { exercises: [exercise({ category: 'DROP TABLE' })] }],
    ['a number sent as text', { exercises: [exercise({ targetSets: '3' })] }],
    ['an oversized exercise name', { exercises: [exercise({ name: 'x'.repeat(121) })] }],
    ['an empty exercise name', { exercises: [exercise({ name: '   ' })] }],
    ['an oversized note', { exercises: [exercise({ notes: 'x'.repeat(501) })] }],
    ['an oversized session name', { name: 'x'.repeat(121) }],
    ['a missing session name', { name: undefined }],
    ['exercises that are not a list', { exercises: { 0: exercise() } }],
  ])('refuses %s', (_label, overrides) => {
    const parsed = parseTodayWorkout(answer(overrides));
    expect(parsed).toMatchObject({ ok: false, rule: 'invalid' });
    if (!parsed.ok) expect(parsed.issue).toBeDefined();
  });

  // Same bounded repair as program generation (issues #601, #605): a value a
  // local model got slightly wrong does not cost the whole session, and a
  // repair never asks more of the lifter than the model did.
  it('repairs out-of-range prescription values toward less load and lists them', () => {
    const parsed = parseTodayWorkout(
      answer({
        exercises: [
          exercise({ targetSets: 25, restSec: 0 }),
          exercise({ name: 'Leg extension', targetRepsMin: 12, targetRepsMax: 8, restSec: 900 }),
          exercise({ name: 'EZ-bar curl', targetSets: 3.7, targetRIR: -1 }),
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const [first, second, third] = parsed.workout.exercises;
    // Fewer sets, more rest.
    expect(first).toMatchObject({ targetSets: 20, restSec: 15 });
    // The reversed range is swapped, both numbers being ones the model wrote;
    // rest above ten minutes is capped at ten.
    expect(second).toMatchObject({ targetRepsMin: 8, targetRepsMax: 12, restSec: 600 });
    // A fractional set count is rounded down; a negative RIR becomes 0, the
    // nearest valid value, which is more reps in reserve than asked.
    expect(third).toMatchObject({ targetSets: 3, targetRIR: 0 });
    expect(parsed.adjustments).toEqual([
      { exerciseIndex: 0, field: 'targetSets', received: 25, used: 20 },
      { exerciseIndex: 0, field: 'restSec', received: 0, used: 15 },
      { exerciseIndex: 1, field: 'restSec', received: 900, used: 600 },
      { exerciseIndex: 1, field: 'targetRepsMin', received: 12, used: 8 },
      { exerciseIndex: 1, field: 'targetRepsMax', received: 8, used: 12 },
      { exerciseIndex: 2, field: 'targetSets', received: 3.7, used: 3 },
      { exerciseIndex: 2, field: 'targetRIR', received: -1, used: 0 },
    ]);
  });

  it('never repairs a value upward in volume or intensity', () => {
    const parsed = parseTodayWorkout(
      answer({ exercises: [exercise({ targetSets: 25, targetRepsMin: 80, targetRepsMax: 90 })] }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const repaired = parsed.workout.exercises[0]!;
    expect(repaired.targetSets).toBeLessThanOrEqual(25);
    expect(repaired.targetRepsMin).toBeLessThanOrEqual(80);
    expect(repaired.targetRepsMax).toBeLessThanOrEqual(90);
  });

  // Issue #558, slice 4: a cardio exercise of the session is prescribed by a
  // duration and what goes with it, with the same bounded repair.
  it('takes a cardio exercise written in cardio terms, and repairs it the same way', () => {
    const parsed = parseTodayWorkout(
      answer({
        exercises: [
          exercise(),
          {
            name: 'Rowing machine',
            muscleGroup: 'OTHER',
            category: 'CARDIO',
            equipmentType: 'CARDIO',
            targetSets: 1,
            targetDurationMin: 10,
            targetResistanceLevel: 5,
            targetRpe: 12,
            targetDistanceKm: 0,
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workout.exercises[1]).toMatchObject({
      targetSets: 1,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 60,
      targetDurationMin: 10,
      targetResistanceLevel: 5,
      // Out of range on either side: removed, never moved to a bound.
      targetRpe: null,
      targetDistanceKm: null,
    });
    expect(parsed.adjustments).toEqual([
      { exerciseIndex: 1, field: 'targetDistanceKm', received: 0, used: null },
      { exerciseIndex: 1, field: 'targetRpe', received: 12, used: null },
    ]);
  });

  // The prompt never asks for a heart rate target here (the model does not
  // know the user's maximum heart rate) and this path saves without a review:
  // the rule is held in code, not only in the prompt.
  it('removes a heart rate target, even a valid one, and reports it', () => {
    const parsed = parseTodayWorkout(
      answer({
        exercises: [
          {
            name: 'Rowing machine',
            muscleGroup: 'OTHER',
            category: 'CARDIO',
            equipmentType: 'CARDIO',
            targetSets: 1,
            targetDurationMin: 10,
            targetRpe: 5,
            targetHrMinBpm: 130,
            targetHrMaxBpm: 150,
          },
        ],
      }),
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.workout.exercises[0]).toMatchObject({
      targetDurationMin: 10,
      targetRpe: 5,
      targetHrMinBpm: null,
      targetHrMaxBpm: null,
    });
    expect(parsed.adjustments).toEqual([
      { exerciseIndex: 0, field: 'targetHrMinBpm', received: 130, used: null },
      { exerciseIndex: 0, field: 'targetHrMaxBpm', received: 150, used: null },
    ]);
  });

  // The catalog decides what is cardio: a strength exercise the model
  // labelled CARDIO is never saved with the cardio placeholders.
  describe('with the user catalog', () => {
    const catalog = todayCatalog([
      { name: 'Deadlift', category: 'COMPOUND', equipmentType: 'BARBELL' },
      { name: 'Rowing machine', category: 'CARDIO', equipmentType: 'CARDIO' },
    ]);
    const mislabelled = {
      name: 'deadlift',
      muscleGroup: 'HAMSTRINGS',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 3,
      targetDurationMin: 10,
    };

    it('keeps the strength plan the model wrote for it and removes the cardio one', () => {
      const parsed = parseTodayWorkout(
        answer({
          exercises: [
            { ...mislabelled, targetRepsMin: 3, targetRepsMax: 5, targetRIR: 2, restSec: 180 },
          ],
        }),
        catalog,
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      const saved = parsed.workout.exercises[0]!;
      // Matched without case, like the save; the catalog's category wins.
      expect(saved).toMatchObject({
        category: 'COMPOUND',
        equipmentType: 'BARBELL',
        targetSets: 3,
        targetRepsMin: 3,
        targetRepsMax: 5,
        targetRIR: 2,
        restSec: 180,
      });
      expect(saved.targetDurationMin).toBeUndefined();
      expect(parsed.adjustments).toEqual([
        { exerciseIndex: 0, field: 'targetDurationMin', received: 10, used: null },
      ]);
    });

    it('refuses the session rather than save it as 3 x 1 rep at RIR 0', () => {
      const parsed = parseTodayWorkout(answer({ exercises: [mislabelled] }), catalog);
      expect(parsed.ok).toBe(false);
      if (parsed.ok) return;
      expect(parsed.rule).toBe('invalid');
      expect(parsed.error).toContain('exercises.0.targetRepsMin');
    });

    it('still takes a catalog cardio exercise in cardio terms', () => {
      const parsed = parseTodayWorkout(
        answer({
          exercises: [
            {
              name: 'rowing machine',
              muscleGroup: 'OTHER',
              category: 'COMPOUND',
              targetSets: 1,
              targetDurationMin: 10,
            },
          ],
        }),
        catalog,
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.workout.exercises[0]).toMatchObject({
        category: 'CARDIO',
        targetRepsMin: 1,
        targetRIR: 0,
        targetDurationMin: 10,
      });
    });
  });

  // Issue #617: this path saves without a review, so the cardio is held in
  // code to what the prompt asks of it once the session length is known.
  describe('with the session length', () => {
    const rower = (patch: Record<string, unknown>) => ({
      name: 'Rowing machine',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 1,
      targetDurationMin: 10,
      ...patch,
    });

    it('removes an effort, a speed or an incline the prompt does not allow', () => {
      const parsed = parseTodayWorkout(
        answer({
          exercises: [
            exercise(),
            rower({
              targetRpe: TODAY_CARDIO_RPE_MAX + 4,
              targetSpeedKmh: 40,
              targetInclinePct: 40,
            }),
          ],
        }),
        undefined,
        30,
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.workout.exercises[1]).toMatchObject({
        targetDurationMin: 10,
        targetRpe: null,
        targetSpeedKmh: null,
        targetInclinePct: null,
      });
      expect(parsed.adjustments).toEqual([
        { exerciseIndex: 1, field: 'targetRpe', received: 10, used: null },
        { exerciseIndex: 1, field: 'targetSpeedKmh', received: 40, used: null },
        { exerciseIndex: 1, field: 'targetInclinePct', received: 40, used: null },
      ]);
    });

    it('keeps an effort, speed and incline within the rules', () => {
      const patch = {
        targetRpe: TODAY_CARDIO_RPE_MIN,
        targetSpeedKmh: GENERATED_SPEED_KMH_CAP,
        targetInclinePct: GENERATED_INCLINE_PCT_MAX,
      };
      const parsed = parseTodayWorkout(answer({ exercises: [rower(patch)] }), undefined, 30);
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.workout.exercises[0]).toMatchObject(patch);
      expect(parsed.adjustments).toEqual([]);
    });

    it('removes a cardio bout that does not fit in the session, with what goes with it', () => {
      const parsed = parseTodayWorkout(
        answer({ exercises: [rower({ targetDurationMin: 300, targetRpe: 5 })] }),
        undefined,
        30,
      );
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) return;
      expect(parsed.workout.exercises[0]).toMatchObject({
        targetDurationMin: null,
        targetRpe: null,
      });
      expect(parsed.adjustments).toEqual([
        { exerciseIndex: 0, field: 'targetDurationMin', received: 300, used: null },
        { exerciseIndex: 0, field: 'targetRpe', received: 5, used: null },
      ]);
    });

    it('builds its limits from the session length', () => {
      expect(todayCardioLimits(45)).toEqual({
        rpeMin: 3,
        rpeMax: 6,
        speedKmhMax: GENERATED_SPEED_KMH_CAP,
        inclinePctMin: GENERATED_INCLINE_PCT_MIN,
        inclinePctMax: GENERATED_INCLINE_PCT_MAX,
        totalDurationMin: 45,
      });
    });
  });

  it('reports no adjustment for a workout that needed none', () => {
    const parsed = parseTodayWorkout(answer());
    expect(parsed.ok && parsed.adjustments).toEqual([]);
  });

  it('refuses a whole program in place of one session', () => {
    const program = JSON.stringify({
      name: 'PPL',
      phase: 'Hypertrophy',
      workouts: [{ name: 'Push', exercises: [exercise()] }],
    });
    expect(parseTodayWorkout(program)).toMatchObject({ ok: false, rule: 'invalid' });
  });

  it('refuses a JSON array or a scalar', () => {
    expect(parseTodayWorkout('[1, 2, 3]').ok).toBe(false);
    expect(parseTodayWorkout('"just text"').ok).toBe(false);
  });
});

// Issue #611: Start runs the draft step's repair again on the workout the
// client sends back.
describe('todayDraftAdjustments', () => {
  const catalog = todayCatalog([
    { name: 'Barbell bench press', category: 'COMPOUND', equipmentType: 'BARBELL' },
    { name: 'Rowing machine', category: 'CARDIO', equipmentType: 'CARDIO' },
  ]);
  const rower = (patch: Record<string, unknown>) => ({
    name: 'Rowing machine',
    muscleGroup: 'OTHER',
    category: 'CARDIO',
    equipmentType: 'CARDIO',
    targetSets: 1,
    targetDurationMin: 10,
    ...patch,
  });

  it('changes nothing in a draft, even one the repair step changed', () => {
    const parsed = parseTodayWorkout(
      answer({
        exercises: [
          exercise({ targetSets: 25, restSec: 5 }),
          rower({ targetRpe: 9, targetSpeedKmh: 40, targetHrMinBpm: 120 }),
          rower({ targetDurationMin: 300, targetRpe: 5 }),
        ],
      }),
      catalog,
      30,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.adjustments).not.toEqual([]);
    expect(todayDraftAdjustments(parsed.workout, catalog, 30)).toEqual([]);
  });

  it('reports what a draft of that length could not hold', () => {
    const parsed = parseTodayWorkout(
      answer({ exercises: [exercise(), rower({ targetRpe: 5 })] }),
      catalog,
      30,
    );
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const [bench, row] = parsed.workout.exercises;
    const sent = (patch: Record<string, unknown>): TodayWorkout => ({
      ...parsed.workout,
      exercises: [bench!, { ...row!, ...patch }],
    });
    expect(todayDraftAdjustments(sent({}), catalog, 30)).toEqual([]);
    expect(todayDraftAdjustments(sent({ targetRpe: 9 }), catalog, 30)).toEqual([
      { exerciseIndex: 1, field: 'targetRpe', received: 9, used: null },
    ]);
    // The same 10 minutes do not fit in a shorter session.
    expect(todayDraftAdjustments(sent({ targetSets: 4 }), catalog, 30)).toEqual([
      { exerciseIndex: 1, field: 'targetDurationMin', received: 10, used: null },
      { exerciseIndex: 1, field: 'targetRpe', received: 5, used: null },
    ]);
  });
});

describe('restrictToAllowedExercises', () => {
  const workout: TodayWorkout = {
    name: 'Hotel gym',
    exercises: [
      exercise({ name: '  barbell BENCH press ' }),
      exercise({ name: 'Leg extension', muscleGroup: 'QUADS', category: 'ISOLATION' }),
    ] as TodayWorkout['exercises'],
  };

  it('keeps a workout whose exercises are all allowed, with the catalog spelling', () => {
    const checked = restrictToAllowedExercises(workout, [
      { name: 'Barbell bench press' },
      { name: 'Leg extension' },
      { name: 'EZ-bar curl' },
    ]);
    expect(checked.ok).toBe(true);
    if (!checked.ok) return;
    expect(checked.workout.exercises.map((e) => e.name)).toEqual([
      'Barbell bench press',
      'Leg extension',
    ]);
    expect(checked.workout.name).toBe('Hotel gym');
  });

  it('refuses the whole workout at the first exercise that is not allowed', () => {
    expect(restrictToAllowedExercises(workout, [{ name: 'Barbell bench press' }])).toEqual({
      ok: false,
      exerciseIndex: 1,
    });
    expect(restrictToAllowedExercises(workout, [])).toEqual({ ok: false, exerciseIndex: 0 });
  });

  it('prefers the exact name when the catalog holds two spellings', () => {
    const exact: TodayWorkout = {
      name: 'x',
      exercises: [exercise({ name: 'bench' })] as TodayWorkout['exercises'],
    };
    const checked = restrictToAllowedExercises(exact, [{ name: 'Bench' }, { name: 'bench' }]);
    expect(checked.ok && checked.workout.exercises[0]?.name).toBe('bench');
  });
});

describe('withCatalogSpelling', () => {
  it('takes the catalog spelling of a known exercise and keeps an unknown one', () => {
    const workout: TodayWorkout = {
      name: 'Anywhere',
      exercises: [
        exercise({ name: 'barbell BENCH press' }),
        exercise({ name: 'Landmine press' }),
      ] as TodayWorkout['exercises'],
    };
    const result = withCatalogSpelling(workout, [{ name: 'Barbell bench press' }]);
    expect(result.exercises.map((e) => e.name)).toEqual(['Barbell bench press', 'Landmine press']);
  });
});
