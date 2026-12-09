import { z } from 'zod';
import type { ZodIssue } from 'zod';
import type { MuscleGroup } from '@/lib/prisma-client';
import { extractJsonObject, generatedWorkoutSchema } from '@/lib/schemas/program-generation';
import {
  GENERATED_INCLINE_PCT_MAX,
  GENERATED_INCLINE_PCT_MIN,
  GENERATED_SPEED_KMH_CAP,
} from '@/lib/schemas/cardio-target';
import {
  catalogLookup,
  catalogNameLookup,
  normalizeGeneratedProgram,
  type CardioLimits,
  type CatalogLookup,
  type NormalizedExerciseField,
} from '@/lib/schemas/program-generation-normalize';
import {
  TODAY_FOCUS_VALUES,
  TODAY_MINUTES_MAX,
  TODAY_MINUTES_MIN,
  type TodayFocus,
} from '@/lib/schemas/today-workout-options';

// ============================================================
// "Plan today for me" (issue #539): request and model-output contracts
// ============================================================
// A SEPARATE contract from the coach <adjustments> block and from whole-program
// generation: the model returns ONE workout for today. Its exercises reuse the
// generated-exercise shape and the same bounded repair, so the saved result is
// an ordinary workout, and a cardio exercise of the session carries its cardio
// prescription like one of a generated program (issue #558). Pure module (no
// DB imports). The request bounds live in today-workout-options.ts.

export * from '@/lib/schemas/today-workout-options';

// Muscle groups each focus covers. Used to list a focus's exercises first in
// the model's context and by the demo provider's draft; FULL_BODY covers all.
const UPPER_PUSH: MuscleGroup[] = ['CHEST', 'SHOULDERS_FRONT', 'SHOULDERS_LATERAL', 'TRICEPS'];
const UPPER_PULL: MuscleGroup[] = [
  'BACK_WIDTH',
  'BACK_THICKNESS',
  'SHOULDERS_REAR',
  'BICEPS',
  'FOREARMS',
];
const LOWER: MuscleGroup[] = ['QUADS', 'HAMSTRINGS', 'GLUTES', 'CALVES', 'LOWER_BACK'];
export const TODAY_FOCUS_MUSCLES: Record<TodayFocus, readonly MuscleGroup[]> = {
  FULL_BODY: [...UPPER_PUSH, ...UPPER_PULL, ...LOWER, 'ABS'],
  UPPER: [...UPPER_PUSH, ...UPPER_PULL],
  LOWER: [...LOWER, 'ABS'],
  PUSH: UPPER_PUSH,
  PULL: UPPER_PULL,
};

// Request body of POST /api/coach/today. `gymId` is one of the caller's gyms
// (checked by the route); null or absent means no equipment constraint.
export const todayWorkoutRequestSchema = z.object({
  minutes: z
    .number({ invalid_type_error: 'Give the session length in minutes.' })
    .int('Give the session length in whole minutes.')
    .min(TODAY_MINUTES_MIN, `A session lasts at least ${TODAY_MINUTES_MIN} minutes.`)
    .max(TODAY_MINUTES_MAX, `A session lasts at most ${TODAY_MINUTES_MAX} minutes.`),
  gymId: z.string().trim().min(1).max(64).nullish(),
  focus: z.enum(TODAY_FOCUS_VALUES).nullish(),
});

export type TodayWorkoutRequest = z.infer<typeof todayWorkoutRequestSchema>;

// The most exercises one generated session may hold. Lower than a program
// workout's 15: this is a single session bounded by a stated duration.
export const TODAY_MAX_EXERCISES = 12;

// The model's answer: one workout. No dayOfWeek (it is for today) and nothing
// about loads: the session suggests them from the lifter's own progression,
// like for any workout.
export const todayWorkoutSchema = z.object({
  name: generatedWorkoutSchema.shape.name,
  exercises: generatedWorkoutSchema.shape.exercises.max(TODAY_MAX_EXERCISES),
});

export type TodayWorkout = z.infer<typeof todayWorkoutSchema>;

// Request body of POST /api/coach/today/start (issue #611): the draft the
// lifter saw, sent back to be saved and started. `draftId` is the id the draft
// step issued, the idempotency key of this step; `minutes` and `gymId` are
// the ones the draft was asked for. The workout is checked with the same
// strict schema as the model's answer and, by the Start step, against the gym
// and the draft step's repair for that session length again
// (todayDraftAdjustments), so the client cannot save what a draft could not
// hold.
export const todayStartRequestSchema = z.object({
  draftId: z.string().uuid(),
  minutes: todayWorkoutRequestSchema.shape.minutes,
  gymId: todayWorkoutRequestSchema.shape.gymId,
  workout: todayWorkoutSchema,
});

export type TodayStartRequest = z.infer<typeof todayStartRequestSchema>;

// A prescription value moved into range before validation.
export interface TodayAdjustment {
  exerciseIndex: number;
  field: NormalizedExerciseField;
  received: number;
  // Null when a cardio value was removed (program-generation-normalize.ts).
  used: number | null;
}

export type TodayWorkoutParseResult =
  | { ok: true; workout: TodayWorkout; adjustments: TodayAdjustment[] }
  | { ok: false; error: string; rule: 'no_json' | 'invalid_json' | 'invalid'; issue?: ZodIssue };

// The bounded repair of program generation (program-generation-normalize.ts,
// issues #601 and #605), applied to the one workout: a few numeric
// prescription values are moved to the nearest value the schema accepts, and
// never in a direction that adds volume or intensity. Everything else is
// returned untouched for the strict schema to refuse.
//
// Three things are specific to this path, which saves without a review: the
// catalog decides what is cardio (a strength exercise the model labelled
// CARDIO keeps no cardio value and gets no cardio placeholder); no heart rate
// target is kept, since the prompt never asks for one: the model does not
// know the user's maximum heart rate (issue #558); and with the session's
// length, the cardio is held to what the prompt asks of it (issue #617):
// an RPE from 3 to 6, plausible machine settings, and cardio minutes that fit
// in the session. A value outside is removed and reported.
function repairTodayWorkout(
  raw: unknown,
  catalog?: TodayCatalog,
  sessionMinutes?: number,
): { value: unknown; adjustments: TodayAdjustment[] } {
  const { value, adjustments } = normalizeGeneratedProgram(
    { workouts: [raw] },
    {
      catalog,
      heartRate: false,
      cardioLimits: sessionMinutes === undefined ? undefined : todayCardioLimits(sessionMinutes),
    },
  );
  const workouts = (value as { workouts: unknown[] }).workouts;
  return {
    value: workouts[0],
    adjustments: adjustments.map(({ exerciseIndex, field, received, used }) => ({
      exerciseIndex,
      field,
      received,
      used,
    })),
  };
}

// The effort range the prompt asks of the cardio of a session
// (TODAY_WORKOUT_SYSTEM_PROMPT: "Keep cardio easy to moderate (targetRpe 3 to
// 6)").
export const TODAY_CARDIO_RPE_MIN = 3;
export const TODAY_CARDIO_RPE_MAX = 6;

// The plausibility rules of a session of `sessionMinutes` minutes.
export function todayCardioLimits(sessionMinutes: number): CardioLimits {
  return {
    rpeMin: TODAY_CARDIO_RPE_MIN,
    rpeMax: TODAY_CARDIO_RPE_MAX,
    speedKmhMax: GENERATED_SPEED_KMH_CAP,
    inclinePctMin: GENERATED_INCLINE_PCT_MIN,
    inclinePctMax: GENERATED_INCLINE_PCT_MAX,
    totalDurationMin: sessionMinutes,
  };
}

// The values of an already validated workout that the draft step's repair
// would change for a session of `sessionMinutes` minutes, the catalog
// deciding what is cardio: empty for a workout a draft could hold (issue
// #611, Start).
export function todayDraftAdjustments(
  workout: TodayWorkout,
  catalog: TodayCatalog,
  sessionMinutes: number,
): TodayAdjustment[] {
  return repairTodayWorkout(workout, catalog, sessionMinutes).adjustments;
}

// Extracts, parses and validates the workout from raw model text. Values the
// repair step can fix safely are fixed and listed in `adjustments`; the strict
// schema then runs on the repaired data, so anything else outside it is
// refused and the caller writes nothing. With `sessionMinutes` (the length
// the user asked for), the cardio is also held to the prompt's rules.
export function parseTodayWorkout(
  text: string,
  catalog?: TodayCatalog,
  sessionMinutes?: number,
): TodayWorkoutParseResult {
  const json = extractJsonObject(text);
  if (!json) {
    return { ok: false, error: 'No JSON object found in the model response.', rule: 'no_json' };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (err) {
    return {
      ok: false,
      error: `Invalid JSON: ${err instanceof Error ? err.message : 'parse error'}`,
      rule: 'invalid_json',
    };
  }
  const repaired = repairTodayWorkout(raw, catalog, sessionMinutes);
  const result = todayWorkoutSchema.safeParse(repaired.value);
  if (!result.success) {
    return {
      ok: false,
      error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      rule: 'invalid',
      issue: result.error.issues[0],
    };
  }
  return { ok: true, workout: result.data, adjustments: repaired.adjustments };
}

// The user's catalog by exercise name, for the repair step.
export type TodayCatalog = CatalogLookup;

// A catalog lookup that matches a name the way the save will: the exact name,
// otherwise the first catalog name equal without case or outer spaces, the
// rule of withCatalogSpelling and restrictToAllowedExercises below. Built from
// the same list as those two (issue #617), so a name is classified and spelled
// against one catalog.
export const todayCatalog = catalogLookup;

// One exercise the lifter can do today, as the route knows it.
export interface AllowedExercise {
  name: string;
}

export type GymCheckResult =
  | { ok: true; workout: TodayWorkout }
  // Index of the first exercise that is not on the allowed list.
  | { ok: false; exerciseIndex: number };

// When a gym is chosen, every exercise of the workout must be one of the
// catalog exercises available there. Names are compared without case or outer
// spaces, and a match takes the catalog's own spelling so the save reuses that
// exercise instead of creating a twin. Anything else (an invented exercise, a
// catalog exercise the gym cannot offer) fails the whole workout.
export function restrictToAllowedExercises(
  workout: TodayWorkout,
  allowed: readonly AllowedExercise[],
): GymCheckResult {
  const lookup = catalogNameLookup(allowed);
  const exercises: TodayWorkout['exercises'] = [];
  for (const [index, exercise] of workout.exercises.entries()) {
    const catalogName = lookup(exercise.name);
    if (catalogName === null) return { ok: false, exerciseIndex: index };
    exercises.push({ ...exercise, name: catalogName });
  }
  return { ok: true, workout: { ...workout, exercises } };
}

// Without a gym nothing is refused, but an exercise the catalog already holds
// under another case still takes the catalog's spelling, for the same reason.
export function withCatalogSpelling(
  workout: TodayWorkout,
  catalog: readonly AllowedExercise[],
): TodayWorkout {
  const lookup = catalogNameLookup(catalog);
  return {
    ...workout,
    exercises: workout.exercises.map((exercise) => ({
      ...exercise,
      name: lookup(exercise.name) ?? exercise.name,
    })),
  };
}
