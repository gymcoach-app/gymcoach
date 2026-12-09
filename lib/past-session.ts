import { ApiError } from '@/lib/api';
import type { DbClient } from '@/lib/db-transaction';
import { endsInFuture } from '@/lib/session-edit';

// Server-side rules of a past session (issue #389), shared by every writer
// that logs one: POST /api/sessions/past and the MCP log_session tool
// (issue #331). The input is already parsed by pastSessionSchema's fields.

export interface PastSessionTargetInput {
  workoutId?: string | null;
  // undefined falls back on the active gym, as a live start does; null says
  // "no gym" and is kept as that.
  gymId?: string | null;
  startedAt: Date;
  durationMin: number;
}

export interface PastSessionTarget {
  workout: { id: string; programId: string } | null;
  gymId: string | null;
  finishedAt: Date;
}

// Checks the window and the ownership of every id the session refers to, and
// returns what the session row is created from. Throws an ApiError: 400 for a
// session in the future or a gym that is not the user's, 404 for a workout
// that is not the user's (a foreign id reads exactly like a missing one).
export async function resolvePastSessionTarget(
  client: DbClient,
  userId: string,
  data: PastSessionTargetInput,
  now: Date = new Date(),
): Promise<PastSessionTarget> {
  const finishedAt = new Date(data.startedAt.getTime() + data.durationMin * 60 * 1000);
  if (endsInFuture(finishedAt, now)) {
    throw new ApiError(400, 'A session cannot be in the future.');
  }

  const workout = data.workoutId
    ? await client.workout.findFirst({
        where: { id: data.workoutId, program: { userId } },
        select: { id: true, programId: true },
      })
    : null;
  if (data.workoutId && !workout) {
    throw new ApiError(404, 'Workout not found.');
  }

  const gymId =
    data.gymId !== undefined
      ? data.gymId
      : ((await client.user.findUnique({ where: { id: userId }, select: { activeGymId: true } }))
          ?.activeGymId ?? null);
  if (gymId) {
    const gym = await client.gym.findFirst({ where: { id: gymId, userId }, select: { id: true } });
    if (!gym) throw new ApiError(400, 'Invalid gym.');
  }

  return { workout, gymId, finishedAt };
}
