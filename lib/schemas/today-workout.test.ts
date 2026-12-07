import { describe, it, expect } from 'vitest';
import {
  TODAY_FOCUS_MUSCLES,
  TODAY_FOCUS_VALUES,
  TODAY_MAX_EXERCISES,
  TODAY_MINUTES_MAX,
  TODAY_MINUTES_MIN,
  TODAY_MINUTES_OPTIONS,
  TODAY_DEFAULT_MINUTES,
  parseTodayWorkout,
  restrictToAllowedExercises,
  todayWorkoutRequestSchema,
  withCatalogSpelling,
  type TodayWorkout,
} from './today-workout';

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
    ['an absurd set count', { exercises: [exercise({ targetSets: 999 })] }],
    ['zero sets', { exercises: [exercise({ targetSets: 0 })] }],
    ['a negative rest', { exercises: [exercise({ restSec: -5 })] }],
    ['an unknown muscle group', { exercises: [exercise({ muscleGroup: 'WINGS' })] }],
    ['an unknown category', { exercises: [exercise({ category: 'DROP TABLE' })] }],
    ['a rep range written backwards', { exercises: [exercise({ targetRepsMin: 12, targetRepsMax: 8 })] }],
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
