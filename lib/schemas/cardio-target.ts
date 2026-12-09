import { z } from 'zod';
import { MAX_DISTANCE_M, MAX_DURATION_SEC } from '@/lib/cardio';
import { TARGET_HR_MAX, TARGET_HR_MIN, TARGET_RPE_MAX, TARGET_RPE_MIN } from '@/lib/cardio-target';
import {
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  MACHINE_SPEED_KMH_MAX,
} from '@/lib/cardio-machine';
import { machineInclinePctSchema } from '@/lib/schemas/cardio-machine';

// ============================================================
// Cardio target of a programmed exercise: one set of rules for every writer
// ============================================================
// Issue #558. The program editor (lib/schemas/program-exercise.ts), the
// program generator, "Plan today for me" and the coach's adjustments all
// write the same columns of a ProgramExercise. The bounds of each value live
// here once, so a prescription the AI writes is held to the rules of one
// typed by hand. Pure module (no DB imports).

// --- Stored values (seconds, meters) ---------------------------------------

export const targetDurationSecSchema = z.number().int().min(1).max(MAX_DURATION_SEC);
export const targetDistanceMSchema = z.number().positive().max(MAX_DISTANCE_M);
export const targetRpeSchema = z.number().int().min(TARGET_RPE_MIN).max(TARGET_RPE_MAX);
export const targetHrBpmSchema = z.number().int().min(TARGET_HR_MIN).max(TARGET_HR_MAX);
export const targetSpeedKmhSchema = z.number().positive().max(MACHINE_SPEED_KMH_MAX);
export const targetInclinePctSchema = machineInclinePctSchema;
export const targetResistanceLevelSchema = z
  .number()
  .int()
  .min(MACHINE_RESISTANCE_MIN)
  .max(MACHINE_RESISTANCE_MAX);

// The whole cardio target of one row as it is stored, every value present
// (null when not set). The cross-field rules are the editor's: everything
// else is planned next to a duration, and a heart rate target is a range
// with both bounds, the lower one first.
export const storedCardioTargetSchema = z
  .object({
    targetDurationSec: targetDurationSecSchema.nullable(),
    targetDistanceM: targetDistanceMSchema.nullable(),
    targetRpe: targetRpeSchema.nullable(),
    targetHrMin: targetHrBpmSchema.nullable(),
    targetHrMax: targetHrBpmSchema.nullable(),
    targetSpeedKmh: targetSpeedKmhSchema.nullable(),
    targetInclinePct: targetInclinePctSchema.nullable(),
    targetResistanceLevel: targetResistanceLevelSchema.nullable(),
  })
  .superRefine((v, ctx) => {
    if (v.targetDurationSec === null) {
      const dependents = [
        'targetDistanceM',
        'targetRpe',
        'targetHrMin',
        'targetHrMax',
        'targetSpeedKmh',
        'targetInclinePct',
        'targetResistanceLevel',
      ] as const;
      for (const key of dependents) {
        if (v[key] !== null) {
          ctx.addIssue({
            code: z.ZodIssueCode.custom,
            message: 'A cardio target needs a duration',
            path: [key],
          });
        }
      }
    }
    if ((v.targetHrMin === null) !== (v.targetHrMax === null)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'A heart rate target needs both bounds',
        path: [v.targetHrMin === null ? 'targetHrMin' : 'targetHrMax'],
      });
    } else if (
      v.targetHrMin !== null &&
      v.targetHrMax !== null &&
      v.targetHrMax < v.targetHrMin
    ) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message: 'Heart rate max must be >= heart rate min',
        path: ['targetHrMax'],
      });
    }
  });

export type StoredCardioTarget = z.infer<typeof storedCardioTargetSchema>;

export const EMPTY_STORED_CARDIO_TARGET: StoredCardioTarget = {
  targetDurationSec: null,
  targetDistanceM: null,
  targetRpe: null,
  targetHrMin: null,
  targetHrMax: null,
  targetSpeedKmh: null,
  targetInclinePct: null,
  targetResistanceLevel: null,
};

// --- Values the AI writes (minutes, kilometers) ----------------------------
// The coach reads a cardio target as targetDurationMin, targetDistanceKm,
// targetRpe, targetHrMinBpm, targetHrMaxBpm, targetSpeedKmh, targetInclinePct
// and targetResistanceLevel (coachCardioTarget in lib/cardio-target). The
// generator writes it under the same names, and an adjustment under the
// matching suggested* names. Minutes and kilometers are the stored bounds in
// those units; the shortest duration is the one second the storage accepts,
// the shortest distance one meter.

export const CARDIO_DURATION_MIN_MAX = MAX_DURATION_SEC / 60;
export const CARDIO_DURATION_MIN_MIN = 1 / 60;
export const CARDIO_DISTANCE_KM_MAX = MAX_DISTANCE_M / 1000;
export const CARDIO_DISTANCE_KM_MIN = 0.001;

// Generation caps: the most a GENERATED duration or distance may be. They are
// not bounds of the editor, where a user may type a whole day or 1000 km:
// they are what is plausible for one exercise of a workout an AI wrote, and
// the repair step removes a generated value above them rather than keep it
// (program-generation-normalize.ts). Five hours covers a long endurance
// session; 200 km covers a long ride in that time.
export const GENERATED_DURATION_MIN_CAP = 300;
export const GENERATED_DISTANCE_KM_CAP = 200;

// Machine settings plausible for a session saved WITHOUT a review ("Plan
// today for me", issue #617), whose prompt asks for easy to moderate cardio.
// The stored bounds (lib/cardio-machine.ts) cover every console: 100 km/h and
// a 40% incline trainer. A generated session that nobody reads before it is
// saved keeps a speed only up to 30 km/h (above any treadmill belt, an easy
// pace on a bike) and an incline from -5% to 15% (the range of a common
// treadmill); a value outside is removed and reported, never moved to the cap
// (program-generation-normalize.ts, cardioLimits).
export const GENERATED_SPEED_KMH_CAP = 30;
export const GENERATED_INCLINE_PCT_MIN = -5;
export const GENERATED_INCLINE_PCT_MAX = 15;

export const cardioDurationMinSchema = z
  .number()
  .min(CARDIO_DURATION_MIN_MIN)
  .max(CARDIO_DURATION_MIN_MAX);
export const cardioDistanceKmSchema = z
  .number()
  .min(CARDIO_DISTANCE_KM_MIN)
  .max(CARDIO_DISTANCE_KM_MAX);

// A cardio prescription under neutral names, each value optional: what a
// generated exercise or an adjustment carries once its own keys are read.
export interface CardioPrescription {
  durationMin?: number | null;
  distanceKm?: number | null;
  rpe?: number | null;
  hrMinBpm?: number | null;
  hrMaxBpm?: number | null;
  speedKmh?: number | null;
  inclinePct?: number | null;
  resistanceLevel?: number | null;
}

export const CARDIO_PRESCRIPTION_KEYS = [
  'durationMin',
  'distanceKm',
  'rpe',
  'hrMinBpm',
  'hrMaxBpm',
  'speedKmh',
  'inclinePct',
  'resistanceLevel',
] as const satisfies readonly (keyof CardioPrescription)[];

export type CardioPrescriptionKey = (typeof CARDIO_PRESCRIPTION_KEYS)[number];

// The stored column each prescription value is written to.
export const STORED_KEY_OF: Record<CardioPrescriptionKey, keyof StoredCardioTarget> = {
  durationMin: 'targetDurationSec',
  distanceKm: 'targetDistanceM',
  rpe: 'targetRpe',
  hrMinBpm: 'targetHrMin',
  hrMaxBpm: 'targetHrMax',
  speedKmh: 'targetSpeedKmh',
  inclinePct: 'targetInclinePct',
  resistanceLevel: 'targetResistanceLevel',
};

// True when the prescription sets at least one value.
export function hasCardioPrescription(prescription: CardioPrescription): boolean {
  return CARDIO_PRESCRIPTION_KEYS.some((key) => prescription[key] != null);
}

// The values a prescription sets, converted to what is stored: whole seconds
// and whole meters. A value that is absent or null is left out, so the result
// can be laid over a stored target without clearing anything.
export function prescriptionToStored(prescription: CardioPrescription): Partial<StoredCardioTarget> {
  const out: Partial<StoredCardioTarget> = {};
  if (prescription.durationMin != null) {
    out.targetDurationSec = Math.round(prescription.durationMin * 60);
  }
  if (prescription.distanceKm != null) {
    out.targetDistanceM = Math.round(prescription.distanceKm * 1000);
  }
  if (prescription.rpe != null) out.targetRpe = prescription.rpe;
  if (prescription.hrMinBpm != null) out.targetHrMin = prescription.hrMinBpm;
  if (prescription.hrMaxBpm != null) out.targetHrMax = prescription.hrMaxBpm;
  if (prescription.speedKmh != null) out.targetSpeedKmh = prescription.speedKmh;
  if (prescription.inclinePct != null) out.targetInclinePct = prescription.inclinePct;
  if (prescription.resistanceLevel != null) {
    out.targetResistanceLevel = prescription.resistanceLevel;
  }
  return out;
}

// The key each prescription value has on a generated exercise (the names the
// coach payload uses) and on a coach adjustment.
export const GENERATED_CARDIO_FIELD = {
  durationMin: 'targetDurationMin',
  distanceKm: 'targetDistanceKm',
  rpe: 'targetRpe',
  hrMinBpm: 'targetHrMinBpm',
  hrMaxBpm: 'targetHrMaxBpm',
  speedKmh: 'targetSpeedKmh',
  inclinePct: 'targetInclinePct',
  resistanceLevel: 'targetResistanceLevel',
} as const satisfies Record<CardioPrescriptionKey, string>;

export const SUGGESTED_CARDIO_FIELD = {
  durationMin: 'suggestedDurationMin',
  distanceKm: 'suggestedDistanceKm',
  rpe: 'suggestedRpe',
  hrMinBpm: 'suggestedHrMinBpm',
  hrMaxBpm: 'suggestedHrMaxBpm',
  speedKmh: 'suggestedSpeedKmh',
  inclinePct: 'suggestedInclinePct',
  resistanceLevel: 'suggestedResistanceLevel',
} as const satisfies Record<CardioPrescriptionKey, string>;

export type GeneratedCardioField = (typeof GENERATED_CARDIO_FIELD)[CardioPrescriptionKey];
export type SuggestedCardioField = (typeof SUGGESTED_CARDIO_FIELD)[CardioPrescriptionKey];

type CardioFieldNames = Record<CardioPrescriptionKey, string>;
type OptionalNumber = z.ZodOptional<z.ZodNullable<z.ZodType<number, z.ZodTypeDef, number>>>;

const optional = (schema: z.ZodType<number, z.ZodTypeDef, number>): OptionalNumber =>
  schema.nullable().optional();

// The Zod fields of a prescription under the given key names, each optional
// and nullable: one definition for the generated exercise and the adjustment.
function prescriptionShape<M extends CardioFieldNames>(
  names: M,
): { [K in M[CardioPrescriptionKey]]: OptionalNumber } {
  const shape: Record<string, OptionalNumber> = {
    [names.durationMin]: optional(cardioDurationMinSchema),
    [names.distanceKm]: optional(cardioDistanceKmSchema),
    [names.rpe]: optional(targetRpeSchema),
    [names.hrMinBpm]: optional(targetHrBpmSchema),
    [names.hrMaxBpm]: optional(targetHrBpmSchema),
    [names.speedKmh]: optional(targetSpeedKmhSchema),
    [names.inclinePct]: optional(targetInclinePctSchema),
    [names.resistanceLevel]: optional(targetResistanceLevelSchema),
  };
  return shape as { [K in M[CardioPrescriptionKey]]: OptionalNumber };
}

export const generatedCardioShape = prescriptionShape(GENERATED_CARDIO_FIELD);
export const suggestedCardioShape = prescriptionShape(SUGGESTED_CARDIO_FIELD);

// Reads the prescription out of an object that carries it under `names`.
export function readCardioPrescription<M extends CardioFieldNames>(
  source: { [K in M[CardioPrescriptionKey]]?: number | null },
  names: M,
): CardioPrescription {
  const out: CardioPrescription = {};
  const values = source as Record<string, number | null | undefined>;
  for (const key of CARDIO_PRESCRIPTION_KEYS) {
    const value = values[names[key]];
    if (value != null) out[key] = value;
  }
  return out;
}

// The prescription key a stored column is written from.
export const PRESCRIPTION_KEY_OF = Object.fromEntries(
  CARDIO_PRESCRIPTION_KEYS.map((key) => [STORED_KEY_OF[key], key]),
) as Record<keyof StoredCardioTarget, CardioPrescriptionKey>;

export type CardioTargetResult =
  | { ok: true; target: StoredCardioTarget }
  | { ok: false; issues: { key: keyof StoredCardioTarget; message: string }[] };

// Lays a prescription over the target a row already stores (nothing, for a
// new row) and validates the result as a whole with the stored-target rules.
// A value the prescription does not set keeps what the row has. `clear` names
// the values to take away first: clearing the duration clears the whole
// target, as in the program editor (nothing is planned without a duration);
// clearing anything else must leave a target that still holds the rules, so
// one heart rate bound cannot be cleared without the other.
export function applyCardioPrescription(
  prescription: CardioPrescription,
  stored: StoredCardioTarget = EMPTY_STORED_CARDIO_TARGET,
  clear: readonly CardioPrescriptionKey[] = [],
): CardioTargetResult {
  const cleared: Partial<StoredCardioTarget> = clear.includes('durationMin')
    ? EMPTY_STORED_CARDIO_TARGET
    : Object.fromEntries(clear.map((key) => [STORED_KEY_OF[key], null]));
  const result = storedCardioTargetSchema.safeParse({
    ...stored,
    ...cleared,
    ...prescriptionToStored(prescription),
  });
  if (result.success) return { ok: true, target: result.data };
  return {
    ok: false,
    issues: result.error.issues.map((issue) => ({
      key: issue.path[0] as keyof StoredCardioTarget,
      message: issue.message,
    })),
  };
}
