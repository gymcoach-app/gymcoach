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

// Persists a (possibly user-edited) generated program in a single transaction.
// New exercises are created on the fly; existing ones are reused by name.
// Returns the new program id. The program is created inactive. `client` is
// a caller's open transaction when the build must commit with other writes.
export async function buildProgramFromGenerated(
  userId: string,
  program: GeneratedProgram,
  client: DbClient = db,
): Promise<string> {
  return inTransaction(client, async (tx) => {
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
      await createGeneratedWorkout(tx, userId, created.id, w, workoutOrder++);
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
// kind, never by its name, and created on first use. Runs inside the caller's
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
  return (
    existing ??
    tx.program.create({
      data: {
        userId,
        name: GENERATED_SESSIONS_PROGRAM_NAME,
        phase: GENERATED_SESSIONS_PROGRAM_PHASE,
        kind: 'GENERATED_SESSIONS',
        isActive: false,
      },
      select: { id: true },
    })
  );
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

// Persists one workout and its exercises inside an open transaction. New
// exercises are created on the fly; existing ones are reused by name.
async function createGeneratedWorkout(
  tx: Prisma.TransactionClient,
  userId: string,
  programId: string,
  w: GeneratedWorkout,
  order: number,
  draftId: string | null = null,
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
  for (const ex of w.exercises) {
    const exercise = await upsertGeneratedExercise(tx, userId, ex);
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
