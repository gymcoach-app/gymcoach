import { describe, it, expect } from 'vitest';
import {
  NORMALIZED_EXERCISE_FIELDS,
  normalizeGeneratedProgram,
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
