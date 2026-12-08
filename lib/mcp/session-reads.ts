import { db } from '@/lib/db';
import {
  MCP_NAME_MAX_CHARS,
  MCP_SESSION_LIST_DEFAULT_LIMIT,
  MCP_SESSION_LIST_MAX_LIMIT,
  MCP_SESSION_MAX_SETS,
  MCP_SESSION_NOTES_MAX_CHARS,
  MCP_SET_NOTES_MAX_CHARS,
} from '@/lib/mcp/limits';

// ============================================================
// Read-only session tools of the MCP server (issue #331)
// ============================================================
// list_sessions and get_session give an external agent the workout history
// the web app shows on /history: which sessions exist and what was logged in
// one of them. Every query carries the token owner's userId in its where, so
// an id that belongs to someone else reads exactly like an id that does not
// exist. Values are returned as stored: kilograms, seconds, meters, km/h.
// The pace and heart rate tracks of a watch recording (Session.hrTrack,
// Set.track) and the equipment load snapshot are left out: they are large
// JSON blobs, and the summary numbers next to them are returned.

export interface SessionListQuery {
  from?: Date;
  to?: Date;
  finishedOnly?: boolean;
  limit?: number;
  cursor?: string;
}

const sessionHeaderSelect = {
  id: true,
  startedAt: true,
  finishedAt: true,
  freestyle: true,
  workout: { select: { id: true, name: true } },
  program: { select: { id: true, name: true } },
  gym: { select: { id: true, name: true } },
} as const;

interface SessionHeaderRow {
  id: string;
  startedAt: Date;
  finishedAt: Date | null;
  freestyle: boolean;
  workout: { id: string; name: string } | null;
  program: { id: string; name: string } | null;
  gym: { id: string; name: string } | null;
}

// The fields list_sessions and get_session share. durationSec is the time
// between start and finish, null while the session is still in progress.
function sessionHeader(row: SessionHeaderRow) {
  return {
    id: row.id,
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    finished: row.finishedAt != null,
    durationSec: row.finishedAt
      ? Math.max(0, Math.round((row.finishedAt.getTime() - row.startedAt.getTime()) / 1000))
      : null,
    // A session has no name of its own: it is named after its workout. Null
    // for a freestyle session, an imported one, or one whose workout was
    // deleted.
    workout: named(row.workout),
    program: named(row.program),
    freestyle: row.freestyle,
    gym: named(row.gym),
  };
}

// Free text is cut to the length the app's own forms accept. The forms cap
// what a user types, but an import writes notes and names of any length, and
// one call must not return megabytes of them. A cut value ends with "...".
function capText(value: string, max: number): { text: string; truncated: boolean } {
  return value.length > max
    ? { text: `${value.slice(0, max)}...`, truncated: true }
    : { text: value, truncated: false };
}

function capName(value: string): string {
  return capText(value, MCP_NAME_MAX_CHARS).text;
}

function named(row: { id: string; name: string } | null) {
  return row ? { id: row.id, name: capName(row.name) } : null;
}

// Notes under `notes`, with notesTruncated: true next to them only when they
// were cut. Null notes stay null.
function cappedNotes(notes: string | null, max: number) {
  if (notes == null) return { notes: null };
  const { text, truncated } = capText(notes, max);
  return truncated ? { notes: text, notesTruncated: true } : { notes: text };
}

export async function listOwnedSessions(userId: string, input: SessionListQuery = {}) {
  if (input.from && input.to && input.from.getTime() > input.to.getTime()) {
    throw new Error('list_sessions requires from to be before to.');
  }
  const limit = Math.max(
    1,
    Math.min(MCP_SESSION_LIST_MAX_LIMIT, input.limit ?? MCP_SESSION_LIST_DEFAULT_LIMIT),
  );

  const where = {
    userId,
    ...(input.from || input.to ? { startedAt: { gte: input.from, lte: input.to } } : {}),
    ...(input.finishedOnly ? { finishedAt: { not: null } } : {}),
  };

  // The cursor is a session id, and it must be a row of the list being paged:
  // the owner's, and inside the same filters. Prisma positions a cursor by
  // its row's sort values, so a foreign id would page the caller's own
  // sessions from a stranger's start time, and an own session outside the
  // filters (a cursor reused with another date range or finishedOnly) would
  // make skip: 1 drop a row that was never returned. Both get one answer.
  if (input.cursor) {
    const anchor = await db.session.findFirst({
      where: { ...where, id: input.cursor },
      select: { id: true },
    });
    if (!anchor) {
      throw new Error(
        'Unknown cursor for these filters. Repeat the from, to and finishedOnly of the previous page, or call list_sessions again without a cursor.',
      );
    }
  }

  const rows = await db.session.findMany({
    where,
    // Newest first; the id breaks ties so two sessions started at the same
    // instant (an import) keep one order from page to page.
    orderBy: [{ startedAt: 'desc' }, { id: 'desc' }],
    take: limit + 1,
    ...(input.cursor ? { cursor: { id: input.cursor }, skip: 1 } : {}),
    select: sessionHeaderSelect,
  });
  const page = rows.slice(0, limit);

  // One grouped count for the whole page: a row per (session, exercise) with
  // its number of sets, instead of loading the sets themselves.
  const perExercise = page.length
    ? await db.set.groupBy({
        by: ['sessionId', 'exerciseId'],
        where: { sessionId: { in: page.map((row) => row.id) }, session: { userId } },
        _count: { _all: true },
      })
    : [];
  const counts = new Map<string, { exerciseCount: number; setCount: number }>();
  for (const group of perExercise) {
    const entry = counts.get(group.sessionId) ?? { exerciseCount: 0, setCount: 0 };
    entry.exerciseCount += 1;
    entry.setCount += group._count._all;
    counts.set(group.sessionId, entry);
  }

  return {
    sessions: page.map((row) => ({
      ...sessionHeader(row),
      // Exercises with at least one logged set, and every logged set (warm-up
      // and cardio sets included).
      exerciseCount: counts.get(row.id)?.exerciseCount ?? 0,
      setCount: counts.get(row.id)?.setCount ?? 0,
    })),
    // Pass as cursor to read the next (older) page; null on the last page.
    nextCursor: rows.length > limit ? page[page.length - 1]!.id : null,
  };
}

// Drops the keys whose value is null, so a strength set does not carry a
// dozen empty cardio, heart rate and equipment fields.
function withoutNulls<T extends Record<string, unknown>>(fields: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(fields).filter(([, value]) => value != null),
  ) as Partial<T>;
}

export async function getOwnedSession(userId: string, sessionId: string) {
  const session = await db.session.findFirst({
    where: { id: sessionId, userId },
    select: { ...sessionHeaderSelect, notes: true, avgHr: true, maxHr: true },
  });
  if (!session) throw new Error('Session not found.');

  const owned = { sessionId: session.id, session: { userId } };
  const [sets, setCount] = await Promise.all([
    db.set.findMany({
      where: owned,
      // The order the sets were logged in; the set number and the id settle
      // the sets of an import, which can share one timestamp.
      orderBy: [{ completedAt: 'asc' }, { setNumber: 'asc' }, { id: 'asc' }],
      take: MCP_SESSION_MAX_SETS,
      select: {
        id: true,
        exerciseId: true,
        setNumber: true,
        block: true,
        weight: true,
        reps: true,
        rir: true,
        isWarmup: true,
        isDropSet: true,
        durationSec: true,
        distanceM: true,
        speedKmh: true,
        inclinePct: true,
        resistanceLevel: true,
        avgHr: true,
        maxHr: true,
        watchAvgHr: true,
        watchMaxHr: true,
        notes: true,
        gymEquipmentId: true,
        equipmentNameSnapshot: true,
        completedAt: true,
        exercise: {
          select: {
            id: true,
            name: true,
            muscleGroup: true,
            category: true,
            equipmentType: true,
            usesBodyweight: true,
          },
        },
      },
    }),
    db.set.count({ where: owned }),
  ]);

  // Grouped by exercise, in the order each exercise was first logged.
  type SetRow = (typeof sets)[number];
  const byExercise = new Map<string, { exercise: SetRow['exercise']; sets: SetRow[] }>();
  for (const set of sets) {
    const entry = byExercise.get(set.exerciseId) ?? { exercise: set.exercise, sets: [] };
    entry.sets.push(set);
    byExercise.set(set.exerciseId, entry);
  }

  return {
    session: {
      ...sessionHeader(session),
      ...cappedNotes(session.notes, MCP_SESSION_NOTES_MAX_CHARS),
      // Heart rate of an attached watch recording, over the whole session.
      avgHr: session.avgHr,
      maxHr: session.maxHr,
      units: { weight: 'kg', duration: 's', distance: 'm', speed: 'km/h', heartRate: 'bpm' },
      setCount,
      returnedSetCount: sets.length,
      // True when the session holds more sets than one call returns: the
      // exercises below then cover only the first returnedSetCount sets.
      truncated: setCount > sets.length,
      exercises: [...byExercise.values()].map(({ exercise, sets: exerciseSets }) => ({
        exerciseId: exercise.id,
        name: capName(exercise.name),
        muscleGroup: exercise.muscleGroup,
        category: exercise.category,
        equipmentType: exercise.equipmentType,
        usesBodyweight: exercise.usesBodyweight,
        sets: exerciseSets.map((set) => ({
          id: set.id,
          setNumber: set.setNumber,
          weight: set.weight,
          reps: set.reps,
          rir: set.rir,
          isWarmup: set.isWarmup,
          isDropSet: set.isDropSet,
          completedAt: set.completedAt.toISOString(),
          ...withoutNulls({
            block: set.block,
            durationSec: set.durationSec,
            distanceM: set.distanceM,
            speedKmh: set.speedKmh,
            inclinePct: set.inclinePct,
            resistanceLevel: set.resistanceLevel,
            avgHr: set.avgHr,
            maxHr: set.maxHr,
            watchAvgHr: set.watchAvgHr,
            watchMaxHr: set.watchMaxHr,
            gymEquipmentId: set.gymEquipmentId,
            equipmentName:
              set.equipmentNameSnapshot == null ? null : capName(set.equipmentNameSnapshot),
          }),
          ...(set.notes == null ? {} : cappedNotes(set.notes, MCP_SET_NOTES_MAX_CHARS)),
        })),
      })),
    },
  };
}
