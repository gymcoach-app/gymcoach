import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';

// Saving a new order for the exercises of one workout (issue #557, MCP in
// #602). Shared by PUT /api/workouts/[id]/order (the program editor's move
// up/down and drag-and-drop) and the reorder_workout_exercises MCP tool, so
// both accept and refuse exactly the same lists.
//
// The list is the complete set of the workout's ProgramExercise ids, top to
// bottom; each row gets order 1..n and nothing else about it changes. The
// list must be exactly a permutation of the workout's current rows: a
// missing, extra, duplicated or foreign id (another workout's, another
// user's, unknown) is refused and nothing is written, so a client holding a
// stale list cannot corrupt the order - it reloads and tries again.
//
// This does NOT check that the members of a superset stay next to each other:
// the editor only ever moves a superset as one block, and the read side
// (lib/supersets buildSupersetView) pulls a group's members together at its
// first member's position whatever their stored order.

export const WORKOUT_NOT_FOUND_MESSAGE = 'Session not found.';
export const WORKOUT_ORDER_MISMATCH_MESSAGE =
  'The exercise list does not match this workout. Reload and retry.';

// True when `requested` holds every id of `current` exactly once and nothing
// else.
export function isWorkoutOrderPermutation(
  current: readonly string[],
  requested: readonly string[],
): boolean {
  const currentSet = new Set(current);
  return (
    requested.length === current.length &&
    new Set(requested).size === current.length &&
    requested.every((id) => currentSet.has(id))
  );
}

// 404 (ApiError) unless the workout exists and belongs to the user. The route
// calls it before reading the body, so a stranger's or unknown workout id is
// a 404 before any 400 about the body (issue #317).
export async function assertOwnedWorkout(userId: string, workoutId: string): Promise<void> {
  const workout = await db.workout.findFirst({
    where: { id: workoutId, program: { userId } },
    select: { id: true },
  });
  if (!workout) throw new ApiError(404, WORKOUT_NOT_FOUND_MESSAGE);
}

// Writes the order. Throws ApiError 404 for a workout the user does not own
// and ApiError 400 for a list that is not a permutation of its rows; in both
// cases nothing is written.
export async function saveWorkoutOrder(
  userId: string,
  workoutId: string,
  programExerciseIds: readonly string[],
): Promise<void> {
  await db.$transaction(async (tx) => {
    // Ownership and rows are read inside the transaction, so the check and
    // the writes see the same rows. Without the ownership probe, an empty
    // list would pass as a permutation of a foreign workout's (unseen) rows.
    const workout = await tx.workout.findFirst({
      where: { id: workoutId, program: { userId } },
      select: { id: true },
    });
    if (!workout) throw new ApiError(404, WORKOUT_NOT_FOUND_MESSAGE);

    const rows = await tx.programExercise.findMany({
      where: { workoutId, workout: { program: { userId } } },
      select: { id: true },
    });
    if (
      !isWorkoutOrderPermutation(
        rows.map((row) => row.id),
        programExerciseIds,
      )
    ) {
      throw new ApiError(400, WORKOUT_ORDER_MISMATCH_MESSAGE);
    }

    // Rows are written in id order, not list order, so two concurrent
    // reorders of one workout take their row locks in the same sequence and
    // cannot deadlock; the last one to commit wins as a whole.
    const position = new Map(programExerciseIds.map((id, index) => [id, index + 1]));
    for (const id of [...programExerciseIds].sort()) {
      await tx.programExercise.update({
        where: { id, workoutId, workout: { program: { userId } } },
        data: { order: position.get(id)! },
      });
    }
  });
}
