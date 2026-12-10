import { z } from 'zod';
import { ApiError } from '@/lib/api';
import { blockKey, effectiveSetBlock } from '@/lib/exercise-blocks';
import { lockExerciseGoal, rederiveGoalAchievement } from '@/lib/goal-achievement';
import { resolvePastSessionTarget } from '@/lib/past-session';
import type { Prisma } from '@/lib/prisma-client';
import { databaseIdSchema } from '@/lib/schemas/gym-equipment';
import { catalogNameLookup } from '@/lib/schemas/program-generation-normalize';
import { pastSessionSchema, sessionUpdateSchema } from '@/lib/schemas/session';
import { setInputSchema, validateSetForCategory } from '@/lib/schemas/set';
import { storedSetFields } from '@/lib/set-idempotency';
import { resolveSetEquipmentSnapshot } from '@/lib/set-equipment';
import {
  IMPORT_KEY_PATTERN,
  MCP_IMPORT_KEY_MAX_CHARS,
  MCP_LOG_SESSION_MAX_EXERCISES,
  MCP_LOG_SESSION_MAX_SETS,
  MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE,
  MCP_NAME_MAX_CHARS,
} from '@/lib/mcp/limits';
import { addPreviewRows, type PreviewSnapshot } from '@/lib/mcp/write-preview';

// ============================================================
// Session writes of the MCP server (issue #331, step 6)
// ============================================================
// log_session writes ONE finished past session with its exercises and sets,
// behind the sessions:write scope. It is append-only: it creates a new
// session and never edits or deletes a saved session or set, and no MCP tool
// takes a session or set id to change. Every rule a lifter meets in the app
// applies, through the same code: the window and ownership rules of POST
// /api/sessions/past (lib/past-session.ts), the bounds of a set
// (setInputSchema), the cardio rule (validateSetForCategory) and the way a set
// row is stored (storedSetFields), plus the goal re-derivation of a set added
// to a finished session.
//
// Idempotency: every call carries an importKey the agent picks for one
// imported workout (a photo of a paper sheet, a notebook page). A session of
// the user that already has that key is returned as it is and nothing is
// written, so an import the agent retries never creates a duplicate. The key
// is unique per user in the database too, so two concurrent calls with one
// key cannot both write.

const {
  exerciseId: _exerciseId,
  setNumber: _setNumber,
  block: _block,
  ...setFields
} = setInputSchema.shape;

// One set as log_session takes it: the fields and bounds of a set logged in
// the app. The set number, the block and the time are decided by the server.
// weight and reps are optional because a cardio set stores neither (weight 0
// and 1 rep by convention); a strength set must carry both.
export const logSessionSetSchema = z.object({
  ...setFields,
  weight: setFields.weight
    .optional()
    .describe('Load in kg (0 to 500). Required on a strength set; ignored on a cardio set.'),
  reps: setFields.reps
    .optional()
    .describe('Reps (0 to 100). Required on a strength set; ignored on a cardio set.'),
});

export const logSessionExerciseSchema = z
  .object({
    exerciseId: databaseIdSchema
      .optional()
      .describe('Opaque exercise ID returned by list_exercises. Give exerciseId or name.'),
    name: z
      .string()
      .trim()
      .min(1)
      .max(MCP_NAME_MAX_CHARS)
      .optional()
      .describe(
        'Exact name of an exercise of the trainee catalog (case and outer spaces ignored). Give exerciseId or name. An unknown name is refused: no exercise is created.',
      ),
    sets: z.array(logSessionSetSchema).min(1).max(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE),
  })
  .refine((entry) => (entry.exerciseId === undefined) !== (entry.name === undefined), {
    message: 'Give exactly one of exerciseId or name.',
  });

// The arguments of log_session (without the preview controls).
export const logSessionInputShape = {
  importKey: z
    .string()
    .min(1)
    .max(MCP_IMPORT_KEY_MAX_CHARS)
    .regex(IMPORT_KEY_PATTERN)
    .describe(
      'Stable key you choose for this one workout (letters, digits and . _ : / -), for example sheet-2026-12-08-legs. A retry with the same key returns the session already saved and writes nothing. Use a new key for a different workout.',
    ),
  startedAt: z
    .string()
    .datetime({ offset: true })
    .describe('When the session started, ISO 8601 with an offset (2026-12-08T18:00:00+01:00).'),
  durationMin: pastSessionSchema.shape.durationMin.describe(
    'Length of the session in minutes (1 to 1440). The session must have ended already.',
  ),
  workoutId: pastSessionSchema.shape.workoutId.describe(
    'Workout of one of the trainee programs this session was run from (get_program). Omit or null for a freestyle session.',
  ),
  gymId: pastSessionSchema.shape.gymId.describe(
    'Gym of the session (list_gyms). Omit for the active gym, null for none.',
  ),
  notes: sessionUpdateSchema.shape.notes,
  exercises: z
    .array(logSessionExerciseSchema)
    .min(1)
    .max(MCP_LOG_SESSION_MAX_EXERCISES)
    .refine(
      (entries) =>
        entries.reduce((total, entry) => total + entry.sets.length, 0) <= MCP_LOG_SESSION_MAX_SETS,
      { message: `A session holds at most ${MCP_LOG_SESSION_MAX_SETS} sets.` },
    )
    .describe(
      'Exercises in the order they were done, each with its sets in order. The same exercise may appear twice (for example main sets, then back-off sets).',
    ),
};

export type LogSessionInput = z.infer<z.ZodObject<typeof logSessionInputShape>>;

interface CatalogRow {
  id: string;
  name: string;
  category: Prisma.ExerciseGetPayload<{ select: { category: true } }>['category'];
}

export interface LoggedSessionSummary {
  id: string;
  importKey: string;
  startedAt: string;
  finishedAt: string | null;
  workoutId: string | null;
  programId: string | null;
  gymId: string | null;
  freestyle: boolean;
  exerciseCount: number;
  setCount: number;
}

export interface LogSessionResult {
  duplicate: boolean;
  session: LoggedSessionSummary;
}

async function readCatalog(tx: Prisma.TransactionClient, userId: string): Promise<CatalogRow[]> {
  return tx.exercise.findMany({
    where: { userId },
    orderBy: { id: 'asc' },
    select: { id: true, name: true, category: true },
  });
}

// The catalog row of each entry, matched by id, else by exact name (case and
// outer spaces ignored). Never by a near-duplicate spelling ("Push-ups" for
// "Push-up"): the tool's contract is an exact name, and a sheet's exercise
// that only looks like a catalog one is refused, not guessed (issue #632).
// undefined for an entry the catalog does not hold.
export function matchEntries(
  catalog: readonly CatalogRow[],
  entries: readonly { exerciseId?: string; name?: string }[],
): (CatalogRow | undefined)[] {
  const byId = new Map(catalog.map((row) => [row.id, row]));
  const byName = new Map(catalog.map((row) => [row.name, row]));
  const spelling = catalogNameLookup(catalog, { nearDuplicates: false });
  return entries.map((entry) => {
    if (entry.exerciseId !== undefined) return byId.get(entry.exerciseId);
    const name = entry.name === undefined ? null : spelling(entry.name);
    return name === null ? undefined : byName.get(name);
  });
}

async function summarize(
  tx: Prisma.TransactionClient,
  sessionId: string,
): Promise<LoggedSessionSummary> {
  const row = await tx.session.findUniqueOrThrow({
    where: { id: sessionId },
    select: {
      id: true,
      importKey: true,
      startedAt: true,
      finishedAt: true,
      workoutId: true,
      programId: true,
      gymId: true,
      freestyle: true,
      sets: { select: { exerciseId: true } },
    },
  });
  return {
    id: row.id,
    importKey: row.importKey ?? '',
    startedAt: row.startedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
    workoutId: row.workoutId,
    programId: row.programId,
    gymId: row.gymId,
    freestyle: row.freestyle,
    exerciseCount: new Set(row.sets.map((set) => set.exerciseId)).size,
    setCount: row.sets.length,
  };
}

// When each set was done: spread evenly over the session window, in the
// order given, the last one at the finish. Every set lies inside the window,
// the rule that keeps records, streaks and the last performance right
// (lib/session-edit.ts).
export function spreadSetTimes(startedAt: Date, finishedAt: Date, count: number): Date[] {
  const span = Math.max(0, finishedAt.getTime() - startedAt.getTime());
  return Array.from(
    { length: count },
    (_, index) => new Date(startedAt.getTime() + Math.round((span * (index + 1)) / count)),
  );
}

function badRequest(message: string): never {
  throw new ApiError(400, message);
}

// The write of log_session, inside the caller's transaction (the audited
// write's, or the dry run's that is rolled back).
export async function logOwnedSession(
  tx: Prisma.TransactionClient,
  userId: string,
  input: LogSessionInput,
  now: Date = new Date(),
): Promise<LogSessionResult> {
  const existing = await tx.session.findFirst({
    where: { userId, importKey: input.importKey },
    select: { id: true },
  });
  if (existing) return { duplicate: true, session: await summarize(tx, existing.id) };

  // The rules of POST /api/sessions/past, from its own schema and helper.
  const timing = pastSessionSchema.safeParse({
    workoutId: input.workoutId,
    gymId: input.gymId,
    startedAt: input.startedAt,
    durationMin: input.durationMin,
  });
  if (!timing.success) badRequest(timing.error.issues[0]?.message ?? 'Invalid session.');
  const target = await resolvePastSessionTarget(tx, userId, timing.data, now);

  const catalog = await readCatalog(tx, userId);
  const matched = matchEntries(catalog, input.exercises);
  const unknown = input.exercises
    .map((entry, index) => (matched[index] ? null : (entry.exerciseId ?? entry.name ?? '')))
    .filter((value): value is string => value !== null);
  if (unknown.length > 0) {
    badRequest(
      `Not in the trainee exercise catalog: ${unknown.map((value) => JSON.stringify(value)).join(', ')}. Call list_exercises and use an exact name or id; log_session never creates an exercise. Nothing was saved.`,
    );
  }

  // Every set is checked before anything is written.
  input.exercises.forEach((entry, entryIndex) => {
    const exercise = matched[entryIndex]!;
    entry.sets.forEach((set, setIndex) => {
      const where = `${exercise.name}, set ${setIndex + 1}`;
      const categoryError = validateSetForCategory(exercise.category, set);
      if (categoryError) badRequest(`${where}: ${categoryError}`);
      if (exercise.category !== 'CARDIO' && (set.weight === undefined || set.reps === undefined)) {
        badRequest(`${where}: a strength set requires weight and reps.`);
      }
    });
  });

  // Block of a repeated exercise (issue #429): when the workout programs an
  // exercise more than once, the n-th entry of that exercise is logged
  // against its n-th occurrence, as the live runner would.
  const occurrences = new Map<string, number>();
  if (target.workout) {
    const rows = await tx.programExercise.findMany({
      where: { workoutId: target.workout.id, workout: { program: { userId } } },
      select: { exerciseId: true },
    });
    for (const row of rows) {
      occurrences.set(row.exerciseId, (occurrences.get(row.exerciseId) ?? 0) + 1);
    }
  }
  const seen = new Map<string, number>();
  const numbers = new Map<string, number>();
  const planned = input.exercises.flatMap((entry, entryIndex) => {
    const exercise = matched[entryIndex]!;
    const nth = seen.get(exercise.id) ?? 0;
    seen.set(exercise.id, nth + 1);
    const block = effectiveSetBlock(nth, occurrences.get(exercise.id) ?? 0);
    const key = blockKey(exercise.id, block);
    return entry.sets.map((set) => {
      const setNumber = (numbers.get(key) ?? 0) + 1;
      numbers.set(key, setNumber);
      if (setNumber > MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE) {
        badRequest(
          `${exercise.name}: an exercise holds at most ${MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE} sets in a session.`,
        );
      }
      return { exercise, set, block, setNumber };
    });
  });

  let sessionId: string;
  try {
    const created = await tx.session.create({
      data: {
        userId,
        importKey: input.importKey,
        workoutId: target.workout?.id ?? null,
        programId: target.workout?.programId ?? null,
        freestyle: !target.workout,
        gymId: target.gymId,
        startedAt: timing.data.startedAt,
        finishedAt: target.finishedAt,
        notes: input.notes ?? null,
      },
      select: { id: true },
    });
    sessionId = created.id;
  } catch (err) {
    // A concurrent call with the same key committed first (the unique index).
    if ((err as { code?: unknown }).code === 'P2002') {
      throw new ApiError(
        409,
        'A session with this importKey was just saved by another call. Call log_session again with the same arguments to get it; nothing was saved by this call.',
      );
    }
    throw err;
  }

  const times = spreadSetTimes(timing.data.startedAt, target.finishedAt, planned.length);
  for (const [index, { exercise, set, block, setNumber }] of planned.entries()) {
    const equipment = await resolveSetEquipmentSnapshot(tx, {
      userId,
      sessionGymId: target.gymId,
      exerciseId: exercise.id,
      gymEquipmentId: set.gymEquipmentId,
    });
    await tx.set.create({
      data: {
        sessionId,
        ...equipment,
        ...storedSetFields(
          {
            ...set,
            exerciseId: exercise.id,
            setNumber,
            weight: set.weight ?? 0,
            reps: set.reps ?? 1,
          },
          exercise.category === 'CARDIO',
        ),
        block,
        completedAt: times[index]!,
      },
    });
  }

  // Sets dated in the past may achieve a goal earlier than the set that
  // stamped it, as for a set added to a finished session. Locked in id order
  // so two writers never wait on each other's goals.
  const exerciseIds = [...new Set(planned.map(({ exercise }) => exercise.id))].sort();
  for (const exerciseId of exerciseIds) {
    await lockExerciseGoal(tx, userId, exerciseId);
    await rederiveGoalAchievement(tx, userId, exerciseId, true);
  }

  return { duplicate: false, session: await summarize(tx, sessionId) };
}

// What log_session can change, for the preview and its token: the session of
// this importKey (none before a first import) and its sets, the goals of the
// exercises it names, and the rows it only reads, so a change to one of them
// between the preview and the confirmed call is a conflict too (issue #632):
// the catalog rows (their category decides how a set is stored), the user's
// active gym when gymId is omitted and the gym the session goes to, the
// workout and its exercise list (the block of a repeated exercise), the
// equipment items the sets name (their snapshot, and their links to the
// exercises of the call only) and the bodyweight, only when one of those
// exercises adds it (the goal re-derivation reads it for no other): a weigh-in
// or an unrelated link between the preview and the confirmed call is not a
// conflict (issue #636). `written` is the result of the dry run's write, so
// the after image finds the new session by id.
export async function captureSessionLog(
  tx: Prisma.TransactionClient,
  userId: string,
  input: LogSessionInput,
  written?: LogSessionResult,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  addPreviewRows(snapshot, 'session', []);
  addPreviewRows(snapshot, 'set', []);
  addPreviewRows(snapshot, 'exerciseGoal', []);
  addPreviewRows(snapshot, 'exercise', []);
  addPreviewRows(snapshot, 'user', []);
  addPreviewRows(snapshot, 'gym', []);
  addPreviewRows(snapshot, 'workout', []);
  addPreviewRows(snapshot, 'programExercise', []);
  addPreviewRows(snapshot, 'gymEquipment', []);
  const match: Prisma.SessionWhereInput[] = [{ importKey: input.importKey }];
  if (written) match.push({ id: written.session.id });
  const sessions = await tx.session.findMany({
    where: { userId, OR: match },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      importKey: true,
      startedAt: true,
      finishedAt: true,
      workoutId: true,
      programId: true,
      gymId: true,
      freestyle: true,
      notes: true,
    },
  });
  const sets = sessions.length
    ? await tx.set.findMany({
        where: { sessionId: { in: sessions.map((row) => row.id) }, session: { userId } },
        orderBy: [{ completedAt: 'asc' }, { id: 'asc' }],
        select: {
          id: true,
          sessionId: true,
          exerciseId: true,
          gymEquipmentId: true,
          equipmentNameSnapshot: true,
          setNumber: true,
          block: true,
          weight: true,
          reps: true,
          rir: true,
          durationSec: true,
          distanceM: true,
          avgHr: true,
          maxHr: true,
          speedKmh: true,
          inclinePct: true,
          resistanceLevel: true,
          notes: true,
          isWarmup: true,
          isDropSet: true,
          completedAt: true,
        },
      })
    : [];
  const catalog = await readCatalog(tx, userId);
  const exerciseIds = [
    ...new Set(
      matchEntries(catalog, input.exercises)
        .filter((row): row is CatalogRow => row !== undefined)
        .map((row) => row.id),
    ),
  ].sort();
  const exercises = exerciseIds.length
    ? await tx.exercise.findMany({
        where: { userId, id: { in: exerciseIds } },
        orderBy: { id: 'asc' },
        select: { id: true, name: true, category: true, usesBodyweight: true },
      })
    : [];
  const goals = exerciseIds.length
    ? await tx.exerciseGoal.findMany({
        where: { userId, exerciseId: { in: exerciseIds } },
        orderBy: { id: 'asc' },
        select: { id: true, exerciseId: true, achievedAt: true },
      })
    : [];
  addPreviewRows(snapshot, 'session', sessions);
  addPreviewRows(snapshot, 'set', sets);
  addPreviewRows(snapshot, 'exerciseGoal', goals);
  // Never changed by the write, so never in the diff: in the before image
  // only for the preview token.
  addPreviewRows(snapshot, 'exercise', exercises);
  return captureSessionLogReads(tx, userId, input, snapshot, {
    exerciseIds,
    readsBodyweight: exercises.some((row) => row.usesBodyweight),
  });
}

// The rows log_session only reads, for the preview token (see above). Each
// read is scoped to the user, as the write's own reads are.
async function captureSessionLogReads(
  tx: Prisma.TransactionClient,
  userId: string,
  input: LogSessionInput,
  snapshot: PreviewSnapshot,
  matched: { exerciseIds: readonly string[]; readsBodyweight: boolean },
): Promise<PreviewSnapshot> {
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { id: true, activeGymId: true, bodyweight: true },
  });
  if (user) {
    // The active gym only matters when the call leaves gymId out, the
    // bodyweight only when an exercise of the call adds it.
    addPreviewRows(snapshot, 'user', [
      {
        id: user.id,
        ...(input.gymId === undefined ? { activeGymId: user.activeGymId } : {}),
        ...(matched.readsBodyweight ? { bodyweight: user.bodyweight } : {}),
      },
    ]);
  }
  const gymId = input.gymId === undefined ? (user?.activeGymId ?? null) : input.gymId;
  if (gymId) {
    addPreviewRows(
      snapshot,
      'gym',
      await tx.gym.findMany({ where: { id: gymId, userId }, select: { id: true } }),
    );
  }
  if (input.workoutId) {
    addPreviewRows(
      snapshot,
      'workout',
      await tx.workout.findMany({
        where: { id: input.workoutId, program: { userId } },
        select: { id: true, programId: true },
      }),
    );
    addPreviewRows(
      snapshot,
      'programExercise',
      await tx.programExercise.findMany({
        where: { workoutId: input.workoutId, workout: { program: { userId } } },
        orderBy: { id: 'asc' },
        select: { id: true, workoutId: true, exerciseId: true },
      }),
    );
  }
  const equipmentIds = [
    ...new Set(
      input.exercises.flatMap((entry) =>
        entry.sets.flatMap((set) => (set.gymEquipmentId ? [set.gymEquipmentId] : [])),
      ),
    ),
  ].sort();
  if (equipmentIds.length > 0) {
    const equipment = await tx.gymEquipment.findMany({
      where: { id: { in: equipmentIds }, gym: { userId } },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        gymId: true,
        name: true,
        equipmentType: true,
        manufacturer: true,
        modelName: true,
        weightOptions: true,
        // The write reads a link to the set's own exercise only.
        exerciseLinks: {
          where: { exerciseId: { in: [...matched.exerciseIds] } },
          orderBy: { exerciseId: 'asc' },
          select: { exerciseId: true },
        },
      },
    });
    addPreviewRows(
      snapshot,
      'gymEquipment',
      equipment.map(({ exerciseLinks, ...row }) => ({
        ...row,
        exerciseIds: exerciseLinks.map((link) => link.exerciseId),
      })),
    );
  }
  return snapshot;
}
