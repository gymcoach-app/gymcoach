import { z } from 'zod';
import type { ZodIssue } from 'zod';
import type { MuscleGroup } from '@/lib/prisma-client';
import { extractJsonObject, generatedWorkoutSchema } from '@/lib/schemas/program-generation';

// ============================================================
// "Plan today for me" (issue #539): request and model-output contracts
// ============================================================
// A SEPARATE contract from the coach <adjustments> block and from whole-program
// generation: the model returns ONE workout for today. Its exercises reuse the
// generated-exercise shape, so the saved result is an ordinary workout. Pure
// module (no DB imports): the client imports the request bounds from here.

export const TODAY_MINUTES_MIN = 10;
export const TODAY_MINUTES_MAX = 180;

// Session lengths the UI offers. The route accepts any whole number in range.
export const TODAY_MINUTES_OPTIONS = [20, 30, 45, 60, 90] as const;
export const TODAY_DEFAULT_MINUTES = 45;

// What the lifter wants to train. Omitted: the freshest muscle groups decide.
export const TODAY_FOCUS_VALUES = ['FULL_BODY', 'UPPER', 'LOWER', 'PUSH', 'PULL'] as const;
export type TodayFocus = (typeof TODAY_FOCUS_VALUES)[number];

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

export type TodayWorkoutParseResult =
  | { ok: true; workout: TodayWorkout }
  | { ok: false; error: string; rule: 'no_json' | 'invalid_json' | 'invalid'; issue?: ZodIssue };

// Extracts, parses and validates the workout from raw model text. Strict: no
// value is repaired here, so anything outside the schema is refused and the
// caller writes nothing.
export function parseTodayWorkout(text: string): TodayWorkoutParseResult {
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
  const result = todayWorkoutSchema.safeParse(raw);
  if (!result.success) {
    return {
      ok: false,
      error: result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '),
      rule: 'invalid',
      issue: result.error.issues[0],
    };
  }
  return { ok: true, workout: result.data };
}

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

// An exact name wins; otherwise the first catalog name equal without case.
function catalogNameLookup(catalog: readonly AllowedExercise[]): (name: string) => string | null {
  const exact = new Set(catalog.map((e) => e.name));
  const folded = new Map<string, string>();
  for (const { name } of catalog) {
    const key = foldName(name);
    if (!folded.has(key)) folded.set(key, name);
  }
  return (name) => (exact.has(name) ? name : (folded.get(foldName(name)) ?? null));
}

function foldName(name: string): string {
  return name.trim().toLowerCase();
}
