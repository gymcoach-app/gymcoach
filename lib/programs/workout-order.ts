import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { inTransaction, type DbClient } from '@/lib/db-transaction';
import { WORKOUT_ORDER_SPLITS_SUPERSET_MESSAGE } from '@/lib/supersets';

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
// The members of a superset must also stay next to each other (#602): an
// order that splits one is refused. The editor never sends such an order, as
// it moves a superset as one block (lib/supersets moveExerciseBlock,
// lib/programs/drag-reorder dropExerciseBlock); the rule is for API and MCP
// clients that build the list themselves, and for an editor whose rows are
// stale (a row paired or unpaired elsewhere): it then reloads.

export { WORKOUT_ORDER_SPLITS_SUPERSET_MESSAGE };
export const WORKOUT_NOT_FOUND_MESSAGE = 'Session not found.';
export const WORKOUT_ORDER_MISMATCH_MESSAGE =
  'The exercise list does not match this workout. Reload and retry.';

export interface WorkoutOrderRow {
  id: string;
  supersetGroup: number | null;
}

// True when, in `requested`, the members of every real superset sit next to
// each other. Same grouping rule as lib/supersets buildSupersetView: rows of
// the workout sharing a supersetGroup number form a superset only when there
// are at least two of them; null and singleton groups are standalone and may
// go anywhere. Ids unknown to `rows` are ignored (the permutation check
// refuses them).
export function keepsSupersetsTogether(
  rows: readonly WorkoutOrderRow[],
  requested: readonly string[],
): boolean {
  const memberCount = new Map<number, number>();
  for (const row of rows) {
    if (row.supersetGroup != null) {
      memberCount.set(row.supersetGroup, (memberCount.get(row.supersetGroup) ?? 0) + 1);
    }
  }
  const groupById = new Map<string, number>();
  for (const row of rows) {
    if (row.supersetGroup != null && (memberCount.get(row.supersetGroup) ?? 0) >= 2) {
      groupById.set(row.id, row.supersetGroup);
    }
  }

  // A group is closed once the list moves past it; meeting it again means
  // something else came between two of its members.
  const closed = new Set<number>();
  let current: number | undefined;
  for (const id of requested) {
    const group = groupById.get(id);
    if (group === current) continue;
    if (current !== undefined) closed.add(current);
    if (group !== undefined && closed.has(group)) return false;
    current = group;
  }
  return true;
}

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

// Writes the order. Throws ApiError 404 for a workout the user does not own,
// and ApiError 400 for a list that is not a permutation of its rows or that
// splits a superset; in every case nothing is written.
export async function saveWorkoutOrder(
  userId: string,
  workoutId: string,
  programExerciseIds: readonly string[],
  client: DbClient = db,
): Promise<void> {
  await inTransaction(client, async (tx) => {
    // Ownership and rows are read inside the transaction, and every write
    // repeats the workout and owner scope, so a row moved to another workout
    // or deleted in between fails the write and rolls everything back.
    // Without the ownership probe, an empty list would pass as a permutation
    // of a foreign workout's (unseen) rows. This is not a snapshot: under
    // READ COMMITTED a concurrent supersetGroup change (pairing or unpairing
    // a row) after the read can still leave a split order stored. That is
    // harmless, since buildSupersetView regroups a superset on read.
    const workout = await tx.workout.findFirst({
      where: { id: workoutId, program: { userId } },
      select: { id: true },
    });
    if (!workout) throw new ApiError(404, WORKOUT_NOT_FOUND_MESSAGE);

    const rows = await tx.programExercise.findMany({
      where: { workoutId, workout: { program: { userId } } },
      select: { id: true, supersetGroup: true },
    });
    if (
      !isWorkoutOrderPermutation(
        rows.map((row) => row.id),
        programExerciseIds,
      )
    ) {
      throw new ApiError(400, WORKOUT_ORDER_MISMATCH_MESSAGE);
    }
    if (!keepsSupersetsTogether(rows, programExerciseIds)) {
      throw new ApiError(400, WORKOUT_ORDER_SPLITS_SUPERSET_MESSAGE);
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
