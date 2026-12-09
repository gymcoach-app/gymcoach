import { notFound, redirect } from 'next/navigation';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/auth';
import { getLastPerformances, type LastPerformance } from '@/lib/last-performance';
import { lastDoneAtByExercise } from '@/lib/last-done';
import { READINESS_RECENCY_HOURS, type ReadinessSignal } from '@/lib/progression';
import { isDeloadActive } from '@/lib/deload';
import { getReturnToTrainingRecommendations } from '@/lib/return-to-training-history';
import { EffortScaleProvider } from '@/components/shared/effort-scale-provider';
import { DistanceUnitProvider } from '@/components/shared/distance-unit-provider';
import { cardioDistanceUnit } from '@/lib/cardio';
import { SessionRunner, type SerializedLastPerformance } from '@/components/session/session-runner';
import { liveSessionGymInclude } from '@/lib/session-gym-selection';
import { blockIndexByRow, occurrenceCounts } from '@/lib/exercise-blocks';
import { toRunnerExercises } from '@/lib/freestyle';

interface Props {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ programExerciseId?: string }>;
}

export default async function SessionRunPage(props: Props) {
  const params = await props.params;
  const searchParams = await props.searchParams;
  const auth = await requireSession();

  const session = await db.session.findFirst({
    where: { id: params.id, userId: auth.userId },
    include: {
      workout: {
        include: {
          program: { select: { id: true, name: true } },
          exercises: {
            orderBy: { order: 'asc' },
            include: { exercise: true },
          },
        },
      },
      // Freestyle sessions (issue #388) keep their own exercise list.
      exercises: { orderBy: { order: 'asc' }, include: { exercise: true } },
      sets: { orderBy: [{ exerciseId: 'asc' }, { setNumber: 'asc' }] },
      gym: { include: liveSessionGymInclude },
    },
  });

  if (!session) notFound();
  if (session.finishedAt) {
    // Session already finished: redirect to home. In LOT 8 we will point
    // to the session history page.
    redirect('/');
  }
  // A session without a workout is a freestyle session (issue #388): the
  // runner gets the session's own list in the shape of a workout. The same
  // path serves an open session whose workout was deleted, which starts from
  // an empty list instead of a 404.
  const freestyle = session.workout == null;
  const workout = session.workout ?? {
    id: '',
    programId: '',
    name: '',
    dayOfWeek: null,
    order: 0,
    draftId: null,
    program: null,
    exercises: toRunnerExercises(session.exercises),
  };

  const exerciseIds = workout.exercises.map((pe) => pe.exerciseId);
  // One extra lookup per block of a deliberately repeated exercise (issue
  // #429), so each block's "last session" and suggestion read its own sets.
  const rowBlocks = blockIndexByRow(workout.exercises);
  const counts = occurrenceCounts(workout.exercises);
  const blocks = workout.exercises.flatMap((pe) => {
    const block = rowBlocks.get(pe.id);
    return block == null
      ? []
      : [{ exerciseId: pe.exerciseId, block, occurrences: counts.get(pe.exerciseId) ?? 0 }];
  });
  const userPromise = db.user.findUnique({
    where: { id: auth.userId },
    select: {
      unit: true,
      distanceUnit: true,
      effortScale: true,
      deloadUntil: true,
      bodyweight: true,
    },
  });
  const [lastPerformances, user, latestCheckin, returnRecommendations, catalog] = await Promise.all([
    getLastPerformances(auth.userId, exerciseIds, session.id, blocks),
    userPromise,
    db.readinessCheckin.findFirst({
      where: { userId: auth.userId },
      orderBy: { createdAt: 'desc' },
    }),
    userPromise.then((resolvedUser) =>
      getReturnToTrainingRecommendations({
        userId: auth.userId,
        programExercises: workout.exercises,
        excludeSessionId: session.id,
        now: session.startedAt,
        bodyweight: resolvedUser?.bodyweight ?? null,
        gym: session.gym,
      }),
    ),
    // Catalog for the in-session exercise menu: only the fields it reads
    // (SessionCatalogExercise), not the whole row.
    db.exercise.findMany({
      where: { userId: auth.userId },
      orderBy: [{ muscleGroup: 'asc' }, { name: 'asc' }],
      select: {
        id: true,
        name: true,
        muscleGroup: true,
        category: true,
        usesBodyweight: true,
        defaultRestSec: true,
        isFavorite: true,
      },
    }),
  ]);

  const lastPerfRecord: Record<string, SerializedLastPerformance> = {};
  for (const [k, v] of lastPerformances) {
    lastPerfRecord[k] = serializePerf(v);
  }

  const readiness = buildReadinessSignal(latestCheckin);
  // Planned deload week (issue #112): resolved against the clock here so the
  // client never reasons about dates; an expired deloadUntil has no effect.
  const deloadActive = isDeloadActive(user?.deloadUntil ?? null, new Date());
  // "Last done N days ago" (issue #459), per exercise rather than per block:
  // it says how fresh the movement is. Dated by the session start, like the
  // "Last session ({date})" box next to it. Only the timestamp is sent: the
  // runner counts the days in the browser's zone after mount (review of #476),
  // since the server zone is not the lifter's and a cached page outlives the day.
  const lastDoneAt = lastDoneAtByExercise(exerciseIds, lastPerformances);

  return (
    <EffortScaleProvider scale={user?.effortScale ?? 'RIR'}>
      <DistanceUnitProvider unit={cardioDistanceUnit(user)}>
        <SessionRunner
          session={{ ...session, workout }}
          freestyle={freestyle}
          lastPerformances={lastPerfRecord}
          lastDoneAt={lastDoneAt}
          returnRecommendations={returnRecommendations}
          readiness={readiness}
          deloadActive={deloadActive}
          unit={user?.unit ?? 'KG'}
          initialProgramExerciseId={searchParams.programExerciseId}
          catalog={catalog}
          userId={auth.userId}
        />
      </DistanceUnitProvider>
    </EffortScaleProvider>
  );
}

// Turn the latest check-in into the readiness signal that drives the load
// suggestion. We only forward an in-window check-in; a stale one is dropped here
// so the client never has to reason about clocks (and the suggestion stays
// identical to the no-data path). Returns null when there is no usable signal.
function buildReadinessSignal(
  checkin: {
    readiness: number;
    soreness: unknown;
    createdAt: Date;
  } | null,
): ReadinessSignal | null {
  if (!checkin) return null;
  const ageHours = (Date.now() - checkin.createdAt.getTime()) / (1000 * 60 * 60);
  if (ageHours > READINESS_RECENCY_HOURS) return null;

  // soreness is stored as JSON; coerce defensively to a plain { group: 1-5 } map.
  let soreness: ReadinessSignal['soreness'] = null;
  if (
    checkin.soreness &&
    typeof checkin.soreness === 'object' &&
    !Array.isArray(checkin.soreness)
  ) {
    const entries = Object.entries(checkin.soreness as Record<string, unknown>).filter(
      ([, v]) => typeof v === 'number',
    ) as Array<[string, number]>;
    if (entries.length > 0) {
      soreness = Object.fromEntries(entries) as ReadinessSignal['soreness'];
    }
  }

  return { readiness: checkin.readiness, soreness, ageHours };
}

function serializePerf(p: LastPerformance): SerializedLastPerformance {
  return {
    sessionStartedAt: p.sessionStartedAt.toISOString(),
    sets: p.sets,
    maxWeight: p.maxWeight,
    repsAtMaxWeight: p.repsAtMaxWeight,
    cardio: p.cardio,
  };
}
