import { NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { ApiError, handleApiError, parseJsonBody, requireApiUserId } from '@/lib/api';
import {
  adjustmentCardioClears,
  adjustmentCardioPrescription,
  applyAdjustmentsSchema,
  touchesCardioTarget,
  type Adjustment,
} from '@/lib/coach-adjustments';
import { isCardioExercise } from '@/lib/cardio-target';
import { applyCardioPrescription, type StoredCardioTarget } from '@/lib/schemas/cardio-target';

interface Params {
  params: Promise<{ id: string }>;
}

// POST /api/coach/[id]/apply
// Applies the adjustments validated by the user to the active program:
// - updates the matching `ProgramExercise` records by exercise name
// - on a cardio exercise, lays the proposed cardio targets (duration,
//   distance, RPE, heart rate range, speed, incline, resistance) over the ones
//   the row stores and writes them only when the result holds the rules of the
//   program editor; a cardio field sent as null clears that value (absent
//   leaves it unchanged); the sets, reps, RIR and rest of a cardio row are
//   placeholders and are left alone
// - appends any notes to `ProgramExercise.notes` (prefixed with the date for
//   traceability)
// - marks the `CoachSession` as applied (`appliedAt`).
export async function POST(req: Request, props: Params) {
  const params = await props.params;
  try {
    const userId = await requireApiUserId();
    const { adjustments } = await parseJsonBody(req, applyAdjustmentsSchema);

    // Scoped read (issue #317): ownership is part of the query, not a
    // separate comparison that a later edit could drop.
    const coachSession = await db.coachSession.findFirst({
      where: { id: params.id, userId },
    });
    if (!coachSession) {
      throw new ApiError(404, 'Debrief not found.');
    }

    const activeProgram = await db.program.findFirst({
      where: { userId, isActive: true },
      include: {
        workouts: {
          include: {
            exercises: {
              include: { exercise: { select: { id: true, name: true, category: true } } },
            },
          },
        },
      },
    });
    if (!activeProgram) {
      throw new ApiError(400, 'No active program to apply the adjustments to.');
    }

    // Index of ProgramExercise by exercise name (in case of duplicates, we
    // collect every occurrence to apply everywhere in the program).
    const byExerciseName = new Map<string, typeof activeProgram.workouts[number]['exercises']>();
    for (const w of activeProgram.workouts) {
      for (const pe of w.exercises) {
        const key = pe.exercise.name;
        const arr = byExerciseName.get(key);
        if (arr) arr.push(pe);
        else byExerciseName.set(key, [pe]);
      }
    }

    const today = new Date().toISOString().slice(0, 10);
    const applied: Array<{ exerciseName: string; programExerciseIds: string[] }> = [];
    const skipped: Array<{ exerciseName: string; reason: string }> = [];

    for (const adj of adjustments) {
      const matches = byExerciseName.get(adj.exerciseName);
      if (!matches || matches.length === 0) {
        skipped.push({
          exerciseName: adj.exerciseName,
          reason: 'Exercise not found in the active program.',
        });
        continue;
      }

      // The sets, reps, RIR and rest of a cardio row are placeholders, and a
      // load means nothing on it: an adjustment of a cardio exercise that
      // carries only those (no cardio target, no note of its own) changes
      // nothing, so it is reported as skipped rather than applied, and its
      // summary is not written as a note (issue #617). An exercise name is
      // one catalog exercise, so its rows are all cardio or all strength.
      if (isCardioExercise(matches[0]!.exercise) && onlyStrengthSuggestions(adj)) {
        skipped.push({
          exerciseName: adj.exerciseName,
          reason:
            'Only sets, reps, RIR, rest or load were suggested, and they do not apply to a cardio exercise.',
        });
        continue;
      }

      // Build the update object from the fields that are present.
      const data: {
        targetRepsMin?: number;
        targetRepsMax?: number;
        targetSets?: number;
        targetRIR?: number;
        restSec?: number;
        notes?: string;
      } = {};
      if (adj.suggestedRepsMin != null) data.targetRepsMin = adj.suggestedRepsMin;
      if (adj.suggestedRepsMax != null) data.targetRepsMax = adj.suggestedRepsMax;
      if (adj.suggestedSets != null) data.targetSets = adj.suggestedSets;
      if (adj.suggestedRIR != null) data.targetRIR = adj.suggestedRIR;
      if (adj.suggestedRestSec != null) data.restSec = adj.suggestedRestSec;

      // Safeguard: if min > max after the update, we swap them silently (the AI
      // can be wrong, we avoid a silent business-rule violation).
      if (
        data.targetRepsMin != null &&
        data.targetRepsMax != null &&
        data.targetRepsMin > data.targetRepsMax
      ) {
        const tmp = data.targetRepsMin;
        data.targetRepsMin = data.targetRepsMax;
        data.targetRepsMax = tmp;
      }

      // Cardio targets (issue #558, slice 4). Only a cardio exercise takes
      // them, as in the program editor; on any other row they are ignored.
      // Each matching row is checked before anything is written, so an
      // adjustment whose result would break a rule (a distance on a row with
      // no duration, half a heart rate range) changes none of them: the
      // same exercise in two workouts is one adjustment, applied to both rows
      // or to neither.
      // A field sent as null clears the value (the user emptied it in the
      // form); an absent one leaves it unchanged. Clearing the duration
      // clears the whole target, as the editor does.
      const cardioTargets = new Map<string, StoredCardioTarget>();
      let refusal: string | null = null;
      if (touchesCardioTarget(adj)) {
        const prescription = adjustmentCardioPrescription(adj);
        const clears = adjustmentCardioClears(adj);
        for (const pe of matches) {
          if (!isCardioExercise(pe.exercise)) continue;
          const result = applyCardioPrescription(
            prescription,
            {
              targetDurationSec: pe.targetDurationSec,
              targetDistanceM: pe.targetDistanceM,
              targetRpe: pe.targetRpe,
              targetHrMin: pe.targetHrMin,
              targetHrMax: pe.targetHrMax,
              targetSpeedKmh: pe.targetSpeedKmh,
              targetInclinePct: pe.targetInclinePct,
              targetResistanceLevel: pe.targetResistanceLevel,
            },
            clears,
          );
          if (!result.ok) {
            const rules = [...new Set(result.issues.map((issue) => issue.message))];
            refusal = `Invalid cardio target: ${rules.join('; ')}.`;
            break;
          }
          cardioTargets.set(pe.id, result.target);
        }
      }
      if (refusal) {
        skipped.push({ exerciseName: adj.exerciseName, reason: refusal });
        continue;
      }

      const ids: string[] = [];
      for (const pe of matches) {
        // Build the notes block: we add a dated line on top of the existing
        // notes, rather than overwriting the history.
        // A load means nothing on a cardio row (issue #624): its note keeps
        // the coach's words only.
        const noteLine = buildNoteLine(
          today,
          adj.note,
          adj.summary,
          isCardioExercise(pe.exercise) ? null : adj.suggestedLoad,
        );
        const nextNotes = noteLine
          ? pe.notes
            ? `${noteLine}\n${pe.notes}`
            : noteLine
          : undefined;

        await db.programExercise.update({
          where: { id: pe.id },
          data: {
            ...(isCardioExercise(pe.exercise) ? (cardioTargets.get(pe.id) ?? {}) : data),
            ...(nextNotes !== undefined ? { notes: nextNotes } : {}),
          },
        });
        ids.push(pe.id);
      }
      applied.push({ exerciseName: adj.exerciseName, programExerciseIds: ids });
    }

    // The write carries userId too (issue #317): marking a debrief applied
    // stays scoped even if the ownership check above is ever removed.
    const updated = await db.coachSession.update({
      where: { id: params.id, userId },
      data: { appliedAt: new Date() },
    });

    return NextResponse.json({
      ok: true,
      appliedAt: updated.appliedAt,
      applied,
      skipped,
    });
  } catch (err) {
    return handleApiError(err);
  }
}

// True when the adjustment suggests a strength value (sets, reps, RIR, rest
// or a load) and nothing else a cardio row takes: no cardio target and no
// note of its own.
function onlyStrengthSuggestions(adj: Adjustment): boolean {
  const strength = [
    adj.suggestedRepsMin,
    adj.suggestedRepsMax,
    adj.suggestedSets,
    adj.suggestedRIR,
    adj.suggestedRestSec,
    adj.suggestedLoad,
  ].some((value) => value != null);
  return strength && !touchesCardioTarget(adj) && !adj.note?.trim();
}

function buildNoteLine(
  today: string,
  note: string | null | undefined,
  summary: string,
  suggestedLoad: number | null | undefined,
): string | null {
  const parts: string[] = [];
  if (note?.trim()) parts.push(note.trim());
  else parts.push(summary.trim());
  if (suggestedLoad != null) parts.push(`Target: ${suggestedLoad} kg`);
  if (parts.length === 0) return null;
  return `[Coach ${today}] ${parts.join(' · ')}`;
}
