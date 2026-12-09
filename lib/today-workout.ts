import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { buildGymInventory, isAvailableAtGym } from '@/lib/exercise-filters';
import { getLlmProvider, LlmError } from '@/lib/llm';
import { detailOfIssue } from '@/lib/llm/output-detail';
import { computeMuscleRecovery, recoveryWindowStart } from '@/lib/muscle-recovery';
import { addWorkoutToGeneratedSessions } from '@/lib/program-generation';
import { READINESS_RECENCY_HOURS } from '@/lib/progression';
import { TODAY_WORKOUT_SYSTEM_PROMPT } from '@/lib/prompts/program-system-prompt';
import {
  parseTodayWorkout,
  restrictToAllowedExercises,
  todayCatalog,
  withCatalogSpelling,
  type TodayCatalog,
  type TodayAdjustment,
  type TodayWorkout,
  type TodayWorkoutRequest,
} from '@/lib/schemas/today-workout';
import {
  buildTodayContext,
  lastTopSets,
  todayUserMessage,
  type TodayContext,
} from '@/lib/today-workout-context';

// How far back the last loads are read.
const LAST_LOADS_LOOKBACK_DAYS = 90;
// Upper bound on the rows read for them: about 90 days of daily training.
const LAST_LOADS_MAX_SETS = 5000;

const MS_PER_HOUR = 60 * 60 * 1000;

// Refusal of a request the model was never asked about. `code` lets the UI
// show a translated sentence instead of the English one.
export class TodayWorkoutError extends ApiError {
  constructor(
    status: number,
    message: string,
    public code: 'no_available_exercise',
  ) {
    super(status, message);
  }
}

export interface TodayWorkoutPlan {
  context: TodayContext;
  // True when a gym was chosen: the answer may then only name listed exercises.
  gymConstrained: boolean;
  // The exercises the answer's names are matched against, in the order a
  // case-insensitive match takes the first one: with a gym, the ones listed
  // for it (the answer may name no other); without one, the user's whole
  // catalog (the context lists only a part of it). ONE list decides both what
  // is cardio when the answer is repaired and the spelling the save reuses,
  // so the two cannot disagree on a catalog that holds case twins (issues
  // #558, #617).
  exercises: readonly CatalogExercise[];
  catalog: TodayCatalog;
}

interface CatalogExercise {
  name: string;
  category: string;
  equipmentType: string | null;
}

// Loads what the model needs and shapes it (issue #539). Throws ApiError 404
// when `gymId` is not one of the user's gyms: the ownership check, done before
// anything about that gym is read.
export async function buildTodayWorkoutPlan(
  userId: string,
  request: TodayWorkoutRequest,
  now: Date = new Date(),
): Promise<TodayWorkoutPlan> {
  const gym = request.gymId
    ? await db.gym.findFirst({
        where: { id: request.gymId, userId },
        select: {
          id: true,
          name: true,
          dumbbellWeights: true,
          plateWeights: true,
          barWeights: true,
          equipment: {
            orderBy: { name: 'asc' },
            select: {
              name: true,
              equipmentType: true,
              exerciseLinks: { select: { exerciseId: true } },
            },
          },
          exerciseConfigs: {
            select: { exerciseId: true, isAvailable: true, weightOptions: true },
          },
        },
      })
    : null;
  if (request.gymId && !gym) throw new ApiError(404, 'Gym not found.');

  const [user, catalog, recoverySets, loadSets, checkin] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { goal: true, weeklyFrequency: true },
    }),
    db.exercise.findMany({
      where: { userId },
      select: { id: true, name: true, muscleGroup: true, category: true, equipmentType: true },
      orderBy: { name: 'asc' },
    }),
    db.set.findMany({
      where: {
        session: { userId },
        isWarmup: false,
        completedAt: { gte: recoveryWindowStart(now) },
      },
      select: {
        completedAt: true,
        isWarmup: true,
        durationSec: true,
        exercise: { select: { muscleGroup: true } },
      },
    }),
    db.set.findMany({
      where: {
        session: { userId },
        isWarmup: false,
        durationSec: null,
        completedAt: { gte: new Date(now.getTime() - LAST_LOADS_LOOKBACK_DAYS * 24 * MS_PER_HOUR) },
      },
      select: { exerciseId: true, sessionId: true, weight: true, reps: true, completedAt: true },
      orderBy: { completedAt: 'desc' },
      take: LAST_LOADS_MAX_SETS,
    }),
    db.readinessCheckin.findFirst({
      where: {
        userId,
        createdAt: { gte: new Date(now.getTime() - READINESS_RECENCY_HOURS * MS_PER_HOUR) },
      },
      orderBy: { createdAt: 'desc' },
      select: { readiness: true, sleepQuality: true, soreness: true },
    }),
  ]);

  // With a gym, only what the app's own "what my gym has" rule keeps
  // (lib/exercise-filters.ts): linked to an item of the gym, loaded there,
  // free weights the gym holds, bodyweight, or a type a saved gym cannot rule
  // out; never an exercise switched off for that gym.
  const inventory = gym ? buildGymInventory(gym) : null;
  const exercises = inventory
    ? catalog.filter((exercise) => isAvailableAtGym(exercise, inventory))
    : catalog;
  if (inventory && exercises.length === 0) {
    throw new TodayWorkoutError(
      422,
      'No exercise of your catalog is available at this gym.',
      'no_available_exercise',
    );
  }

  const recovery = computeMuscleRecovery(
    recoverySets.map((set) => ({
      muscleGroup: set.exercise.muscleGroup,
      completedAt: set.completedAt,
      isWarmup: set.isWarmup,
      durationSec: set.durationSec,
    })),
    now,
  );

  const context = buildTodayContext({
    minutes: request.minutes,
    focus: request.focus ?? null,
    profile: { goal: user?.goal ?? null, weeklyFrequency: user?.weeklyFrequency ?? null },
    recovery,
    readiness: checkin
      ? {
          readiness: checkin.readiness,
          sleepQuality: checkin.sleepQuality,
          soreness: numericMap(checkin.soreness),
        }
      : null,
    gym:
      gym && inventory
        ? {
            name: gym.name,
            hasDumbbells: inventory.hasDumbbells,
            hasBarbell: inventory.hasBarbell,
            equipment: gym.equipment.map((item) => ({
              name: item.name,
              equipmentType: item.equipmentType,
            })),
          }
        : null,
    exercises,
    lastTopSets: lastTopSets(loadSets, now),
  });

  const matched: readonly CatalogExercise[] = inventory ? context.availableExercises : catalog;
  return {
    context,
    gymConstrained: inventory !== null,
    exercises: matched,
    catalog: todayCatalog(matched),
  };
}

// soreness is stored as JSON: keep only a plain { group: number } map.
function numericMap(value: unknown): Record<string, number> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>).filter(
    (entry): entry is [string, number] => typeof entry[1] === 'number',
  );
  return entries.length > 0 ? Object.fromEntries(entries) : null;
}

// Validates the model's text against the contract and, with a gym, against
// the exercises listed for it. Throws LlmError (invalid_output) otherwise, so
// the caller never holds a workout that did not pass both checks.
export function validateTodayWorkout(
  text: string,
  plan: TodayWorkoutPlan,
): { workout: TodayWorkout; adjustments: TodayAdjustment[] } {
  const parsed = parseTodayWorkout(text, plan.catalog, plan.context.request.minutes);
  if (!parsed.ok) {
    throw new LlmError(
      502,
      `The generated session could not be parsed: ${parsed.error}`,
      'invalid_output',
      parsed.rule === 'invalid' ? detailOfIssue(parsed.issue) : { rule: parsed.rule },
    );
  }
  if (!plan.gymConstrained) {
    return {
      workout: withCatalogSpelling(parsed.workout, plan.exercises),
      adjustments: parsed.adjustments,
    };
  }

  const checked = restrictToAllowedExercises(parsed.workout, plan.exercises);
  if (!checked.ok) {
    throw new LlmError(
      502,
      'The generated session uses an exercise that is not available at the chosen gym.',
      'invalid_output',
      { field: `exercises.${checked.exerciseIndex}.name`, rule: 'not_in_gym' },
    );
  }
  return { workout: checked.workout, adjustments: parsed.adjustments };
}

export interface GeneratedTodayWorkout {
  programId: string;
  workoutId: string;
  name: string;
  exerciseCount: number;
  // Values the repair step moved into range before saving (issue #601 rule).
  adjustments: TodayAdjustment[];
}

// Generates today's session and saves it as an ordinary workout of the user's
// "Generated sessions" program. Nothing is written unless the model's answer
// passed every check.
export async function generateTodayWorkout(
  userId: string,
  request: TodayWorkoutRequest,
): Promise<GeneratedTodayWorkout> {
  const plan = await buildTodayWorkoutPlan(userId, request);
  const provider = getLlmProvider();
  const { text } = await provider.complete({
    system: TODAY_WORKOUT_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: todayUserMessage(plan.context) }],
    maxTokens: 4000,
  });
  const { workout, adjustments } = validateTodayWorkout(text, plan);
  const saved = await addWorkoutToGeneratedSessions(userId, workout);
  return { ...saved, name: workout.name, exerciseCount: workout.exercises.length, adjustments };
}
