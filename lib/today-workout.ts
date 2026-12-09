import { randomUUID } from 'node:crypto';
import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { buildGymInventory, isAvailableAtGym } from '@/lib/exercise-filters';
import { getLlmProvider, LlmError } from '@/lib/llm';
import { detailOfIssue } from '@/lib/llm/output-detail';
import { computeMuscleRecovery, recoveryWindowStart } from '@/lib/muscle-recovery';
import {
  addWorkoutToGeneratedSessions,
  findGeneratedSessionWorkout,
  lockGeneratedSessions,
} from '@/lib/program-generation';
import { READINESS_RECENCY_HOURS } from '@/lib/progression';
import { TODAY_WORKOUT_SYSTEM_PROMPT } from '@/lib/prompts/program-system-prompt';
import {
  parseTodayWorkout,
  restrictToAllowedExercises,
  todayCatalog,
  withCatalogSpelling,
  type TodayCatalog,
  type TodayAdjustment,
  type TodayStartRequest,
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
    public code: 'no_available_exercise' | 'not_in_gym',
  ) {
    super(status, message);
  }
}

export interface TodayWorkoutPlan {
  context: TodayContext;
  // True when a gym was chosen: the answer may then only name listed exercises.
  gymConstrained: boolean;
  // The user's whole catalog by name (the context lists only a part of it):
  // it decides what is cardio when the answer is repaired, as it does when
  // the workout is saved (issue #558).
  catalog: TodayCatalog;
}

// The user's catalog and, with a gym, the part of it available there.
// Throws ApiError 404 when `gymId` is not one of the user's gyms, before
// anything about that gym is read, and TodayWorkoutError 422 when the gym
// offers none of the catalog. Shared by the draft and the Start step, which
// checks the draft it is sent again.
async function loadTodayExercises(userId: string, gymId: string | null) {
  const [gym, catalog] = await Promise.all([
    gymId
      ? db.gym.findFirst({
          where: { id: gymId, userId },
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
      : null,
    db.exercise.findMany({
      where: { userId },
      select: { id: true, name: true, muscleGroup: true, category: true, equipmentType: true },
      orderBy: { name: 'asc' },
    }),
  ]);
  if (gymId && !gym) throw new ApiError(404, 'Gym not found.');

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
  return { gym, inventory, catalog, exercises };
}

// Loads what the model needs and shapes it (issue #539). Throws ApiError 404
// when `gymId` is not one of the user's gyms: the ownership check, done before
// anything about that gym is read.
export async function buildTodayWorkoutPlan(
  userId: string,
  request: TodayWorkoutRequest,
  now: Date = new Date(),
): Promise<TodayWorkoutPlan> {
  const { gym, inventory, catalog, exercises } = await loadTodayExercises(
    userId,
    request.gymId ?? null,
  );
  const [user, recoverySets, loadSets, checkin] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: { goal: true, weeklyFrequency: true },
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
        completedAt: {
          gte: new Date(now.getTime() - LAST_LOADS_LOOKBACK_DAYS * 24 * MS_PER_HOUR),
        },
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

  return { context, gymConstrained: inventory !== null, catalog: todayCatalog(catalog) };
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
  const parsed = parseTodayWorkout(text, plan.catalog);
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
      workout: withCatalogSpelling(parsed.workout, plan.context.availableExercises),
      adjustments: parsed.adjustments,
    };
  }

  const checked = restrictToAllowedExercises(parsed.workout, plan.context.availableExercises);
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

// A drafted session (issue #611): shown to the lifter before anything is
// saved. `draftId` is the idempotency key of its Start step.
export interface TodayWorkoutDraft {
  draftId: string;
  workout: TodayWorkout;
  // Values the repair step moved into range (issue #601 rule).
  adjustments: TodayAdjustment[];
}

// Drafts today's session. Writes nothing: the lifter sees the draft first and
// saves it with startTodayWorkout. The call is marked with its task so the
// demo provider routes on it, not on the prompt's wording (issue #611).
export async function draftTodayWorkout(
  userId: string,
  request: TodayWorkoutRequest,
): Promise<TodayWorkoutDraft> {
  const plan = await buildTodayWorkoutPlan(userId, request);
  const provider = getLlmProvider();
  const { text } = await provider.complete({
    system: TODAY_WORKOUT_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: todayUserMessage(plan.context) }],
    maxTokens: 4000,
    task: 'today-workout',
  });
  const { workout, adjustments } = validateTodayWorkout(text, plan);
  return { draftId: randomUUID(), workout, adjustments };
}

export interface StartedTodayWorkout {
  sessionId: string;
  programId: string;
  workoutId: string;
  // True when this draft had already been saved by an earlier Start: nothing
  // new was saved and the session of that first Start is returned.
  replayed: boolean;
}

// Saves a drafted session in the generated sessions program and starts it, in
// one transaction (issue #611): either both the workout and its session
// exist, or neither. A retry with the same draft id (a lost response, a
// double click) saves nothing new and returns the session of the first Start,
// or starts one on that workout if that session was deleted.
//
// The draft comes back from the client, so it is checked again as if it came
// from the model: the strict schema (the route), the gym's exercises when a
// gym is given, the catalog's spelling otherwise, and the catalog's cardio
// rule when its rows are written (createGeneratedProgramExercise).
export async function startTodayWorkout(
  userId: string,
  request: TodayStartRequest,
): Promise<StartedTodayWorkout> {
  const gymId = request.gymId ?? null;
  const { inventory, exercises } = await loadTodayExercises(userId, gymId);
  // Null when an exercise is not available at the chosen gym. Refused only
  // when this draft was not saved yet: a retry returns the first Start's
  // session even if the gym changed in between.
  const workout: TodayWorkout | null = inventory
    ? (() => {
        const checked = restrictToAllowedExercises(request.workout, exercises);
        return checked.ok ? checked.workout : null;
      })()
    : withCatalogSpelling(request.workout, exercises);

  // The session's gym: the one chosen, else the active one, as POST
  // /api/sessions picks it. The active gym is a reference the user owns.
  const sessionGymId =
    gymId ??
    (await db.user.findUnique({ where: { id: userId }, select: { activeGymId: true } }))
      ?.activeGymId ??
    null;

  return db.$transaction(async (tx) => {
    await lockGeneratedSessions(tx, userId);
    const saved = await findGeneratedSessionWorkout(tx, userId, request.draftId);
    if (saved) {
      const session = await tx.session.findFirst({
        where: { userId, workoutId: saved.id },
        orderBy: { startedAt: 'desc' },
        select: { id: true },
      });
      const sessionId =
        session?.id ??
        (
          await tx.session.create({
            data: { userId, workoutId: saved.id, programId: saved.programId, gymId: sessionGymId },
            select: { id: true },
          })
        ).id;
      return { sessionId, programId: saved.programId, workoutId: saved.id, replayed: true };
    }
    if (!workout) {
      throw new TodayWorkoutError(
        422,
        'An exercise of this session is not available at the chosen gym.',
        'not_in_gym',
      );
    }

    const { programId, workoutId } = await addWorkoutToGeneratedSessions(
      tx,
      userId,
      workout,
      request.draftId,
    );
    const session = await tx.session.create({
      data: { userId, workoutId, programId, gymId: sessionGymId },
      select: { id: true },
    });
    return { sessionId: session.id, programId, workoutId, replayed: false };
  });
}
