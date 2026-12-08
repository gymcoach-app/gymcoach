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
// CARDIO (issue #558, slice 4). A cardio exercise is prescribed by a duration
// and optional distance, effort (RPE), heart rate range and machine settings
// (speed, incline, resistance), under the names the coach payload uses. The
// same safety rule applies: the safe direction of every one of them is down
// (shorter, slower, easier), so a value above its range is lowered to the top
// of the range and a non-integer RPE, heart rate or resistance level is
// rounded down. The incline is clamped both ways: its lowest value is the
// steepest decline a machine is stored with, and a decline steeper than that
// has no other reading.
//
// A cardio value with no safe repair (zero or negative, a heart rate under the
// range) is REMOVED, not raised and not left to fail the draft: every cardio
// value is optional, a model often writes 0 for "none", and taking a target
// away asks nothing of the athlete. The removal is recorded like a repair,
// with `used: null`. Two more removals keep what is left consistent with the
// rules of the editor: half a heart rate range goes (a range needs both
// bounds), and everything goes when there is no duration left to hold it for.
// A heart rate range written backwards is swapped, like a rep range.
//
// A cardio exercise WITH a duration does not use reps or RIR: they are set to
// the placeholders every cardio row carries (1 rep, RIR 0, see
// addedExerciseTargets in lib/freestyle), whatever the model wrote there, and
// a missing or unusable set count or rest takes the defaults of one
// continuous effort (1 set, 60 s). Those are not reported: the app never
// shows them on a cardio row. So a model that still writes sets and reps for
// cardio, writes 0 reps, or leaves them out, does not fail the draft.
// A cardio value on an exercise that is NOT cardio is dropped without a
// report: it is never saved on a strength row, so nothing the user would see
// changed.
//
// No database or provider imports: the unit tests stay cheap and the client
// imports only its types.

import {
  MAX_FATIGUE_RATE,
  MAX_LOAD_ADJUSTMENT_PCT,
  MIN_FATIGUE_RATE,
  MIN_LOAD_ADJUSTMENT_PCT,
} from '@/lib/intra-set-autoregulation';
import { TARGET_HR_MAX, TARGET_HR_MIN, TARGET_RPE_MAX, TARGET_RPE_MIN } from '@/lib/cardio-target';
import {
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  MACHINE_SPEED_KMH_MAX,
} from '@/lib/cardio-machine';
import {
  CARDIO_DISTANCE_KM_MAX,
  CARDIO_DISTANCE_KM_MIN,
  CARDIO_DURATION_MIN_MAX,
  CARDIO_DURATION_MIN_MIN,
  CARDIO_PRESCRIPTION_KEYS,
  GENERATED_CARDIO_FIELD,
  type GeneratedCardioField,
} from '@/lib/schemas/cardio-target';

// The strength fields the repair covers.
export const NORMALIZED_EXERCISE_FIELDS = [
  'targetSets',
  'targetRepsMin',
  'targetRepsMax',
  'targetRIR',
  'restSec',
  'fatigueRate',
  'loadAdjustmentPct',
] as const;

// The cardio fields it covers on a cardio exercise, the duration first.
export const NORMALIZED_CARDIO_FIELDS: readonly GeneratedCardioField[] =
  CARDIO_PRESCRIPTION_KEYS.map((key) => GENERATED_CARDIO_FIELD[key]);

export type NormalizedExerciseField =
  | (typeof NORMALIZED_EXERCISE_FIELDS)[number]
  | GeneratedCardioField;

export interface ProgramAdjustment {
  // Dotted path in the program, same format as a validation issue path,
  // e.g. "workouts.0.exercises.2.restSec".
  path: string;
  workoutIndex: number;
  exerciseIndex: number;
  field: NormalizedExerciseField;
  received: number;
  // The value kept, or null when a cardio value was removed (see header).
  used: number | null;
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
  targetDurationMin: {
    min: CARDIO_DURATION_MIN_MIN,
    max: CARDIO_DURATION_MIN_MAX,
    integer: false,
    safe: 'down',
  },
  targetDistanceKm: {
    min: CARDIO_DISTANCE_KM_MIN,
    max: CARDIO_DISTANCE_KM_MAX,
    integer: false,
    safe: 'down',
  },
  targetRpe: { min: TARGET_RPE_MIN, max: TARGET_RPE_MAX, integer: true, safe: 'down' },
  targetHrMinBpm: { min: TARGET_HR_MIN, max: TARGET_HR_MAX, integer: true, safe: 'down' },
  targetHrMaxBpm: { min: TARGET_HR_MIN, max: TARGET_HR_MAX, integer: true, safe: 'down' },
  // The schema asks for a speed above zero: the smallest positive number
  // stands for that bound, so 0 has no safe repair.
  targetSpeedKmh: { min: Number.MIN_VALUE, max: MACHINE_SPEED_KMH_MAX, integer: false, safe: 'down' },
  targetInclinePct: {
    min: MACHINE_INCLINE_PCT_MIN,
    max: MACHINE_INCLINE_PCT_MAX,
    integer: false,
    safe: 'none',
  },
  targetResistanceLevel: {
    min: MACHINE_RESISTANCE_MIN,
    max: MACHINE_RESISTANCE_MAX,
    integer: true,
    safe: 'down',
  },
};

// The repaired value, or null when no safe repair exists: a strength value is
// then left for the strict schema to reject, a cardio value is removed.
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

// The placeholders of a cardio row prescribed by time (lib/freestyle,
// addedExerciseTargets) and the defaults of one continuous effort.
const CARDIO_PLACEHOLDER_REPS = 1;
const CARDIO_PLACEHOLDER_RIR = 0;
const CARDIO_DEFAULT_SETS = 1;
const CARDIO_DEFAULT_REST_SEC = 60;

// True when the generated exercise will be saved as cardio: the model said
// so, or picked a cardio machine (createGeneratedWorkout in
// lib/program-generation.ts applies the same rule to a new exercise).
export function isGeneratedCardio(exercise: { category?: unknown; equipmentType?: unknown }): boolean {
  return exercise.category === 'CARDIO' || exercise.equipmentType === 'CARDIO';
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
      const record = (field: NormalizedExerciseField, received: number, used: number | null) => {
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

      const cardio = isGeneratedCardio(out);
      if (!cardio) {
        // Never saved on a strength row: dropped, nothing to report.
        for (const field of NORMALIZED_CARDIO_FIELDS) delete out[field];
      } else {
        repairCardioFields(out, record);
        if (typeof out.targetDurationMin === 'number') fillCardioPlaceholders(out);
      }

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
      const min = out.targetRepsMin;
      const max = out.targetRepsMax;
      if (
        min === exercise.targetRepsMin &&
        max === exercise.targetRepsMax &&
        isValidReps(min) &&
        isValidReps(max) &&
        min > max
      ) {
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

type Recorder = (field: NormalizedExerciseField, received: number, used: number | null) => void;

// Repairs the cardio values of one cardio exercise in place (see header).
// Only numbers are touched: null is "not set" and stays, any other type is
// left for the strict schema to refuse.
function repairCardioFields(out: Record<string, unknown>, record: Recorder): void {
  // What the model wrote, so a value changed twice is reported once.
  const received = new Map<GeneratedCardioField, number>();
  const remove = (field: GeneratedCardioField) => {
    const value = out[field];
    if (typeof value !== 'number') return;
    out[field] = null;
    record(field, received.get(field) ?? value, null);
  };

  for (const field of NORMALIZED_CARDIO_FIELDS) {
    const value = out[field];
    if (typeof value !== 'number') continue;
    received.set(field, value);
    const used = repairValue(field, value);
    if (used === null) remove(field);
    else if (used !== value) {
      out[field] = used;
      record(field, value, used);
    }
  }

  // A heart rate target is a range: half of one goes, a backwards one is
  // swapped (both bounds are numbers the model wrote).
  const hrMin = out.targetHrMinBpm;
  const hrMax = out.targetHrMaxBpm;
  if (typeof hrMin === 'number' && typeof hrMax === 'number') {
    if (hrMin > hrMax) {
      out.targetHrMinBpm = hrMax;
      out.targetHrMaxBpm = hrMin;
      record('targetHrMinBpm', received.get('targetHrMinBpm') ?? hrMin, hrMax);
      record('targetHrMaxBpm', received.get('targetHrMaxBpm') ?? hrMax, hrMin);
    }
  } else if (hrMin == null || hrMax == null) {
    remove('targetHrMinBpm');
    remove('targetHrMaxBpm');
  }

  // Nothing is planned without a duration to hold it for.
  if (out.targetDurationMin == null) {
    for (const field of NORMALIZED_CARDIO_FIELDS) remove(field);
  }
}

// The strength fields of a cardio exercise prescribed by time (see header).
function fillCardioPlaceholders(out: Record<string, unknown>): void {
  out.targetRepsMin = CARDIO_PLACEHOLDER_REPS;
  out.targetRepsMax = CARDIO_PLACEHOLDER_REPS;
  out.targetRIR = CARDIO_PLACEHOLDER_RIR;
  if (typeof out.targetSets !== 'number' || !(out.targetSets >= 1)) {
    out.targetSets = CARDIO_DEFAULT_SETS;
  }
  if (typeof out.restSec !== 'number' || !Number.isFinite(out.restSec)) {
    out.restSec = CARDIO_DEFAULT_REST_SEC;
  }
}
