// Compact model context for "Plan today for me" (issue #539). Pure: the route
// loads the rows, this module shapes them. Nothing here reads the database or
// the clock, so the payload is unit-tested from fixtures.

import type {
  EquipmentType,
  ExerciseCategory,
  MuscleGroup,
  TrainingGoal,
} from '@/lib/prisma-client';
import type { GymAvailability } from '@/lib/exercise-filters';
import { type MuscleRecoveryMap, rankByRecovery } from '@/lib/muscle-recovery';
import { TODAY_FOCUS_MUSCLES, type TodayFocus } from '@/lib/schemas/today-workout';

// The most exercises listed for the model. A catalog larger than this keeps
// its exercises for the focus and for the most recovered muscle groups.
export const TODAY_MAX_LISTED_EXERCISES = 150;

// The most equipment items of the gym named in the context.
export const TODAY_MAX_LISTED_EQUIPMENT = 60;

const MS_PER_DAY = 24 * 60 * 60 * 1000;

export interface TodayExerciseRow {
  id: string;
  name: string;
  muscleGroup: MuscleGroup;
  category: ExerciseCategory;
  equipmentType: EquipmentType;
  // With a gym, what the gym says of the exercise (todayAvailability).
  availability?: TodayExerciseAvailability;
}

// What the chosen gym says of an exercise it offers (issue #611), from the
// app's own rule (gymAvailability, lib/exercise-filters.ts):
// - confirmed: linked to an item of the gym, loaded there, or free weights
//   the gym holds;
// - bodyweight: needs nothing from the gym;
// - unknown: a machine, cable, cardio or other exercise a saved gym cannot
//   rule out (a gym saved from the settings lists no machines), so it may
//   not be there.
// The prompt and the demo draft prefer confirmed and bodyweight exercises.
export type TodayExerciseAvailability = 'confirmed' | 'bodyweight' | 'unknown';

// Null for an exercise the gym does not offer: it is never listed.
export function todayAvailability(
  availability: GymAvailability,
): TodayExerciseAvailability | null {
  switch (availability) {
    case 'available':
      return 'confirmed';
    case 'no-equipment':
      return 'bodyweight';
    case 'unknown':
      return 'unknown';
    case 'excluded':
    case 'missing':
      return null;
  }
}

// Listing order among exercises of one muscle group: the sure ones first, so
// a capped list keeps them.
const AVAILABILITY_RANK: Record<TodayExerciseAvailability, number> = {
  confirmed: 0,
  bodyweight: 1,
  unknown: 2,
};

function availabilityRank(availability: TodayExerciseAvailability | undefined): number {
  return availability === undefined ? 0 : AVAILABILITY_RANK[availability];
}

// A working strength set of the lookback window, any order.
export interface TodayLoadSetRow {
  exerciseId: string;
  sessionId: string;
  weight: number;
  reps: number;
  completedAt: Date;
}

export interface LastTopSet {
  weightKg: number;
  reps: number;
  daysAgo: number;
}

// For each exercise, the heaviest set (most reps on a tie) of the most recent
// session that holds it.
export function lastTopSets(sets: readonly TodayLoadSetRow[], now: Date): Map<string, LastTopSet> {
  const latest = new Map<string, { sessionId: string; at: number }>();
  for (const set of sets) {
    const at = set.completedAt.getTime();
    const seen = latest.get(set.exerciseId);
    if (!seen || at > seen.at) latest.set(set.exerciseId, { sessionId: set.sessionId, at });
  }
  const out = new Map<string, LastTopSet>();
  for (const set of sets) {
    const session = latest.get(set.exerciseId);
    if (!session || session.sessionId !== set.sessionId) continue;
    const best = out.get(set.exerciseId);
    if (
      !best ||
      set.weight > best.weightKg ||
      (set.weight === best.weightKg && set.reps > best.reps)
    ) {
      out.set(set.exerciseId, {
        weightKg: set.weight,
        reps: set.reps,
        daysAgo: Math.max(0, Math.floor((now.getTime() - session.at) / MS_PER_DAY)),
      });
    }
  }
  return out;
}

export interface TodayContextInput {
  minutes: number;
  focus: TodayFocus | null;
  profile: { goal: TrainingGoal | null; weeklyFrequency: number | null };
  recovery: MuscleRecoveryMap;
  readiness: {
    readiness: number;
    sleepQuality: number;
    soreness: Record<string, number> | null;
  } | null;
  // The chosen gym, or null when the session is not tied to one.
  gym: {
    name: string;
    hasDumbbells: boolean;
    hasBarbell: boolean;
    equipment: Array<{ name: string; equipmentType: EquipmentType }>;
  } | null;
  // Exercises the lifter can do today (already filtered by the gym).
  exercises: readonly TodayExerciseRow[];
  lastTopSets: ReadonlyMap<string, LastTopSet>;
}

export interface TodayContextExercise {
  name: string;
  muscleGroup: MuscleGroup;
  category: ExerciseCategory;
  equipmentType: EquipmentType;
  // Only when a gym was chosen.
  availability?: TodayExerciseAvailability;
  lastTopSet?: LastTopSet;
}

export interface TodayContext {
  request: { minutes: number; focus: TodayFocus | null; gymConstrained: boolean };
  profile: TodayContextInput['profile'];
  recovery: MuscleRecoveryMap;
  readiness: TodayContextInput['readiness'];
  gym: TodayContextInput['gym'];
  availableExercises: TodayContextExercise[];
}

// Orders the exercises (focus first, then the most recovered muscle group,
// then, with a gym, the sure ones before the unknown, then by name) and caps
// the list. No ids leave the server: the model names exercises, and the
// route matches the names back.
export function buildTodayContext(input: TodayContextInput): TodayContext {
  const rank = new Map(rankByRecovery(input.recovery).map((group, index) => [group, index]));
  const focusGroups = new Set<MuscleGroup>(input.focus ? TODAY_FOCUS_MUSCLES[input.focus] : []);
  const inFocus = (group: MuscleGroup) => (focusGroups.size === 0 || focusGroups.has(group) ? 0 : 1);

  const ordered = [...input.exercises].sort(
    (a, b) =>
      inFocus(a.muscleGroup) - inFocus(b.muscleGroup) ||
      (rank.get(a.muscleGroup) ?? 0) - (rank.get(b.muscleGroup) ?? 0) ||
      availabilityRank(a.availability) - availabilityRank(b.availability) ||
      a.name.localeCompare(b.name, 'en'),
  );

  return {
    request: { minutes: input.minutes, focus: input.focus, gymConstrained: input.gym !== null },
    profile: input.profile,
    recovery: input.recovery,
    readiness: input.readiness,
    gym: input.gym
      ? { ...input.gym, equipment: input.gym.equipment.slice(0, TODAY_MAX_LISTED_EQUIPMENT) }
      : null,
    availableExercises: ordered.slice(0, TODAY_MAX_LISTED_EXERCISES).map((exercise) => {
      const last = input.lastTopSets.get(exercise.id);
      return {
        name: exercise.name,
        muscleGroup: exercise.muscleGroup,
        category: exercise.category,
        equipmentType: exercise.equipmentType,
        ...(input.gym && exercise.availability ? { availability: exercise.availability } : {}),
        ...(last ? { lastTopSet: last } : {}),
      };
    }),
  };
}

// The user message: the context as compact JSON after a fixed marker line.
export const TODAY_CONTEXT_MARKER = 'Context (JSON):';

export function todayUserMessage(context: TodayContext): string {
  return `Plan today's session.\n\n${TODAY_CONTEXT_MARKER}\n${JSON.stringify(context)}`;
}
