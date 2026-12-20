import { z } from 'zod';
import { ApiError } from '@/lib/api';
import {
  lockExerciseGoal,
  lockOwnedSession,
  rederiveGoalAchievement,
} from '@/lib/goal-achievement';
import { addPreviewRows } from '@/lib/mcp/write-preview';
import type { Prisma } from '@/lib/prisma-client';
import { databaseIdSchema } from '@/lib/schemas/gym-equipment';

export const editHistoricalStrengthSetInput = z.object({
  sessionId: databaseIdSchema.describe('The finished session ID from get_session.'),
  setId: databaseIdSchema.describe('The set ID from that session.'),
  changes: z
    .object({
      // Same bounds as the history editor, without coercion.
      weight: z.number().min(0).max(500).optional(),
      reps: z.number().int().min(0).max(100).optional(),
      rir: z.number().int().min(0).max(5).nullable().optional(),
    })
    .strict()
    .refine(
      ({ weight, reps, rir }) => weight !== undefined || reps !== undefined || rir !== undefined,
      { message: 'Provide weight, reps or rir.' },
    )
    .describe('Correct only these fields. Omit a field to keep it. Null clears RIR only.'),
});
type Input = z.infer<typeof editHistoricalStrengthSetInput>;

async function target(tx: Prisma.TransactionClient, userId: string, input: Input) {
  const set = await tx.set.findFirst({
    where: {
      id: input.setId,
      sessionId: input.sessionId,
      session: { userId },
      exercise: { userId },
    },
    select: {
      id: true,
      sessionId: true,
      exerciseId: true,
      weight: true,
      reps: true,
      rir: true,
      completedAt: true,
      isWarmup: true,
      session: { select: { id: true, startedAt: true, finishedAt: true } },
      exercise: { select: { id: true, category: true, usesBodyweight: true } },
    },
  });
  if (!set) throw new ApiError(404, 'Set not found.');
  if (!set.session.finishedAt || set.session.finishedAt.getTime() > Date.now()) {
    throw new ApiError(409, 'Only past finished sessions can be corrected.');
  }
  if (set.exercise.category === 'CARDIO')
    throw new ApiError(400, 'Only strength sets can be corrected.');
  return set;
}

export async function captureHistoricalStrengthSet(
  tx: Prisma.TransactionClient,
  userId: string,
  input: Input,
) {
  const { session, exercise, ...set } = await target(tx, userId, input);
  const snapshot = addPreviewRows({}, 'set', [set]);
  addPreviewRows(snapshot, 'session', [session]);
  addPreviewRows(snapshot, 'exercise', [exercise]);
  if (input.changes.weight === undefined && input.changes.reps === undefined) return snapshot;
  const goal = await tx.exerciseGoal.findUnique({
    where: { userId_exerciseId: { userId, exerciseId: set.exerciseId } },
    select: { id: true, achievedAt: true, targetWeight: true, targetReps: true },
  });
  if (!goal) return snapshot;
  addPreviewRows(snapshot, 'exerciseGoal', [goal]);
  const [sets, bodyweight] = await Promise.all([
    tx.set.findMany({
      where: {
        id: { not: set.id },
        exerciseId: set.exerciseId,
        isWarmup: false,
        session: { userId },
      },
      select: { id: true, weight: true, reps: true, completedAt: true },
    }),
    exercise.usesBodyweight
      ? tx.user.findUnique({ where: { id: userId }, select: { id: true, bodyweight: true } })
      : null,
  ]);
  addPreviewRows(snapshot, 'goalInputs', sets);
  if (bodyweight) addPreviewRows(snapshot, 'bodyweight', [bodyweight]);
  return snapshot;
}

export async function editHistoricalStrengthSet(
  tx: Prisma.TransactionClient,
  userId: string,
  input: Input,
) {
  // History editor lock order: owned session, set, exercise goal.
  if (!(await lockOwnedSession(tx, userId, input.sessionId)))
    throw new ApiError(404, 'Set not found.');
  await tx.$queryRaw`SELECT id FROM "Set" WHERE id = ${input.setId} AND "sessionId" = ${input.sessionId} FOR UPDATE`;
  const set = await target(tx, userId, input);
  const { weight, reps, rir } = input.changes;
  const affectsGoal =
    (weight !== undefined && weight !== set.weight) || (reps !== undefined && reps !== set.reps);
  if (!affectsGoal && (rir === undefined || rir === set.rir)) {
    return {
      saved: false,
      set: {
        id: set.id,
        sessionId: set.sessionId,
        weight: set.weight,
        reps: set.reps,
        rir: set.rir,
      },
    };
  }
  if (affectsGoal) await lockExerciseGoal(tx, userId, set.exerciseId);
  const row = await tx.set.update({
    where: { id: set.id, sessionId: input.sessionId, session: { userId }, exercise: { userId } },
    data: input.changes,
    select: { id: true, sessionId: true, weight: true, reps: true, rir: true },
  });
  if (affectsGoal) await rederiveGoalAchievement(tx, userId, set.exerciseId, true);
  return { saved: true, set: row };
}
