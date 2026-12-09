import { NextResponse } from 'next/server';
import type { Exercise, Session, Set } from '@/lib/prisma-client';
import { Prisma } from '@/prisma/generated/client';
import { db } from '@/lib/db';
import { setCreateSchema, validateSetForCategory, type SetCreateInput } from '@/lib/schemas/set';
import { isSameKeyedSet, storedSetFields } from '@/lib/set-idempotency';
import { ApiError, handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { setAchievesGoal } from '@/lib/goals';
import { effectiveWeight } from '@/lib/stats';
import { resolveSetEquipmentSnapshot } from '@/lib/set-equipment';
import { effectiveSetBlock } from '@/lib/exercise-blocks';
import { addedSetCompletedAt } from '@/lib/session-edit';
import {
  lockExerciseGoal,
  lockOwnedSession,
  rederiveGoalAchievement,
  runSerializableSetTransaction,
} from '@/lib/goal-achievement';

interface Params {
  params: Promise<{ id: string }>;
}

// POST /api/sessions/[id]/sets: records a set in a session.
//
// A finished session only takes a set from a request that says `amend: true`
// (the history editor, issue #389). The live logger and its offline queue
// never send it, so a set queued offline is still refused once its session
// was finished. An amended set is not stamped "now": it is dated inside the
// session (lib/session-edit.ts), or it would become the latest performance of
// its exercise whatever the date of the session.
export async function POST(req: Request, props: Params) {
  const params = await props.params;
  try {
    const userId = await requireApiUserId();

    // Scoped reads (issue #317): ownership is part of each query, not a
    // separate comparison that a later edit could drop.
    const session = await db.session.findFirst({ where: { id: params.id, userId } });
    if (!session) {
      throw new ApiError(404, 'Session not found.');
    }
    const data = await parseJsonBody(req, setCreateSchema);
    const amend = data.amend === true;
    // A replay of a set already recorded under this key (issue #496) is
    // answered before the checks below: the first request may have finished
    // the work just before the session was closed, and its replay must still
    // learn that the set is saved rather than be refused.
    const clientKey = data.clientKey ?? null;
    if (clientKey) {
      const replay = await replayKeyedSet(userId, session, data, clientKey);
      if (replay) return replay;
    }
    if (session.finishedAt && !amend) {
      throw new ApiError(400, 'Session already finished.');
    }
    if (!session.finishedAt && amend) {
      throw new ApiError(409, 'This session is still in progress.');
    }

    // Validation: the exercise must belong to the user.
    const exercise = await db.exercise.findFirst({
      where: { id: data.exerciseId, userId },
    });
    if (!exercise) {
      throw new ApiError(400, 'Invalid exercise.');
    }

    // Cardio cross-field rule (issue #133): duration/distance only on CARDIO
    // exercises, and a cardio set requires a duration.
    const categoryError = validateSetForCategory(exercise.category, data);
    if (categoryError) {
      throw new ApiError(400, categoryError);
    }
    const isCardio = exercise.category === 'CARDIO';

    const block = await normalizedBlock(userId, session, data);

    const created = await (amend ? runSerializableSetTransaction : runLiveTransaction)(async (tx) => {
      // Amending a finished session. The session read above is only a first
      // answer: the window the set is dated in is read again here, under the
      // session's row lock (shared with PATCH /api/sessions/[id]), so a move
      // that runs at the same moment cannot leave the set dated in the window
      // the session just left, and a retried transaction reads it afresh.
      let completedAt: Date | undefined;
      let storedBlock = block;
      let setNumber = data.setNumber;
      if (amend) {
        const locked = await lockOwnedSession(tx, userId, session.id);
        if (!locked) throw new ApiError(404, 'Session not found.');
        if (!locked.finishedAt) {
          throw new ApiError(409, 'This session is still in progress.');
        }
        await lockExerciseGoal(tx, userId, data.exerciseId);
        const ownSets = { sessionId: session.id, session: { userId } };
        const lastSet = await tx.set.findFirst({
          where: ownSets,
          orderBy: { completedAt: 'desc' },
          select: { completedAt: true },
        });
        completedAt = addedSetCompletedAt({
          startedAt: locked.startedAt,
          finishedAt: locked.finishedAt,
          lastSetAt: lastSet?.completedAt ?? null,
        });

        const siblings = await tx.set.findMany({
          where: { ...ownSets, exerciseId: data.exerciseId },
          select: { setNumber: true, block: true },
        });
        // A block the session's sets already use is kept as asked, even when
        // the workout no longer repeats the exercise (or is gone): the new
        // set belongs with the ones the editor shows it next to.
        if (
          data.block != null &&
          storedBlock !== data.block &&
          siblings.some((row) => row.block === data.block)
        ) {
          storedBlock = data.block;
        }
        // The number is decided here rather than by the page: stored numbers
        // may have gaps (a deleted set) or repeat (an import). It is the one
        // after the highest of that block. Past MAX_SET_NUMBER, the bound of
        // every set this API and the imports accept, it is the lowest number
        // still free, so the session stays exportable and re-importable; with
        // none free the set is refused.
        const taken = new Set<number>();
        for (const row of siblings) {
          if ((row.block ?? 0) === (storedBlock ?? 0)) taken.add(row.setNumber);
        }
        setNumber = nextSetNumber(taken);
        if (setNumber === 0) {
          throw new ApiError(400, `An exercise holds at most ${MAX_SET_NUMBER} sets in a session.`);
        }
      }
      const equipmentSnapshot = await resolveSetEquipmentSnapshot(tx, {
        userId,
        sessionGymId: session.gymId,
        exerciseId: data.exerciseId,
        gymEquipmentId: data.gymEquipmentId,
      });
      const row = await tx.set.create({
        data: {
          ...(completedAt ? { completedAt } : {}),
          sessionId: params.id,
          // Normalized as lib/set-idempotency.ts describes (cardio sets store
          // weight 0 / reps 1), the same values a replay is compared with.
          ...storedSetFields(data, isCardio),
          ...equipmentSnapshot,
          setNumber,
          block: storedBlock,
          clientKey,
        },
      });
      if (amend) {
        // A set dated in the past may achieve a goal earlier than the set
        // that stamped it.
        await rederiveGoalAchievement(tx, userId, data.exerciseId, true);
      }
      return row;
    }).catch(async (createErr: unknown) => {
      // Two requests with one key raced past the replay check above, and the
      // unique index on (sessionId, clientKey) refused the second insert. The
      // first one's set is committed by now: answer as a replay of it.
      if (clientKey && isUniqueViolation(createErr)) {
        const replay = await replayKeyedSet(userId, session, data, clientKey);
        if (replay) return replay;
      }
      throw createErr;
    });
    if (created instanceof Response) return created;
    if (amend) {
      return NextResponse.json(created, { status: 201 });
    }
    // Best-effort: the set is already committed, so a failure here must never
    // fail the request (a 500 would make the offline sync retry the POST and
    // duplicate the set). An unstamped goal self-heals on the next achieving
    // set or on goal re-creation, which re-derives achievedAt from history.
    try {
      await stampGoalIfAchieved(userId, exercise, created);
    } catch (stampErr) {
      console.error('[api] goal achievement stamping failed:', stampErr);
    }

    return NextResponse.json(created, { status: 201 });
  } catch (err) {
    return handleApiError(err);
  }
}

// Block of a repeated exercise (issue #429): stored only when the session's
// workout holds this exercise more than once, normalized into range, so a
// single-occurrence exercise always stores NULL as before.
async function normalizedBlock(
  userId: string,
  session: Pick<Session, 'workoutId'>,
  data: SetCreateInput,
): Promise<number | null> {
  const occurrences = session.workoutId
    ? await db.programExercise.count({
        // Ownership in the query scope itself (issue #317): the session is
        // the user's, and so must the workout whose rows are counted.
        where: {
          workoutId: session.workoutId,
          exerciseId: data.exerciseId,
          workout: { program: { userId } },
        },
      })
    : 0;
  return occurrences > 1 ? effectiveSetBlock(data.block, occurrences) : null;
}

// The answer to a request whose client key already recorded a set in this
// session (issue #496), or null when none did. The same set (see
// lib/set-idempotency.ts) is answered with the stored row and 200, and
// nothing is written, so a goal it stamped is not stamped again. A different
// payload under that key is a 409 naming the stored set: the offline queue
// then applies its newer values to that set (lib/sync.ts) instead of
// recording a second one.
async function replayKeyedSet(
  userId: string,
  session: Pick<Session, 'id'>,
  data: SetCreateInput,
  clientKey: string,
): Promise<NextResponse | null> {
  const existing = await db.set.findFirst({
    where: { sessionId: session.id, clientKey, session: { userId } },
  });
  if (!existing) return null;
  const conflict = () =>
    NextResponse.json(
      { error: 'Another set was already recorded with this client key.', existingId: existing.id },
      { status: 409 },
    );
  if (existing.exerciseId !== data.exerciseId) return conflict();
  const exercise = await db.exercise.findFirst({
    where: { id: data.exerciseId, userId },
    select: { category: true },
  });
  if (!exercise) return conflict();
  const amend = data.amend === true;
  // The requested block, not one recomputed from the workout: the program
  // may have been edited since the first send (see blockFitsRequest).
  const incoming = {
    ...storedSetFields(data, exercise.category === 'CARDIO'),
    block: data.block ?? null,
  };
  return isSameKeyedSet(existing, incoming, amend)
    ? NextResponse.json(existing, { status: 200 })
    : conflict();
}

// A unique index refused the insert. The only one on Set is
// (sessionId, clientKey), so on a keyed request this is a replay that lost
// the race.
function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}

// The set number of a set added to a finished session, 0 when none is left.
const MAX_SET_NUMBER = 50;
function nextSetNumber(taken: ReadonlySet<number>): number {
  let highest = 0;
  for (const value of taken) if (value > highest) highest = value;
  if (highest < MAX_SET_NUMBER) return highest + 1;
  for (let candidate = 1; candidate <= MAX_SET_NUMBER; candidate += 1) {
    if (!taken.has(candidate)) return candidate;
  }
  return 0;
}

// The live path keeps its plain transaction (default isolation, no retry).
function runLiveTransaction<T>(operation: (tx: Prisma.TransactionClient) => Promise<T>): Promise<T> {
  return db.$transaction(operation);
}

// Per-exercise goal (issue #90): when a freshly logged working set meets an
// unachieved goal's target, stamp achievedAt with the set's completedAt
// (deterministic - the same instant the goal-creation path would derive).
// Comparison runs on the effective load (bodyweight + added load for
// bodyweight exercises), consistent with lib/stats.
async function stampGoalIfAchieved(userId: string, exercise: Exercise, set: Set): Promise<void> {
  if (set.isWarmup) return;
  const goal = await db.exerciseGoal.findUnique({
    where: { userId_exerciseId: { userId, exerciseId: exercise.id } },
  });
  if (!goal || goal.achievedAt) return;

  let weight = set.weight;
  if (exercise.usesBodyweight) {
    const user = await db.user.findUnique({
      where: { id: userId },
      select: { bodyweight: true },
    });
    weight = effectiveWeight(set.weight, true, user?.bodyweight);
  }
  if (setAchievesGoal({ weight, reps: set.reps, isWarmup: set.isWarmup }, goal)) {
    await db.exerciseGoal.update({
      where: { id: goal.id },
      data: { achievedAt: set.completedAt },
    });
  }
}
