import type { Prisma } from '@/lib/prisma-client';

// Serializes the writers that check "is this exercise already in the
// workout?" before adding one (issues #379, #426): the REST add and exercise
// swap, and the MCP add_program_exercise. A unique index cannot hold that rule,
// because a generated program may still program an exercise twice in a
// workout (blocks, issue #429), so each writer takes this lock first, then
// reads.
//
// It rewrites the workout row to the same value, which holds the row lock
// until the transaction ends:
// - at READ COMMITTED, a second writer waits here, then its check (a new
//   statement) reads the row the first one committed;
// - at REPEATABLE READ (an MCP write confirmed with a preview token, issue
//   #629), the snapshot was taken before this statement, so a check could miss
//   a row committed since; the rewrite of a row another writer rewrote after
//   that snapshot fails with a serialization error instead, which the MCP
//   layer reports as a preview conflict.
// The other side of the same rule: any write to this row (a rename, a day
// change, another add) committed after a confirming call's snapshot voids
// that call's preview, even when it did not touch the workout's exercises.
// That is a preview conflict the agent can resolve by previewing again.
// Call it inside the transaction that also runs the check and the write, after
// the ownership check of the workout.
export async function lockWorkoutExercises(
  tx: Prisma.TransactionClient,
  workoutId: string,
): Promise<void> {
  await tx.$executeRaw`UPDATE "Workout" SET "order" = "order" WHERE "id" = ${workoutId}`;
}
