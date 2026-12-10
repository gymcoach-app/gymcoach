import { db } from '@/lib/db';
import { inTransaction, type DbClient } from '@/lib/db-transaction';
import { getLlmProvider, LlmError, type LlmErrorDetail } from '@/lib/llm';
import { detailOfIssue } from '@/lib/llm/output-detail';
import { PROGRAM_GEN_SYSTEM_PROMPT } from '@/lib/prompts/program-system-prompt';
import {
  extractJsonObject,
  generatedCardioPrescription,
  generatedProgramSchema,
  parseGeneratedProgram,
  type GeneratedExercise,
  type GeneratedProgram,
  type GeneratedWorkout,
} from '@/lib/schemas/program-generation';
import {
  catalogLookup,
  catalogNameLookup,
  normalizeGeneratedProgram,
  type NormalizeOptions,
  type ProgramAdjustment,
} from '@/lib/schemas/program-generation-normalize';
import { defaultIntraSetConfig } from '@/lib/intra-set-autoregulation';
import { isCardioExercise } from '@/lib/cardio-target';
import { applyCardioPrescription, hasCardioPrescription } from '@/lib/schemas/cardio-target';
import { ApiError } from '@/lib/api';
import {
  GENERATED_SESSIONS_KEEP,
  GENERATED_SESSIONS_PROGRAM_NAME,
  GENERATED_SESSIONS_PROGRAM_PHASE,
} from '@/lib/generated-sessions';
import type { Exercise, Prisma } from '@/lib/prisma-client';

export interface GeneratedProgramDraft {
  program: GeneratedProgram;
  // Values moved into range before validation, for the UI to show.
  adjustments: ProgramAdjustment[];
}

// Generates a structured program draft from a natural-language goal. Does not
// persist anything: the result is previewed (and edited) before saving.
export async function generateProgram(userId: string, goal: string): Promise<GeneratedProgram> {
  return (await generateProgramDraft(userId, goal)).program;
}

// Same as generateProgram, with the list of values the repair step adjusted.
export async function generateProgramDraft(
  userId: string,
  goal: string,
): Promise<GeneratedProgramDraft> {
  const provider = getLlmProvider();

  const [user, exercises] = await Promise.all([
    db.user.findUnique({
      where: { id: userId },
      select: {
        sex: true,
        heightCm: true,
        bodyweight: true,
        goal: true,
        weeklyFrequency: true,
      },
    }),
    db.exercise.findMany({
      where: { userId },
      select: { name: true, muscleGroup: true, category: true, equipmentType: true },
      orderBy: { name: 'asc' },
    }),
  ]);

  const context = {
    profile: {
      sex: user?.sex ?? null,
      heightCm: user?.heightCm ?? null,
      bodyweight: user?.bodyweight ?? null,
      goal: user?.goal ?? null,
      weeklyFrequency: user?.weeklyFrequency ?? null,
    },
    availableExercises: exercises,
  };

  const userMessage = `User goal:\n${goal}\n\nContext (JSON):\n${JSON.stringify(context, null, 2)}`;

  const { text } = await provider.complete({
    system: PROGRAM_GEN_SYSTEM_PROMPT,
    messages: [{ role: 'user', content: userMessage }],
    maxTokens: 8000,
  });

  // The catalog decides what is cardio, here as in the save (issue #558). A
  // name is matched like "Plan today" matches it, without case or outer
  // spaces, and the draft takes the catalog's spelling, so the save reuses
  // the exercise that was classified (issue #617).
  const options: NormalizeOptions = { catalog: catalogLookup(exercises) };
  const parsed = parseGeneratedProgram(text, options);
  if (!parsed.ok) {
    throw new LlmError(
      502,
      `The generated program could not be parsed: ${parsed.error}`,
      'invalid_output',
      generatedProgramFailureDetail(text, options),
    );
  }
  return { program: parsed.program, adjustments: parsed.adjustments };
}

// Which part of a rejected program draft failed, for the error the user sees
// (issue #601): no JSON at all, JSON that does not parse, or the first field
// that broke the schema with its rule ("workouts.0.exercises.1.restSec",
// "min:15"). Only reached after parseGeneratedProgram refused the text. The
// schema runs on the repaired values, as in parseGeneratedProgram, so the
// field named is one the bounded repair could not fix (issue #601 slice 2).
export function generatedProgramFailureDetail(
  text: string,
  options: NormalizeOptions = {},
): LlmErrorDetail {
  const json = extractJsonObject(text);
  if (!json) return { rule: 'no_json' };
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    return { rule: 'invalid_json' };
  }
  const result = generatedProgramSchema.safeParse(normalizeGeneratedProgram(raw, options).value);
  return result.success ? { rule: 'invalid' } : detailOfIssue(result.error.issues[0]);
}

// How a save finds the catalog exercise of a generated name.
export interface GeneratedSaveOptions {
  // True: match the name as the generation paths do (catalogNameLookup:
  // exact, then without case, then the same exercise written another way),
  // so a near-duplicate the model wrote reuses the catalog exercise instead
  // of creating a twin (issue #611). False (the default): the exact name
  // only, the rule the MCP tools and their dry-run preview rely on.
  matchCatalogNames?: boolean;
}

// Persists a (possibly user-edited) generated program in a single transaction.
// New exercises are created on the fly; existing ones are reused by name.
// Returns the new program id. The program is created inactive. `client` is
// a caller's open transaction when the build must commit with other writes.
export async function buildProgramFromGenerated(
  userId: string,
  program: GeneratedProgram,
  client: DbClient = db,
  options: GeneratedSaveOptions = {},
): Promise<string> {
  return inTransaction(client, async (tx) => {
    const names = options.matchCatalogNames ? await loadCatalogNames(tx, userId) : null;
    const created = await tx.program.create({
      data: {
        userId,
        name: program.name,
        description: program.description ?? null,
        phase: program.phase,
        isActive: false,
      },
    });

    let workoutOrder = 1;
    for (const w of program.workouts) {
      await createGeneratedWorkout(tx, userId, created.id, w, workoutOrder++, null, names);
    }

    return created.id;
  });
}

// Appends one generated workout to an EXISTING program the user owns, after
// its current last workout. Same exercise reuse and cardio rules as a full
// build. Returns the new workout id. Throws when the program is not the
// user's (or does not exist) so a caller cannot write into someone else's
// program by guessing an id.
export async function addWorkoutToProgram(
  userId: string,
  programId: string,
  workout: GeneratedWorkout,
  client: DbClient = db,
): Promise<string> {
  return inTransaction(client, async (tx) => {
    const program = await tx.program.findFirst({
      where: { id: programId, userId },
      select: { id: true },
    });
    if (!program) throw new Error('Program not found.');

    const last = await tx.workout.findFirst({
      where: { programId },
      orderBy: { order: 'desc' },
      select: { order: true },
    });
    return createGeneratedWorkout(tx, userId, programId, workout, (last?.order ?? 0) + 1);
  });
}

// The user's generated sessions program (issues #539, #611), found by its
// kind, never by its name, and created on first use, unless the user has a
// program the first version of "Plan today" made, which is adopted instead
// (findLegacyGeneratedSessionsProgram). Runs inside the caller's
// transaction, which must hold the user's generated-sessions lock
// (lockGeneratedSessions) so two calls cannot both create the program.
export async function findOrCreateGeneratedSessionsProgram(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<{ id: string }> {
  const existing = await tx.program.findFirst({
    where: { userId, kind: 'GENERATED_SESSIONS' },
    orderBy: { createdAt: 'asc' },
    select: { id: true },
  });
  if (existing) return existing;
  const legacy = await findLegacyGeneratedSessionsProgram(tx, userId);
  if (legacy) {
    return tx.program.update({
      where: { id: legacy.id },
      data: { kind: 'GENERATED_SESSIONS' },
      select: { id: true },
    });
  }
  return tx.program.create({
    data: {
      userId,
      name: GENERATED_SESSIONS_PROGRAM_NAME,
      phase: GENERATED_SESSIONS_PROGRAM_PHASE,
      kind: 'GENERATED_SESSIONS',
      isActive: false,
    },
    select: { id: true },
  });
}

// The first version of "Plan today for me" (#610, merged on 2026-12-07)
// found its program by name: an ordinary program called "Generated sessions",
// unmarked. No program made before that day can be one.
export const LEGACY_GENERATED_SESSIONS_SINCE = new Date('2026-12-07T00:00:00.000Z');

// The program #610 made for this user, if it can be told apart from one of
// the user's own, else null. Adopted lazily, by the first Start that needs
// the generated sessions program (review of #627): the user then keeps one
// "Generated sessions" program instead of two. Every condition must hold,
// and anything in doubt is left alone, since adopting a program of the
// user's own would let "Plan today" append to it:
// - it is the user's only program with exactly that name (#610 reused the
//   oldest one by name, so two of them mean one is the user's);
// - it still has what #610 gave it: the phase "General", no description,
//   not the active program, no end date, made on or after
//   the day #610 shipped;
// - it holds at least one workout, and every workout looks like one #610
//   saved: no weekday, no draft id (only a later Start sets one), and at
//   least one of them was started, as #610 started each one it saved.
// The adopted workouts keep no draft id, so pruning, which only deletes
// workouts carrying one, never touches them: only workouts a Start saves
// from now on are pruned.
// Known limit: these are signs, not proof, since #610 left no marker. A
// program the user made by hand after 2026-12-07 with that exact name, the
// phase "General", no description, no end date, inactive, and only
// weekday-less workouts of which one was started, cannot be told apart and
// is adopted: "Plan today" then appends its workouts to it. That takes a
// program matching every value #610 gave its own; renaming it keeps it
// apart.
export async function findLegacyGeneratedSessionsProgram(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<{ id: string } | null> {
  const named = await tx.program.findMany({
    where: { userId, kind: 'STANDARD', name: GENERATED_SESSIONS_PROGRAM_NAME },
    take: 2,
    select: {
      id: true,
      description: true,
      phase: true,
      isActive: true,
      endDate: true,
      createdAt: true,
      workouts: {
        select: { dayOfWeek: true, draftId: true, _count: { select: { sessions: true } } },
      },
    },
  });
  if (named.length !== 1) return null;
  const program = named[0]!;
  const untouched =
    program.phase === GENERATED_SESSIONS_PROGRAM_PHASE &&
    program.description === null &&
    !program.isActive &&
    program.endDate === null &&
    program.createdAt >= LEGACY_GENERATED_SESSIONS_SINCE;
  const workouts = program.workouts;
  const generated =
    workouts.length > 0 &&
    workouts.every((w) => w.dayOfWeek === null && w.draftId === null) &&
    workouts.some((w) => w._count.sessions > 0);
  return untouched && generated ? { id: program.id } : null;
}

// Serializes the generated-sessions writes of one user until the caller's
// transaction ends.
export async function lockGeneratedSessions(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<void> {
  const lockKey = `generated-sessions:${userId}`;
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
}

// The workout a Start of this draft already saved for the user, if any.
export async function findGeneratedSessionWorkout(
  tx: Prisma.TransactionClient,
  userId: string,
  draftId: string,
): Promise<{ id: string; programId: string } | null> {
  return tx.workout.findFirst({
    where: { draftId, program: { userId, kind: 'GENERATED_SESSIONS' } },
    select: { id: true, programId: true },
  });
}

// Appends one generated workout, tagged with its draft id, after the last
// workout of the generated sessions program, then prunes the old ones. Runs
// inside the caller's locked transaction: a failure leaves neither an empty
// program nor a partial workout.
export async function addWorkoutToGeneratedSessions(
  tx: Prisma.TransactionClient,
  userId: string,
  workout: GeneratedWorkout,
  draftId: string,
): Promise<{ programId: string; workoutId: string }> {
  const program = await findOrCreateGeneratedSessionsProgram(tx, userId);
  const last = await tx.workout.findFirst({
    where: { programId: program.id },
    orderBy: { order: 'desc' },
    select: { order: true },
  });
  const workoutId = await createGeneratedWorkout(
    tx,
    userId,
    program.id,
    workout,
    (last?.order ?? 0) + 1,
    draftId,
    await loadCatalogNames(tx, userId),
  );
  await pruneGeneratedSessions(tx, program.id);
  return { programId: program.id, workoutId };
}

// Keeps the newest GENERATED_SESSIONS_KEEP generated workouts of the program
// and deletes the older ones (issue #611), with three limits:
// - only workouts "Plan today" saved (they carry a draft id): a workout the
//   user added to this program by hand is never touched;
// - never a workout with a session still in progress;
// - never a logged set: a deleted workout's sessions keep their sets, date
//   and program, and only lose the link to the workout (ON DELETE SET NULL),
//   which history then shows under the generated session label.
export async function pruneGeneratedSessions(
  tx: Prisma.TransactionClient,
  programId: string,
): Promise<number> {
  const older = await tx.workout.findMany({
    where: { programId, draftId: { not: null } },
    orderBy: { order: 'desc' },
    skip: GENERATED_SESSIONS_KEEP,
    select: { id: true },
  });
  if (older.length === 0) return 0;
  const { count } = await tx.workout.deleteMany({
    where: {
      id: { in: older.map((w) => w.id) },
      sessions: { none: { finishedAt: null } },
    },
  });
  return count;
}

// The user's catalog names, matched as the generation paths match them
// (issue #611). An exercise the save creates is added, so a second spelling
// of it later in the same save reuses it too.
export interface CatalogNames {
  resolve(name: string): string;
  add(name: string): void;
}

export async function loadCatalogNames(
  tx: Prisma.TransactionClient,
  userId: string,
): Promise<CatalogNames> {
  const rows = await tx.exercise.findMany({
    where: { userId },
    select: { name: true },
    orderBy: { name: 'asc' },
  });
  return catalogNames(rows.map((row) => row.name));
}

export function catalogNames(initial: readonly string[]): CatalogNames {
  const names = [...initial];
  let lookup = catalogNameLookup(names.map((name) => ({ name })));
  return {
    resolve: (name) => lookup(name) ?? name,
    add: (name) => {
      if (names.includes(name)) return;
      names.push(name);
      lookup = catalogNameLookup(names.map((n) => ({ name: n })));
    },
  };
}

// Persists one workout and its exercises inside an open transaction. New
// exercises are created on the fly; existing ones are reused by name: the
// exact name, or with `names` the name as the generation paths match it.
async function createGeneratedWorkout(
  tx: Prisma.TransactionClient,
  userId: string,
  programId: string,
  w: GeneratedWorkout,
  order: number,
  draftId: string | null = null,
  names: CatalogNames | null = null,
): Promise<string> {
  const workout = await tx.workout.create({
    data: {
      programId,
      name: w.name,
      dayOfWeek: w.dayOfWeek ?? null,
      order,
      draftId,
    },
  });

  let exerciseOrder = 1;
  for (const generated of w.exercises) {
    const ex = names ? { ...generated, name: names.resolve(generated.name) } : generated;
    const exercise = await upsertGeneratedExercise(tx, userId, ex);
    names?.add(exercise.name);
    await createGeneratedProgramExercise(tx, workout.id, exercise, ex, exerciseOrder++);
  }

  return workout.id;
}

// The catalog exercise of one generated exercise: reused by name when the
// user already has it (its own category and equipment are kept), created
// otherwise. Shared by every writer that takes a generated exercise: the
// program build, add_workout and the MCP add_program_exercise tool.
export async function upsertGeneratedExercise(
  tx: Prisma.TransactionClient,
  userId: string,
  ex: GeneratedExercise,
): Promise<Exercise> {
  return tx.exercise.upsert({
    where: { userId_name: { userId, name: ex.name } },
    update: {},
    create: {
      userId,
      name: ex.name,
      muscleGroup: ex.muscleGroup,
      // A CARDIO machine is always logged as cardio (duration/distance),
      // whatever category the model picked.
      category: ex.equipmentType === 'CARDIO' ? 'CARDIO' : ex.category,
      equipmentType: ex.equipmentType ?? 'OTHER',
      defaultRestSec: ex.restSec,
    },
  });
}

// Writes the program row of one generated exercise inside an open
// transaction, with the cardio check every such writer shares (issues #558,
// #616). `exercise` is the catalog row from upsertGeneratedExercise. Throws,
// so the caller's transaction rolls back, when a cardio prescription is sent
// for an exercise the catalog files as strength.
export async function createGeneratedProgramExercise(
  tx: Prisma.TransactionClient,
  workoutId: string,
  exercise: Exercise,
  ex: GeneratedExercise,
  order: number,
) {
  // Cardio prescription (issue #558, slice 4). The catalog is the single
  // source of truth on what is cardio: a catalog exercise reused by name
  // keeps its own category, whatever the caller said. A prescription is
  // written only on a cardio exercise, the rule of the program editor, and
  // one sent for an exercise the catalog files as strength is REFUSED, not
  // dropped: a row written as cardio carries placeholder sets and reps
  // (1 rep at RIR 0), which must never be saved as the strength plan of a
  // Deadlift. The generation paths never get here with one (their repair
  // step reads the same catalog and removes it, see
  // program-generation-normalize.ts); this guards every other caller. The
  // transaction is rolled back, so nothing of the program is written.
  const prescription = generatedCardioPrescription(ex);
  if (!isCardioExercise(exercise) && hasCardioPrescription(prescription)) {
    throw new ApiError(
      400,
      `"${exercise.name}" is not a cardio exercise in your catalog: it cannot take a duration or another cardio target.`,
    );
  }
  // The schema already checked the prescription as a whole; it is checked
  // again here because this function also takes callers that did not go
  // through that schema's refinements.
  const cardioTarget = isCardioExercise(exercise) ? applyCardioPrescription(prescription) : null;
  if (cardioTarget && !cardioTarget.ok) {
    throw new ApiError(400, `Invalid cardio target for "${exercise.name}".`);
  }

  const autoregDefaults = defaultIntraSetConfig(exercise);
  return tx.programExercise.create({
    data: {
      ...(cardioTarget?.ok ? cardioTarget.target : {}),
      workoutId,
      exerciseId: exercise.id,
      order,
      targetSets: ex.targetSets,
      targetRepsMin: ex.targetRepsMin,
      targetRepsMax: Math.max(ex.targetRepsMax, ex.targetRepsMin),
      targetRIR: ex.targetRIR,
      restSec: ex.restSec,
      autoregulationMode: ex.autoregulationMode ?? 'PRESERVE_RIR',
      fatigueRate: ex.fatigueRate ?? autoregDefaults.fatigueRate,
      loadAdjustmentPct: ex.loadAdjustmentPct ?? autoregDefaults.loadAdjustmentPct,
      tempo: ex.tempo ?? null,
      notes: ex.notes ?? null,
      supersetGroup: ex.supersetGroup ?? null,
    },
    include: { exercise: true },
  });
}
