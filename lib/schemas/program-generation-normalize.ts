// Bounded repair of an AI-generated program before strict validation
// (issue #601). A local model may answer `restSec: 0` or `targetSets: 25` in an
// otherwise usable program; rejecting the whole draft for that wastes a long
// generation. This step moves a few numeric prescription values to the nearest
// value the schema accepts, records every change, and leaves everything else
// untouched so the strict schema still rejects it.
//
// SAFETY RULE: a repair never asks more of the athlete than the model did.
// Each field has a "safe direction": fewer sets and fewer reps (less volume),
// more reps in reserve (less intensity), more rest (less density). A value
// outside the range is moved to the nearest bound only when that bound lies in
// the safe direction, and a non-integer is rounded in the safe direction. A
// value whose only repair would raise volume or intensity (0 sets, 0 reps, RIR
// above 5) is left as it is and fails validation: we never invent a set or a
// rep, and never make a set harder than asked.
//
// Rest is the one documented exception: rest above 600 s is lowered to 600 s.
// Ten minutes is already full recovery between two sets, so the cap keeps the
// meaning ("rest fully") without a measurable rise in load. Raising rest from
// 0 to 15 s is in the safe direction (more recovery, same work).
//
// fatigueRate and loadAdjustmentPct are clamped both ways: the intra-set
// recommendation already clamps them to the same bounds when it reads them
// (lib/intra-set-autoregulation.ts, resolveIntraSetConfig), so storing the
// clamped value changes nothing the athlete is asked to do.
//
// No database or provider imports: the unit tests stay cheap and the client
// imports only its types.

import {
  MAX_FATIGUE_RATE,
  MAX_LOAD_ADJUSTMENT_PCT,
  MIN_FATIGUE_RATE,
  MIN_LOAD_ADJUSTMENT_PCT,
} from '@/lib/intra-set-autoregulation';

export const NORMALIZED_EXERCISE_FIELDS = [
  'targetSets',
  'targetRepsMin',
  'targetRepsMax',
  'targetRIR',
  'restSec',
  'fatigueRate',
  'loadAdjustmentPct',
] as const;

export type NormalizedExerciseField = (typeof NORMALIZED_EXERCISE_FIELDS)[number];

export interface ProgramAdjustment {
  // Dotted path in the program, same format as a validation issue path,
  // e.g. "workouts.0.exercises.2.restSec".
  path: string;
  workoutIndex: number;
  exerciseIndex: number;
  field: NormalizedExerciseField;
  received: number;
  used: number;
}

interface FieldRule {
  min: number;
  max: number;
  integer: boolean;
  // Direction that lowers volume or intensity: 'down' for sets and reps
  // (volume), 'up' for RIR (intensity) and rest (density). 'none' when
  // either bound is neutral (see header).
  safe: 'down' | 'up' | 'none';
  // Bounds that may be applied even against the safe direction (rest cap).
  allowMaxAgainstSafe?: boolean;
}

// Bounds mirror lib/schemas/program-generation.ts (generatedExerciseSchema);
// the test suite checks that every repaired value passes that schema.
const RULES: Record<NormalizedExerciseField, FieldRule> = {
  targetSets: { min: 1, max: 20, integer: true, safe: 'down' },
  targetRepsMin: { min: 1, max: 50, integer: true, safe: 'down' },
  targetRepsMax: { min: 1, max: 50, integer: true, safe: 'down' },
  targetRIR: { min: 0, max: 5, integer: true, safe: 'up' },
  restSec: { min: 15, max: 600, integer: true, safe: 'up', allowMaxAgainstSafe: true },
  fatigueRate: { min: MIN_FATIGUE_RATE, max: MAX_FATIGUE_RATE, integer: false, safe: 'none' },
  loadAdjustmentPct: {
    min: MIN_LOAD_ADJUSTMENT_PCT,
    max: MAX_LOAD_ADJUSTMENT_PCT,
    integer: false,
    safe: 'none',
  },
};

// The repaired value, or null when the value must be left for the strict
// schema to reject (no safe repair exists).
export function repairValue(field: NormalizedExerciseField, value: number): number | null {
  if (!Number.isFinite(value)) return null;
  const rule = RULES[field];
  let next = value;
  if (rule.integer && !Number.isInteger(next)) {
    next = rule.safe === 'up' ? Math.ceil(next) : Math.floor(next);
  }
  if (next < rule.min) {
    // Raising the value: only when higher means less load (or is neutral).
    if (rule.safe === 'down') return null;
    next = rule.min;
  }
  if (next > rule.max) {
    // Lowering the value: only when lower means less load (or is neutral).
    if (rule.safe === 'up' && !rule.allowMaxAgainstSafe) return null;
    next = rule.max;
  }
  return next;
}

function isValidReps(value: unknown): value is number {
  const rule = RULES.targetRepsMin;
  return (
    typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= rule.min &&
    value <= rule.max
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export interface NormalizeResult {
  // A copy of the input with the repaired values; same shape otherwise.
  value: unknown;
  adjustments: ProgramAdjustment[];
}

// Repairs the numeric prescription values of a parsed (not yet validated)
// program. Anything that is not the expected shape is returned untouched so
// the strict schema reports it: wrong types, missing fields, unknown enums,
// empty workouts, out-of-range day or superset numbers, long strings.
export function normalizeGeneratedProgram(raw: unknown): NormalizeResult {
  const adjustments: ProgramAdjustment[] = [];
  if (!isRecord(raw) || !Array.isArray(raw.workouts)) return { value: raw, adjustments };

  const workouts = raw.workouts.map((workout: unknown, wi: number) => {
    if (!isRecord(workout) || !Array.isArray(workout.exercises)) return workout;
    const exercises = workout.exercises.map((exercise: unknown, ei: number) => {
      if (!isRecord(exercise)) return exercise;
      const out: Record<string, unknown> = { ...exercise };
      // One entry per path: the first value received, the last value used.
      const byField = new Map<NormalizedExerciseField, ProgramAdjustment>();
      const record = (field: NormalizedExerciseField, received: number, used: number) => {
        const seen = byField.get(field);
        if (seen) {
          seen.used = used;
          return;
        }
        byField.set(field, {
          path: `workouts.${wi}.exercises.${ei}.${field}`,
          workoutIndex: wi,
          exerciseIndex: ei,
          field,
          received,
          used,
        });
      };
      for (const field of NORMALIZED_EXERCISE_FIELDS) {
        const received = out[field];
        if (typeof received !== 'number') continue;
        const used = repairValue(field, received);
        if (used === null || used === received) continue;
        out[field] = used;
        record(field, received, used);
      }
      // A range written backwards (min 12, max 8) keeps its meaning when
      // swapped: both numbers are ones the model asked for, so the top of the
      // range is never above the largest rep count the model wrote. Only a
      // pair of two valid rep counts AS RECEIVED is swapped: a pair that needed
      // a repair (min 60, max 8 would become 8-50 and raise the top from 8 to
      // 50) or holds a 0 is left for the strict schema to reject.
      const min = exercise.targetRepsMin;
      const max = exercise.targetRepsMax;
      if (isValidReps(min) && isValidReps(max) && min > max) {
        out.targetRepsMin = max;
        out.targetRepsMax = min;
        record('targetRepsMin', min, max);
        record('targetRepsMax', max, min);
      }
      for (const adjustment of byField.values()) {
        if (adjustment.received !== adjustment.used) adjustments.push(adjustment);
      }
      return out;
    });
    return { ...workout, exercises };
  });

  return { value: { ...raw, workouts }, adjustments };
}
