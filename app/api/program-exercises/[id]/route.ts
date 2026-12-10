import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { programExerciseInputSchema } from '@/lib/schemas/program-exercise';
import { ApiError, handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import { isCardioExercise } from '@/lib/cardio-target';
import { lockWorkoutExercises } from '@/lib/workout-lock';

interface Params {
  params: Promise<{ id: string }>;
}

// Ownership is enforced by scoping the writes themselves through the owning
// program (issue #317): a stranger's id makes Prisma throw P2025, which
// handleApiError maps to 404. No separate check to delete.

export async function PUT(req: Request, props: Params) {
  const params = await props.params;
  try {
    const userId = await requireApiUserId();
    // Scoped existence probe so a stranger gets 404 before any 400 about the
    // body; the update below carries the same scope, so this probe is about
    // the status code, not the security boundary.
    const owned = await db.programExercise.findFirst({
      where: { id: params.id, workout: { program: { userId } } },
      select: { id: true, workoutId: true, exerciseId: true, targetDurationSec: true },
    });
    if (!owned) throw new ApiError(404, 'Program exercise not found.');

    const data = await parseJsonBody(req, programExerciseInputSchema);

    const exercise = await db.exercise.findFirst({
      where: { id: data.exerciseId, userId },
    });
    if (!exercise) {
      throw new ApiError(400, 'Invalid exercise.');
    }

    // Cardio target (issue #558): only a CARDIO exercise is prescribed by
    // duration and distance. On any other exercise a target in the body is
    // refused, and a target the row carried is cleared (the row's exercise
    // was replaced by a strength one). On a cardio exercise an absent field
    // is left unchanged, null clears it, and a distance needs a duration:
    // the one sent, or the one already stored.
    const cardio = isCardioExercise(exercise);
    if (!cardio && (data.targetDurationSec != null || data.targetDistanceM != null)) {
      throw new ApiError(400, 'Only a cardio exercise takes a duration or distance target.');
    }
    // Intensity (slice 2): a target RPE and a heart rate range follow the
    // same rules as the distance. The schema already guarantees that the two
    // heart rate bounds come together and in order.
    const hasIntensityInput =
      data.targetRpe != null || data.targetHrMin != null || data.targetHrMax != null;
    if (!cardio && hasIntensityInput) {
      throw new ApiError(400, 'Only a cardio exercise takes an RPE or heart rate target.');
    }
    const nextDurationSec =
      data.targetDurationSec !== undefined ? data.targetDurationSec : owned.targetDurationSec;
    if (cardio && data.targetDistanceM != null && nextDurationSec == null) {
      throw new ApiError(400, 'A distance target needs a duration target.');
    }
    if (cardio && hasIntensityInput && nextDurationSec == null) {
      throw new ApiError(400, 'An RPE or heart rate target needs a duration target.');
    }
    // Machine settings (slice 3): speed, incline, resistance level. Same rules.
    const hasMachineInput =
      data.targetSpeedKmh != null ||
      data.targetInclinePct != null ||
      data.targetResistanceLevel != null;
    if (!cardio && hasMachineInput) {
      throw new ApiError(
        400,
        'Only a cardio exercise takes a speed, incline or resistance target.',
      );
    }
    if (cardio && hasMachineInput && nextDurationSec == null) {
      throw new ApiError(400, 'A speed, incline or resistance target needs a duration target.');
    }
    // Clearing the duration clears the distance and the intensity with it, so
    // a stored row never holds one of them without a duration.
    const clearDistance = cardio && data.targetDurationSec === null;

    const updated = await db.$transaction(async (tx) => {
      // Replacing a row's exercise with one the workout already holds would
      // create the same duplicate POST refuses (issues #379, #426): the live
      // runner shares one set pool per exercise. Only a change of exercise is
      // checked, so a targets-only edit still saves, including on a row whose
      // workout already holds a duplicate from before this check.
      // A change of exercise takes the workout lock first, so a concurrent add
      // or swap to the same exercise waits and is then seen (issue #629,
      // lib/workout-lock.ts).
      const changesExercise = data.exerciseId !== owned.exerciseId;
      if (changesExercise) await lockWorkoutExercises(tx, owned.workoutId);
      const duplicate =
        changesExercise &&
        (await tx.programExercise.findFirst({
          where: {
            workoutId: owned.workoutId,
            exerciseId: data.exerciseId,
            id: { not: params.id },
          },
          select: { id: true },
        }));
      if (duplicate) {
        throw new ApiError(409, 'That exercise is already in this workout.');
      }

      return tx.programExercise.update({
        where: { id: params.id, workout: { program: { userId } } },
        data: {
          exerciseId: data.exerciseId,
          targetSets: data.targetSets,
          targetRepsMin: data.targetRepsMin,
          targetRepsMax: data.targetRepsMax,
          targetRIR: data.targetRIR,
          restSec: data.restSec,
          autoregulationMode: data.autoregulationMode ?? undefined,
          fatigueRate: data.fatigueRate,
          loadAdjustmentPct: data.loadAdjustmentPct,
          tempo: data.tempo ?? null,
          notes: data.notes ?? null,
          // Superset pairing (issue #146): absent = leave unchanged (Prisma
          // skips undefined), null = unpair, number = (re)pair.
          supersetGroup: data.supersetGroup,
          targetDurationSec: cardio ? data.targetDurationSec : null,
          targetDistanceM: cardio ? (clearDistance ? null : data.targetDistanceM) : null,
          targetRpe: cardio ? (clearDistance ? null : data.targetRpe) : null,
          targetHrMin: cardio ? (clearDistance ? null : data.targetHrMin) : null,
          targetHrMax: cardio ? (clearDistance ? null : data.targetHrMax) : null,
          targetSpeedKmh: cardio ? (clearDistance ? null : data.targetSpeedKmh) : null,
          targetInclinePct: cardio ? (clearDistance ? null : data.targetInclinePct) : null,
          targetResistanceLevel: cardio
            ? clearDistance
              ? null
              : data.targetResistanceLevel
            : null,
        },
        include: { exercise: true },
      });
    });
    return NextResponse.json(updated);
  } catch (err) {
    return handleApiError(err);
  }
}

export async function DELETE(_req: Request, props: Params) {
  const params = await props.params;
  try {
    const userId = await requireApiUserId();
    await db.programExercise.delete({
      where: { id: params.id, workout: { program: { userId } } },
    });
    return NextResponse.json({ ok: true });
  } catch (err) {
    return handleApiError(err);
  }
}
