import { describe, it, expect } from 'vitest';
import {
  CARDIO_DISTANCE_KM_MAX,
  CARDIO_DURATION_MIN_MAX,
  GENERATED_DISTANCE_KM_CAP,
  GENERATED_DURATION_MIN_CAP,
} from './cardio-target';
import {
  NORMALIZED_CARDIO_FIELDS,
  NORMALIZED_EXERCISE_FIELDS,
  catalogLookup,
  catalogNameLookup,
  looseExerciseKey,
  normalizeGeneratedProgram,
  type CardioLimits,
  repairValue,
} from './program-generation-normalize';
import { generatedExerciseSchema, parseGeneratedProgram } from './program-generation';

// Issue #601: bounded repair of AI-generated programs before strict validation.

const exercise = {
  name: 'Barbell bench press',
  muscleGroup: 'CHEST',
  category: 'COMPOUND',
  targetSets: 4,
  targetRepsMin: 6,
  targetRepsMax: 10,
  targetRIR: 2,
  restSec: 120,
  fatigueRate: 0.75,
  loadAdjustmentPct: 2.5,
};

function programWith(patch: Record<string, unknown>) {
  return {
    name: 'Upper / Lower',
    phase: 'Hypertrophy',
    workouts: [
      { name: 'Upper', exercises: [{ ...exercise }] },
      { name: 'Lower', exercises: [{ ...exercise, name: 'Squat' }, { ...exercise, ...patch }] },
    ],
  };
}

function parse(patch: Record<string, unknown>) {
  return parseGeneratedProgram(JSON.stringify(programWith(patch)));
}

const PATH = 'workouts.1.exercises.1';

describe('normalizeGeneratedProgram: values moved to the nearest bound', () => {
  it.each([
    // [field, received, used]
    ['restSec', 0, 15],
    ['restSec', -30, 15],
    ['restSec', 900, 600],
    ['restSec', 90.4, 91],
    ['targetSets', 25, 20],
    ['targetSets', 3.7, 3],
    ['targetRepsMax', 60, 50],
    ['targetRepsMax', 10.9, 10],
    ['targetRepsMin', 5.5, 5],
    ['targetRIR', -1, 0],
    ['targetRIR', 1.5, 2],
    ['fatigueRate', 3, 2],
    ['fatigueRate', 0.1, 0.25],
    ['loadAdjustmentPct', 0, 1],
    ['loadAdjustmentPct', 8, 5],
  ] as const)('%s %s becomes %s and is reported', (field, received, used) => {
    const r = parse({ [field]: received });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.program.workouts[1]!.exercises[1]![field]).toBe(used);
    expect(r.adjustments).toEqual([
      {
        path: `${PATH}.${field}`,
        workoutIndex: 1,
        exerciseIndex: 1,
        field,
        received,
        used,
      },
    ]);
  });

  it('reports nothing and changes nothing on a valid program', () => {
    const raw = programWith({});
    const { value, adjustments } = normalizeGeneratedProgram(raw);
    expect(adjustments).toEqual([]);
    expect(value).toEqual(raw);
  });

  it('does not mutate its input', () => {
    const raw = programWith({ restSec: 0 });
    normalizeGeneratedProgram(raw);
    expect(raw.workouts[1]!.exercises[1]!.restSec).toBe(0);
  });

  it('does not swap a rep range whose values are not both valid', () => {
    const r = parse({ targetRepsMin: 6, targetRepsMax: 0 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toContain(`${PATH}.targetRepsMax`);
    expect(normalizeGeneratedProgram(programWith({ targetRepsMax: 0 })).adjustments).toEqual([]);
  });

  it('lists every adjustment of a program with several', () => {
    const raw = programWith({ restSec: 0, targetSets: 30 });
    raw.workouts[0]!.exercises[0]!.targetRIR = -2;
    const { adjustments } = normalizeGeneratedProgram(raw);
    expect(adjustments.map((a) => [a.path, a.received, a.used])).toEqual([
      ['workouts.0.exercises.0.targetRIR', -2, 0],
      [`${PATH}.targetSets`, 30, 20],
      [`${PATH}.restSec`, 0, 15],
    ]);
  });

  it('does not swap a backward range that needed a repair: the top would rise', () => {
    // min 60 / max 8 would become 8-50 after the clamp and swap, raising the
    // top of the range from 8 to 50: it is left for the schema to reject.
    const r = parse({ targetRepsMin: 60, targetRepsMax: 8 });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toEqual([`${PATH}.targetRepsMax`]);
    expect(r.issues[0]!.message).toBe('targetRepsMax must be >= targetRepsMin');
  });

  it('every repaired value passes the strict exercise schema', () => {
    const extremes = [-1000, -1, 0, 0.3, 1.5, 7.2, 99.9, 1e6];
    for (const field of NORMALIZED_EXERCISE_FIELDS) {
      for (const value of extremes) {
        const used = repairValue(field, value);
        if (used === null) continue;
        // Reps fields are checked as a one-value range so the min <= max rule
        // does not hide the bound being tested.
        const reps = field === 'targetRepsMin' || field === 'targetRepsMax';
        const candidate = reps
          ? { ...exercise, targetRepsMin: used, targetRepsMax: used }
          : { ...exercise, [field]: used };
        const ok = generatedExerciseSchema.safeParse(candidate).success;
        expect({ field, value, used, ok }).toEqual({ field, value, used, ok: true });
      }
    }
  });
});

// The rule in the header of program-generation-normalize.ts: a repair never
// asks more of the athlete than the model did.
describe('normalizeGeneratedProgram: never raises load or volume', () => {
  it.each([
    ['targetSets', 0],
    ['targetSets', -2],
    ['targetSets', 0.5],
    ['targetRepsMin', 0],
    ['targetRepsMax', 0],
    ['targetRIR', 6],
    ['targetRIR', 5.2],
  ] as const)('%s %s is not repaired and still fails validation', (field, received) => {
    expect(repairValue(field, received)).toBeNull();
    const r = parse({ [field]: received });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toContain(`${PATH}.${field}`);
  });

  it('rounds sets and reps down and RIR and rest up', () => {
    expect(repairValue('targetSets', 4.9)).toBe(4);
    expect(repairValue('targetRepsMin', 8.9)).toBe(8);
    expect(repairValue('targetRepsMax', 12.1)).toBe(12);
    expect(repairValue('targetRIR', 0.1)).toBe(1);
    expect(repairValue('restSec', 59.1)).toBe(60);
  });

  it('never returns more sets or reps, or less RIR, than received', () => {
    const samples = [-5, 0, 0.4, 1, 2.5, 4.99, 5, 5.01, 20.5, 49.5, 50, 51, 200];
    for (const value of samples) {
      for (const field of ['targetSets', 'targetRepsMin', 'targetRepsMax'] as const) {
        const used = repairValue(field, value);
        if (used !== null) expect(used).toBeLessThanOrEqual(value);
      }
      const rir = repairValue('targetRIR', value);
      if (rir !== null) expect(rir).toBeGreaterThanOrEqual(value);
    }
  });

  it('never sets a rep range above the largest rep count received, swap included', () => {
    const samples = [-5, 0, 0.4, 1, 2.5, 8, 12, 49.5, 50, 51, 60, 200];
    for (const min of samples) {
      for (const max of samples) {
        const { value } = normalizeGeneratedProgram(
          programWith({ targetRepsMin: min, targetRepsMax: max }),
        );
        const out = (value as ReturnType<typeof programWith>).workouts[1]!.exercises[1]!;
        const top = Math.max(min, max);
        expect({ min, max, used: out.targetRepsMin }).toEqual({
          min,
          max,
          used: Math.min(out.targetRepsMin, top),
        });
        expect({ min, max, used: out.targetRepsMax }).toEqual({
          min,
          max,
          used: Math.min(out.targetRepsMax, top),
        });
        // The upper end never rises above what the model wrote for it,
        // unless it is a straight swap of two valid counts the model wrote.
        const swapped = out.targetRepsMax !== max && out.targetRepsMax === min;
        if (!swapped) expect(out.targetRepsMax).toBeLessThanOrEqual(max);
      }
    }
  });
});

describe('normalizeGeneratedProgram: meaning-changing errors stay errors', () => {
  it.each([
    ['a numeric string', { restSec: '90' }, 'restSec'],
    ['a null value', { targetSets: null }, 'targetSets'],
    ['a missing required field', { targetRIR: undefined }, 'targetRIR'],
    ['an unknown muscle group', { muscleGroup: 'WINGS' }, 'muscleGroup'],
    ['an unknown category', { category: 'YOGA' }, 'category'],
    ['an empty exercise name', { name: '' }, 'name'],
    ['a superset group out of range', { supersetGroup: 12 }, 'supersetGroup'],
  ])('rejects %s with its field path', (_label, patch, field) => {
    const r = parse(patch);
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toContain(`${PATH}.${field}`);
    expect(r.error).toContain(`${PATH}.${field}: `);
  });

  it('rejects an empty workout with its path', () => {
    const raw = programWith({});
    raw.workouts[0]!.exercises = [];
    const r = parseGeneratedProgram(JSON.stringify(raw));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]!.path).toBe('workouts.0.exercises');
  });

  it('rejects a day of week out of range instead of moving it', () => {
    const raw = { ...programWith({}), workouts: [{ ...programWith({}).workouts[0]!, dayOfWeek: 8 }] };
    const r = parseGeneratedProgram(JSON.stringify(raw));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues[0]!.path).toBe('workouts.0.dayOfWeek');
  });

  it('leaves a program without the expected shape untouched', () => {
    for (const raw of [null, 'text', 42, [], { workouts: 'three' }, { workouts: [null, 'x'] }]) {
      expect(normalizeGeneratedProgram(raw)).toEqual({ value: raw, adjustments: [] });
    }
  });

  it('reports only the meaning-changing error when a repair also applied', () => {
    const r = parse({ restSec: 0, muscleGroup: 'WINGS' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    // The rest value was repaired, so only the meaning-changing error is left.
    expect(r.issues.map((i) => i.path)).toEqual([`${PATH}.muscleGroup`]);
  });
});

// Issue #558, slice 4: a cardio exercise is prescribed by a duration and what
// goes with it. The same rule holds: a repair never asks more of the athlete.
describe('normalizeGeneratedProgram: cardio prescriptions', () => {
  const run = {
    name: 'Running',
    muscleGroup: 'OTHER',
    category: 'CARDIO',
    equipmentType: 'CARDIO',
    targetSets: 1,
    targetDurationMin: 20,
  };

  function parseCardio(patch: Record<string, unknown>) {
    const raw = programWith({});
    raw.workouts[1]!.exercises[1] = { ...run, ...patch } as never;
    return parseGeneratedProgram(JSON.stringify(raw));
  }

  function saved(patch: Record<string, unknown>) {
    const r = parseCardio(patch);
    if (!r.ok) throw new Error(r.error);
    return { exercise: r.program.workouts[1]!.exercises[1]!, adjustments: r.adjustments };
  }

  it('accepts a cardio exercise written without reps, RIR or rest', () => {
    const { exercise: ex, adjustments } = saved({
      targetDistanceKm: 3,
      targetSpeedKmh: 9,
      targetInclinePct: 1,
      targetRpe: 5,
    });
    expect(adjustments).toEqual([]);
    expect(ex).toMatchObject({
      targetSets: 1,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 60,
      targetDurationMin: 20,
      targetDistanceKm: 3,
      targetSpeedKmh: 9,
      targetInclinePct: 1,
      targetRpe: 5,
    });
  });

  it('does not fail on a model that still writes sets, reps and RIR for cardio', () => {
    // Reps and RIR become the placeholders of a cardio row, silently: the app
    // never shows them there. Interval sets and their rest are kept.
    const { exercise: ex, adjustments } = saved({
      targetSets: 6,
      targetRepsMin: 12,
      targetRepsMax: 8,
      targetRIR: 9,
      restSec: 90,
      targetDurationMin: 1,
    });
    expect(adjustments).toEqual([]);
    expect(ex).toMatchObject({
      targetSets: 6,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 90,
      targetDurationMin: 1,
    });
  });

  it.each([
    [{ targetRepsMin: 0, targetRepsMax: 0 }],
    [{ targetRepsMin: null, targetRepsMax: null, targetRIR: null }],
    [{ targetSets: 0 }],
    [{ targetSets: null, restSec: null }],
    [{ targetRIR: 'easy' }],
  ])('does not fail on unusable strength values next to a duration: %j', (patch) => {
    const { exercise: ex } = saved(patch);
    expect(ex).toMatchObject({
      targetSets: 1,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 60,
      targetDurationMin: 20,
    });
  });

  // Issue #617: the app never shows the rest of a cardio row, so its repair
  // is made but not reported. The sets are one logger row each: a lowered
  // set count is reported.
  it('bounds the sets and rest of cardio intervals, reporting only the sets', () => {
    const { exercise: ex, adjustments } = saved({ targetSets: 30, restSec: 0, targetDurationMin: 1 });
    expect(ex.targetSets).toBe(20);
    expect(ex.restSec).toBe(15);
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetSets', 30, 20],
    ]);
  });

  it('reports only the sets among the strength repairs of a cardio exercise whose duration was removed', () => {
    const { exercise: ex, adjustments } = saved({
      targetDurationMin: 0,
      targetSets: 25,
      targetRepsMin: 12,
      targetRepsMax: 8,
      targetRIR: 2,
      restSec: 900,
      fatigueRate: 3,
    });
    expect(ex).toMatchObject({
      targetSets: 20,
      targetRepsMin: 8,
      targetRepsMax: 12,
      restSec: 600,
      fatigueRate: 2,
      targetDurationMin: null,
    });
    // The cardio value that was removed, and the sets (one logger row each).
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetDurationMin', 0, null],
      ['targetSets', 25, 20],
    ]);
  });

  it('still reports the same repairs on a strength exercise', () => {
    const r = parse({ targetSets: 30, restSec: 0 });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetSets', 30, 20],
      ['restSec', 0, 15],
    ]);
  });

  it('treats an exercise on a cardio machine as cardio whatever its category', () => {
    const { exercise: ex } = saved({ category: 'COMPOUND' });
    expect(ex.targetDurationMin).toBe(20);
    expect(ex.targetRepsMin).toBe(1);
  });

  // The only repair of a cardio value: a fractional whole-number field is
  // rounded down. Nothing is ever moved to a bound.
  it.each([
    // [field, received, used]
    ['targetRpe', 6.8, 6],
    ['targetResistanceLevel', 6.9, 6],
  ] as const)('%s %s becomes %s and is reported', (field, received, used) => {
    const { exercise: ex, adjustments } = saved({ [field]: received });
    expect(ex[field]).toBe(used);
    expect(adjustments).toEqual([
      {
        path: `${PATH}.${field}`,
        workoutIndex: 1,
        exerciseIndex: 1,
        field,
        received,
        used,
      },
    ]);
  });

  it('rounds the bounds of a heart rate range down and keeps it when still in order', () => {
    const { exercise: ex, adjustments } = saved({ targetHrMinBpm: 139.6, targetHrMaxBpm: 150 });
    expect(ex.targetHrMinBpm).toBe(139);
    expect(ex.targetHrMaxBpm).toBe(150);
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetHrMinBpm', 139.6, 139],
    ]);
  });

  // An implausible value is not turned into the storage ceiling (250 bpm,
  // 100 km/h, a 40% incline): nobody wrote that prescription.
  it('removes a heart rate range with a bound above the window, both bounds', () => {
    const { exercise: ex, adjustments } = saved({ targetHrMinBpm: 130, targetHrMaxBpm: 300 });
    expect(ex.targetHrMinBpm).toBeNull();
    expect(ex.targetHrMaxBpm).toBeNull();
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetHrMaxBpm', 300, null],
      ['targetHrMinBpm', 130, null],
    ]);
  });

  it.each([
    // Backwards with a bound out of the window: clamping then swapping would
    // have made 180-250 out of "300 to 180".
    [{ targetHrMinBpm: 300, targetHrMaxBpm: 180 }],
    // Backwards once rounded: not the numbers the model wrote any more.
    [{ targetHrMinBpm: 150.9, targetHrMaxBpm: 149.5 }],
    [{ targetHrMinBpm: 160, targetHrMaxBpm: 150.5 }],
  ])('drops a heart rate pair that needed a repair instead of swapping it: %j', (patch) => {
    const { exercise: ex, adjustments } = saved(patch);
    expect(ex.targetHrMinBpm).toBeNull();
    expect(ex.targetHrMaxBpm).toBeNull();
    expect(ex.targetDurationMin).toBe(20);
    expect(adjustments.map((a) => [a.field, a.received, a.used]).sort()).toEqual(
      [
        ['targetHrMinBpm', patch.targetHrMinBpm, null],
        ['targetHrMaxBpm', patch.targetHrMaxBpm, null],
      ].sort(),
    );
  });

  it('removes a heart rate target, valid or not, when the caller takes none', () => {
    const raw = programWith({});
    raw.workouts[1]!.exercises[1] = {
      ...run,
      targetRpe: 5,
      targetHrMinBpm: 130,
      targetHrMaxBpm: 150,
    } as never;
    const { value, adjustments } = normalizeGeneratedProgram(raw, { heartRate: false });
    const ex = (value as typeof raw).workouts[1]!.exercises[1]! as Record<string, unknown>;
    expect(ex).toMatchObject({
      targetDurationMin: 20,
      targetRpe: 5,
      targetHrMinBpm: null,
      targetHrMaxBpm: null,
    });
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetHrMinBpm', 130, null],
      ['targetHrMaxBpm', 150, null],
    ]);
    // The default keeps a valid range.
    expect(normalizeGeneratedProgram(raw).adjustments).toEqual([]);
  });

  // Generation caps (lib/schemas/cardio-target.ts): narrower than what the
  // editor stores, and a value above them is removed, not lowered to them.
  it('keeps a duration and a distance at the generation caps and removes them above', () => {
    expect(GENERATED_DURATION_MIN_CAP).toBe(300);
    expect(GENERATED_DISTANCE_KM_CAP).toBe(200);
    expect(GENERATED_DURATION_MIN_CAP).toBeLessThan(CARDIO_DURATION_MIN_MAX);
    expect(GENERATED_DISTANCE_KM_CAP).toBeLessThan(CARDIO_DISTANCE_KM_MAX);

    const atCaps = saved({ targetDurationMin: 300, targetDistanceKm: 200 });
    expect(atCaps.adjustments).toEqual([]);
    expect(atCaps.exercise).toMatchObject({ targetDurationMin: 300, targetDistanceKm: 200 });

    const far = saved({ targetDistanceKm: 200.5 });
    expect(far.exercise).toMatchObject({ targetDurationMin: 20, targetDistanceKm: null });
    expect(far.adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetDistanceKm', 200.5, null],
    ]);
    expect(repairValue('targetDurationMin', 301)).toBeNull();
    // A value the editor would store is still not kept from a generator.
    expect(repairValue('targetDurationMin', 1440)).toBeNull();
    expect(repairValue('targetDistanceKm', 1000)).toBeNull();
  });

  it.each([
    ['targetDistanceKm', 0],
    ['targetDistanceKm', -3],
    ['targetDistanceKm', 5000],
    ['targetRpe', 0],
    ['targetRpe', 12],
    ['targetSpeedKmh', 0],
    ['targetSpeedKmh', -8],
    ['targetSpeedKmh', 150],
    ['targetInclinePct', 60],
    ['targetInclinePct', -30],
    ['targetResistanceLevel', 0],
    ['targetResistanceLevel', 0.5],
    ['targetResistanceLevel', 500],
  ] as const)('removes %s %s instead of moving it to a bound, and reports it', (field, received) => {
    expect(repairValue(field, received)).toBeNull();
    const { exercise: ex, adjustments } = saved({ [field]: received });
    expect(ex[field]).toBeNull();
    expect(ex.targetDurationMin).toBe(20);
    expect(adjustments.map((a) => [a.path, a.received, a.used])).toEqual([
      [`${PATH}.${field}`, received, null],
    ]);
  });

  it('keeps a flat belt: an incline of 0 is a value, not "none"', () => {
    const { exercise: ex, adjustments } = saved({ targetInclinePct: 0 });
    expect(ex.targetInclinePct).toBe(0);
    expect(adjustments).toEqual([]);
  });

  it('removes half a heart rate range, whichever half is missing or unusable', () => {
    for (const patch of [
      { targetHrMinBpm: 130 },
      { targetHrMaxBpm: 150 },
      { targetHrMinBpm: 130, targetHrMaxBpm: null },
      { targetHrMinBpm: 0, targetHrMaxBpm: 150 },
      { targetHrMinBpm: 20, targetHrMaxBpm: 30 },
    ]) {
      const { exercise: ex, adjustments } = saved(patch);
      expect(ex.targetHrMinBpm ?? null).toBeNull();
      expect(ex.targetHrMaxBpm ?? null).toBeNull();
      const numbers = Object.values(patch).filter((v) => typeof v === 'number').length;
      expect(adjustments).toHaveLength(numbers);
      expect(adjustments.every((a) => a.used === null)).toBe(true);
    }
  });

  it('reports the value the model wrote when a bound is repaired then removed', () => {
    const { adjustments } = saved({ targetHrMinBpm: 300 });
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetHrMinBpm', 300, null],
    ]);
  });

  it('puts a heart rate range written backwards in order', () => {
    const { exercise: ex, adjustments } = saved({ targetHrMinBpm: 150, targetHrMaxBpm: 130 });
    expect(ex.targetHrMinBpm).toBe(130);
    expect(ex.targetHrMaxBpm).toBe(150);
    expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
      ['targetHrMinBpm', 150, 130],
      ['targetHrMaxBpm', 130, 150],
    ]);
  });

  it('removes every cardio value when no duration is left, and never invents one', () => {
    for (const duration of [0, -10, null, undefined]) {
      const strength = { targetRepsMin: 1, targetRepsMax: 1, targetRIR: 0, restSec: 60 };
      const { exercise: ex, adjustments } = saved({
        ...strength,
        targetDurationMin: duration,
        targetSpeedKmh: 9,
        targetRpe: 5,
      });
      expect(ex.targetDurationMin ?? null).toBeNull();
      expect(ex.targetSpeedKmh).toBeNull();
      expect(ex.targetRpe).toBeNull();
      expect(adjustments.map((a) => [a.field, a.used])).toEqual([
        ...(typeof duration === 'number' ? [['targetDurationMin', null]] : []),
        ['targetRpe', null],
        ['targetSpeedKmh', null],
      ]);
    }
  });

  // A removed cardio value never fails the draft: with the duration gone, the
  // exercise written in cardio terms only (no reps, no RIR) still stands.
  it.each([0, -10, 301, 5000])(
    'keeps the draft when the duration %s is removed from an exercise without reps',
    (duration) => {
      const { exercise: ex, adjustments } = saved({
        targetDurationMin: duration,
        targetSpeedKmh: 9,
        targetHrMinBpm: 130,
        targetHrMaxBpm: 150,
      });
      expect(ex).toMatchObject({
        targetSets: 1,
        targetRepsMin: 1,
        targetRepsMax: 1,
        targetRIR: 0,
        restSec: 60,
        targetDurationMin: null,
        targetSpeedKmh: null,
        targetHrMinBpm: null,
        targetHrMaxBpm: null,
      });
      expect(adjustments.map((a) => [a.field, a.received, a.used])).toEqual([
        ['targetDurationMin', duration, null],
        ['targetHrMinBpm', 130, null],
        ['targetHrMaxBpm', 150, null],
        ['targetSpeedKmh', 9, null],
      ]);
    },
  );

  it('keeps the sets, reps and RIR the model wrote when the duration is removed', () => {
    const { exercise: ex } = saved({
      targetDurationMin: 0,
      targetSets: 3,
      targetRepsMin: 10,
      targetRepsMax: 12,
      targetRIR: 2,
      restSec: 90,
    });
    expect(ex).toMatchObject({
      targetSets: 3,
      targetRepsMin: 10,
      targetRepsMax: 12,
      targetRIR: 2,
      restSec: 90,
      targetDurationMin: null,
    });
  });

  it('does not fill placeholders for a cardio exercise that has no duration', () => {
    // Without a duration nothing says the reps are placeholders: the missing
    // field is reported, as for any exercise.
    const r = parseCardio({ targetDurationMin: undefined });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toContain(`${PATH}.targetRepsMin`);
  });

  it('still accepts a cardio exercise written the old way, unchanged', () => {
    const old = { targetRepsMin: 1, targetRepsMax: 1, targetRIR: 0, restSec: 60 };
    const { exercise: ex, adjustments } = saved({ ...old, targetDurationMin: undefined });
    expect(adjustments).toEqual([]);
    expect(ex).toMatchObject(old);
    expect(ex.targetDurationMin).toBeUndefined();
  });

  it('drops cardio values from a strength exercise without a report', () => {
    const r = parse({ targetRpe: 8, targetDurationMin: 0, targetHrMinBpm: 'high' });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const ex = r.program.workouts[1]!.exercises[1]!;
    for (const field of NORMALIZED_CARDIO_FIELDS) expect(ex[field]).toBeUndefined();
    expect(r.adjustments).toEqual([]);
    expect(ex.targetRepsMin).toBe(6);
  });

  // The user's catalog decides what is cardio, as it does when the workout is
  // saved: the model's label only counts for a name the catalog does not hold.
  describe('with the user catalog', () => {
    const catalog = catalogLookup([
      { name: 'Deadlift', category: 'COMPOUND', equipmentType: 'BARBELL' },
      { name: 'Running', category: 'CARDIO', equipmentType: 'CARDIO' },
    ]);

    function parseWith(exercisePatch: Record<string, unknown>) {
      const raw = programWith({});
      raw.workouts[1]!.exercises[1] = exercisePatch as never;
      return parseGeneratedProgram(JSON.stringify(raw), { catalog });
    }

    const mislabelled = {
      name: 'Deadlift',
      muscleGroup: 'HAMSTRINGS',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetDurationMin: 10,
      targetRpe: 8,
    };

    it('never gives cardio placeholders to a catalog strength exercise labelled CARDIO', () => {
      const r = parseWith({
        ...mislabelled,
        targetSets: 5,
        targetRepsMin: 3,
        targetRepsMax: 5,
        targetRIR: 2,
        restSec: 180,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      const ex = r.program.workouts[1]!.exercises[1]!;
      // The strength plan is exactly what the model wrote, and the draft
      // carries the catalog's category, so it is shown and saved as strength.
      expect(ex).toMatchObject({
        category: 'COMPOUND',
        equipmentType: 'BARBELL',
        targetSets: 5,
        targetRepsMin: 3,
        targetRepsMax: 5,
        targetRIR: 2,
        restSec: 180,
      });
      for (const field of NORMALIZED_CARDIO_FIELDS) expect(ex[field]).toBeUndefined();
      // The cardio plan that was not kept is reported.
      expect(r.adjustments.map((a) => [a.path, a.received, a.used])).toEqual([
        [`${PATH}.targetDurationMin`, 10, null],
        [`${PATH}.targetRpe`, 8, null],
      ]);
    });

    it('refuses the draft rather than invent a strength plan for it', () => {
      // Written in cardio terms only: there are no sets and reps to keep, and
      // 1 rep at RIR 0 is not a plan for a Deadlift.
      const r = parseWith({ ...mislabelled, targetSets: 1 });
      expect(r.ok).toBe(false);
      if (r.ok) return;
      expect(r.issues.map((i) => i.path)).toEqual([
        `${PATH}.targetRepsMin`,
        `${PATH}.targetRepsMax`,
        `${PATH}.targetRIR`,
        `${PATH}.restSec`,
      ]);
    });

    it('treats a catalog cardio exercise as cardio whatever the model labelled it', () => {
      const r = parseWith({
        name: 'Running',
        muscleGroup: 'OTHER',
        category: 'COMPOUND',
        equipmentType: 'BODYWEIGHT',
        targetSets: 1,
        targetDurationMin: 20,
        targetRpe: 5,
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.adjustments).toEqual([]);
      expect(r.program.workouts[1]!.exercises[1]).toMatchObject({
        category: 'CARDIO',
        equipmentType: 'CARDIO',
        targetRepsMin: 1,
        targetRepsMax: 1,
        targetRIR: 0,
        targetDurationMin: 20,
        targetRpe: 5,
      });
    });

    it('follows the model for an exercise the catalog does not hold', () => {
      const r = parseWith({ ...mislabelled, name: 'Air bike', targetSets: 1 });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.program.workouts[1]!.exercises[1]).toMatchObject({
        category: 'CARDIO',
        targetDurationMin: 10,
        targetRpe: 8,
        targetRepsMin: 1,
      });
    });

    // Issue #617: matched without case or outer spaces, like "Plan today",
    // and the draft takes the catalog's spelling, so the save reuses the very
    // exercise that was classified.
    it.each([['Deadlift '], ['deadlift'], ['  DEADLIFT']])(
      'matches %j to the catalog exercise and takes its spelling',
      (name) => {
        const r = parseWith({
          ...mislabelled,
          name,
          targetSets: 5,
          targetRepsMin: 3,
          targetRepsMax: 5,
          targetRIR: 2,
          restSec: 180,
        });
        expect(r.ok).toBe(true);
        if (!r.ok) return;
        const ex = r.program.workouts[1]!.exercises[1]!;
        expect(ex).toMatchObject({ name: 'Deadlift', category: 'COMPOUND', targetRepsMin: 3 });
        for (const field of NORMALIZED_CARDIO_FIELDS) expect(ex[field]).toBeUndefined();
      },
    );

    it('refuses an untrimmed catalog strength name written in cardio terms', () => {
      // Before #617 "Deadlift " missed the catalog and kept cardio
      // placeholders, and the save of the reviewed draft then failed.
      const r = parseWith({ ...mislabelled, name: 'Deadlift ', targetSets: 1 });
      expect(r.ok).toBe(false);
    });

    it('prefers the exact name, then the first case-insensitive match', () => {
      const twins = catalogLookup([
        { name: 'Rower', category: 'CARDIO', equipmentType: 'CARDIO' },
        { name: 'rower', category: 'COMPOUND', equipmentType: 'MACHINE' },
      ]);
      expect(twins('rower')).toMatchObject({ name: 'rower', category: 'COMPOUND' });
      expect(twins('ROWER ')).toMatchObject({ name: 'Rower', category: 'CARDIO' });
      expect(twins('Row')).toBeUndefined();
    });

    // Issue #611: "Push-ups" against a catalog "Push-up" is the same exercise.
    it('matches a near-duplicate after the exact and case-insensitive names', () => {
      const lookup = catalogLookup([
        { name: 'Push-up', category: 'COMPOUND', equipmentType: 'BODYWEIGHT' },
        { name: 'Pull up', category: 'COMPOUND', equipmentType: 'BODYWEIGHT' },
        { name: 'Leg press', category: 'COMPOUND', equipmentType: 'MACHINE' },
        { name: 'Rowing machine', category: 'CARDIO', equipmentType: 'CARDIO' },
      ]);
      expect(lookup('Push-ups')).toMatchObject({ name: 'Push-up', category: 'COMPOUND' });
      expect(lookup('push ups')).toMatchObject({ name: 'Push-up' });
      expect(lookup('Pushup')).toMatchObject({ name: 'Push-up' });
      expect(lookup('Pull-ups')).toMatchObject({ name: 'Pull up' });
      expect(lookup('Leg  Press')).toMatchObject({ name: 'Leg press' });
      expect(lookup('Rowing machines')).toMatchObject({ name: 'Rowing machine', category: 'CARDIO' });
      // Not the same exercise: a different word, or "Press" read as a plural.
      expect(lookup('Leg pre')).toBeUndefined();
      expect(lookup('Push press')).toBeUndefined();
      expect(lookup('---')).toBeUndefined();
    });

    it('takes the draft to the catalog spelling of a near-duplicate', () => {
      const raw = programWith({});
      raw.workouts[1]!.exercises[1] = {
        name: 'Push-ups',
        muscleGroup: 'CHEST',
        category: 'ISOLATION',
        equipmentType: 'OTHER',
        targetSets: 3,
        targetRepsMin: 8,
        targetRepsMax: 12,
        targetRIR: 2,
        restSec: 60,
      } as never;
      const r = parseGeneratedProgram(JSON.stringify(raw), {
        catalog: catalogLookup([
          { name: 'Push-up', category: 'COMPOUND', equipmentType: 'BODYWEIGHT' },
        ]),
      });
      expect(r.ok).toBe(true);
      if (!r.ok) return;
      expect(r.program.workouts[1]!.exercises[1]).toMatchObject({
        name: 'Push-up',
        category: 'COMPOUND',
        equipmentType: 'BODYWEIGHT',
      });
    });
  });

  describe('catalogNameLookup', () => {
    it('keeps the exact name, then the case match, before a near-duplicate', () => {
      const lookup = catalogNameLookup([
        { name: 'Push-ups' },
        { name: 'push-up' },
        { name: 'Push-up' },
      ]);
      expect(lookup('Push-up')).toBe('Push-up');
      expect(lookup('PUSH-UP')).toBe('push-up');
      expect(lookup('Push ups')).toBe('Push-ups');
    });

    // Issue #632: an exact-name caller (MCP log_session) turns the
    // near-duplicate tier off; the exact and case tiers still match.
    it('skips the near-duplicate tier when nearDuplicates is false', () => {
      const lookup = catalogNameLookup([{ name: 'Push-up' }], { nearDuplicates: false });
      expect(lookup('Push-up')).toBe('Push-up');
      expect(lookup(' push-UP ')).toBe('Push-up');
      expect(lookup('Push-ups')).toBeNull();
      expect(lookup('Pushup')).toBeNull();
      expect(catalogNameLookup([{ name: 'Push-up' }])('Push-ups')).toBe('Push-up');
    });

    it('puts each word in the singular and joins the words', () => {
      expect(looseExerciseKey('Push-Ups')).toBe('pushup');
      expect(looseExerciseKey('Bench press')).toBe('benchpress');
      expect(looseExerciseKey('Bench presses')).toBe('benchpress');
      expect(looseExerciseKey('Abs crunches')).toBe('abcrunch');
      expect(looseExerciseKey('Triceps_pushdowns.')).toBe('triceppushdown');
      expect(looseExerciseKey('Dumbbell flyes')).toBe(looseExerciseKey('Dumbbell fly'));
      expect(looseExerciseKey('Dumbbell flies')).toBe(looseExerciseKey('Dumbbell fly'));
      expect(looseExerciseKey('Walking lunges')).toBe('walkinglunge');
      expect(looseExerciseKey('Box jumps')).toBe('boxjump');
      expect(looseExerciseKey('  ')).toBe('');
    });
  });

  it('leaves a cardio value of the wrong type for the schema to refuse', () => {
    const r = parseCardio({ targetDurationMin: '20' });
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues.map((i) => i.path)).toContain(`${PATH}.targetDurationMin`);
    expect(parseCardio({ targetSpeedKmh: 'fast' }).ok).toBe(false);
  });

  it('never returns a cardio value above the one received, incline aside', () => {
    const samples = [-1000, -1, 0, 0.004, 0.3, 1.5, 7.2, 99.9, 251, 1e6];
    for (const field of NORMALIZED_CARDIO_FIELDS) {
      if (field === 'targetInclinePct') continue;
      for (const value of samples) {
        const used = repairValue(field, value);
        if (used === null) continue;
        expect({ field, value, ok: used <= value }).toEqual({ field, value, ok: true });
      }
    }
  });

  it('every repaired cardio value passes the strict exercise schema', () => {
    const extremes = [-1000, -1, 0, 0.004, 0.3, 1.5, 7.2, 45, 99.9, 251, 1e6];
    for (const field of NORMALIZED_CARDIO_FIELDS) {
      for (const value of extremes) {
        const used = repairValue(field, value);
        if (used === null) continue;
        // A heart rate bound is checked as a one-value range, and every value
        // next to the duration it needs.
        const heartRate = field === 'targetHrMinBpm' || field === 'targetHrMaxBpm';
        const candidate = {
          ...exercise,
          ...run,
          ...(heartRate ? { targetHrMinBpm: used, targetHrMaxBpm: used } : { [field]: used }),
        };
        const ok = generatedExerciseSchema.safeParse(candidate).success;
        expect({ field, value, used, ok }).toEqual({ field, value, used, ok: true });
      }
    }
  });
});

// Issue #617: a caller that saves without a review holds the cardio to the
// rules its prompt states. A value outside them is removed and reported.
describe('normalizeGeneratedProgram: cardio plausibility limits', () => {
  const limits: CardioLimits = {
    rpeMin: 3,
    rpeMax: 6,
    speedKmhMax: 30,
    inclinePctMin: -5,
    inclinePctMax: 15,
    totalDurationMin: 30,
  };
  const cardio = (patch: Record<string, unknown>) => ({
    name: 'Treadmill',
    muscleGroup: 'OTHER',
    category: 'CARDIO',
    equipmentType: 'CARDIO',
    targetSets: 1,
    targetDurationMin: 10,
    ...patch,
  });

  function normalize(exercises: unknown[], cardioLimits: CardioLimits | null = limits) {
    const { value, adjustments } = normalizeGeneratedProgram(
      { name: 'x', phase: 'y', workouts: [{ name: 'Day', exercises }] },
      { cardioLimits: cardioLimits ?? undefined },
    );
    const out = (value as { workouts: { exercises: Record<string, unknown>[] }[] }).workouts[0]!;
    return {
      exercises: out.exercises,
      report: adjustments.map((a) => [a.exerciseIndex, a.field, a.received, a.used]),
    };
  }

  it.each([
    ['an RPE above the range', { targetRpe: 7 }, 'targetRpe', 7],
    ['an RPE below the range', { targetRpe: 2 }, 'targetRpe', 2],
    ['a speed above the cap', { targetSpeedKmh: 40 }, 'targetSpeedKmh', 40],
    ['an incline above the cap', { targetInclinePct: 40 }, 'targetInclinePct', 40],
    ['a decline below the cap', { targetInclinePct: -10 }, 'targetInclinePct', -10],
  ])('removes %s and reports it', (_label, patch, field, received) => {
    const { exercises, report } = normalize([cardio(patch)]);
    expect(exercises[0]![field]).toBeNull();
    expect(exercises[0]!.targetDurationMin).toBe(10);
    expect(report).toEqual([[0, field, received, null]]);
  });

  it('keeps the values at the edges of the limits', () => {
    for (const patch of [
      { targetRpe: 3 },
      { targetRpe: 6 },
      { targetSpeedKmh: 30 },
      { targetInclinePct: -5 },
      { targetInclinePct: 15 },
    ]) {
      const { exercises, report } = normalize([cardio(patch)]);
      expect(exercises[0]).toMatchObject(patch);
      expect(report).toEqual([]);
    }
  });

  it('removes a duration longer than the session, and what goes with it', () => {
    const { exercises, report } = normalize([cardio({ targetDurationMin: 300, targetRpe: 5 })]);
    expect(exercises[0]).toMatchObject({ targetDurationMin: null, targetRpe: null });
    expect(report).toEqual([
      [0, 'targetDurationMin', 300, null],
      [0, 'targetRpe', 5, null],
    ]);
  });

  it('counts every cardio exercise of the workout toward the session', () => {
    const { exercises, report } = normalize([
      cardio({ targetDurationMin: 10 }),
      cardio({ name: 'Bike', targetDurationMin: 20 }),
      cardio({ name: 'Rower', targetDurationMin: 5 }),
    ]);
    // 10 + 20 fill the 30 minutes; the third bout does not fit.
    expect(exercises.map((e) => e.targetDurationMin)).toEqual([10, 20, null]);
    expect(report).toEqual([[2, 'targetDurationMin', 5, null]]);
  });

  // The duration is the length of one set: six sets of 15 minutes are 90
  // minutes, whatever a single set lasts.
  it('counts the duration once per set toward the session', () => {
    const { exercises, report } = normalize([
      cardio({ targetSets: 6, targetDurationMin: 15, targetRpe: 5 }),
    ]);
    expect(exercises[0]).toMatchObject({ targetSets: 6, targetDurationMin: null, targetRpe: null });
    expect(report).toEqual([
      [0, 'targetDurationMin', 15, null],
      [0, 'targetRpe', 5, null],
    ]);
  });

  it('keeps intervals that fit the session, and counts them for the next exercise', () => {
    const { exercises, report } = normalize([
      cardio({ targetSets: 5, targetDurationMin: 4 }),
      cardio({ name: 'Bike', targetDurationMin: 10 }),
      cardio({ name: 'Rower', targetDurationMin: 1 }),
    ]);
    // 5 x 4 + 10 fill the 30 minutes; the rower does not fit.
    expect(exercises.map((e) => e.targetDurationMin)).toEqual([4, 10, null]);
    expect(report).toEqual([[2, 'targetDurationMin', 1, null]]);
  });

  it('counts the sets as repaired, and reports their repair', () => {
    // 30 sets are bounded to 20: counted as written (30 x 1) they would fill
    // the 30 minutes; the 20 kept leave room for the 10 minutes of the bike.
    const { exercises, report } = normalize([
      cardio({ targetSets: 30, targetDurationMin: 1 }),
      cardio({ name: 'Bike', targetDurationMin: 10 }),
    ]);
    expect(exercises.map((e) => [e.targetSets, e.targetDurationMin])).toEqual([
      [20, 1],
      [1, 10],
    ]);
    expect(report).toEqual([[0, 'targetSets', 30, 20]]);
  });

  it('counts a missing or unusable set count as one continuous effort', () => {
    const { exercises } = normalize([
      cardio({ targetSets: 0, targetDurationMin: 20 }),
      cardio({ name: 'Bike', targetSets: null, targetDurationMin: 10 }),
    ]);
    expect(exercises.map((e) => [e.targetSets, e.targetDurationMin])).toEqual([
      [1, 20],
      [1, 10],
    ]);
  });

  it('does not count a removed duration toward the session', () => {
    const { exercises } = normalize([
      cardio({ targetDurationMin: 40 }),
      cardio({ name: 'Bike', targetDurationMin: 30 }),
    ]);
    expect(exercises.map((e) => e.targetDurationMin)).toEqual([null, 30]);
  });

  it('applies none of these without limits', () => {
    const { exercises, report } = normalize(
      [cardio({ targetDurationMin: 200, targetRpe: 9, targetSpeedKmh: 40, targetInclinePct: 40 })],
      null,
    );
    expect(exercises[0]).toMatchObject({
      targetDurationMin: 200,
      targetRpe: 9,
      targetSpeedKmh: 40,
      targetInclinePct: 40,
    });
    expect(report).toEqual([]);
  });
});
