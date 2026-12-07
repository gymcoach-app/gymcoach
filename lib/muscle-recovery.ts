// Per-muscle-group recovery score (issue #539). Pure and deterministic: no
// database, no clock of its own. The caller passes the working sets of the
// recovery window and the instant to score at.
//
// Model, deliberately simple and explainable:
// - every hard set (a working strength set: no warm-up, no cardio) leaves one
//   unit of fatigue on its exercise's muscle group;
// - that unit fades linearly to zero over RECOVERY_WINDOW_HOURS;
// - FULL_FATIGUE_SETS units of fatigue still present read as 0, none as 100.
// So a muscle that received no hard set in the window scores 100, and a heavy
// session (8 or more hard sets) 12 hours ago scores under 20.
//
// The score is a ranking signal for "what is fresh today", not a physiological
// measurement: it knows nothing about load, effort, sleep or the lifter.

import { MuscleGroup } from '@/lib/prisma-client';

// A hard set stops counting this long after it was done.
export const RECOVERY_WINDOW_HOURS = 72;

// Fresh fatigue units (hard sets done just now) that read as a score of 0.
export const FULL_FATIGUE_SETS = 8;

const MS_PER_HOUR = 60 * 60 * 1000;

export interface RecoverySetInput {
  muscleGroup: MuscleGroup;
  completedAt: Date;
  isWarmup?: boolean | null;
  // Set on a cardio set only (lib/cardio.ts); such a set is not a hard set.
  durationSec?: number | null;
}

export interface MuscleRecovery {
  // 0 (just trained hard) to 100 (fully recovered), a whole number.
  score: number;
  // Hard sets still inside the recovery window.
  hardSets: number;
  // Hours since the most recent hard set of the window, one decimal; null
  // when the window holds none.
  hoursSinceLastHardSet: number | null;
}

export type MuscleRecoveryMap = Record<MuscleGroup, MuscleRecovery>;

// Every muscle group a score is computed for, in schema order. OTHER (the
// bucket of unclassified imports) is scored too, so the map is total.
export const RECOVERY_MUSCLE_GROUPS = Object.values(MuscleGroup) as MuscleGroup[];

// The earliest completedAt that can still change a score at `now`: what a
// caller filters its query on.
export function recoveryWindowStart(now: Date): Date {
  return new Date(now.getTime() - RECOVERY_WINDOW_HOURS * MS_PER_HOUR);
}

// Scores every muscle group at `now` from the given sets. Sets outside the
// window, warm-ups and cardio sets are ignored. A set stamped after `now`
// (clock skew between a phone and the server) counts as done at `now`.
export function computeMuscleRecovery(
  sets: readonly RecoverySetInput[],
  now: Date,
): MuscleRecoveryMap {
  const fatigue = new Map<MuscleGroup, number>();
  const hardSets = new Map<MuscleGroup, number>();
  const lastHours = new Map<MuscleGroup, number>();

  for (const set of sets) {
    if (set.isWarmup || set.durationSec != null) continue;
    const completedMs = set.completedAt.getTime();
    if (!Number.isFinite(completedMs)) continue;
    const hours = Math.max(0, (now.getTime() - completedMs) / MS_PER_HOUR);
    if (hours >= RECOVERY_WINDOW_HOURS) continue;

    const group = set.muscleGroup;
    fatigue.set(group, (fatigue.get(group) ?? 0) + (1 - hours / RECOVERY_WINDOW_HOURS));
    hardSets.set(group, (hardSets.get(group) ?? 0) + 1);
    const previous = lastHours.get(group);
    if (previous === undefined || hours < previous) lastHours.set(group, hours);
  }

  const out = {} as MuscleRecoveryMap;
  for (const group of RECOVERY_MUSCLE_GROUPS) {
    const load = Math.min(1, (fatigue.get(group) ?? 0) / FULL_FATIGUE_SETS);
    const last = lastHours.get(group);
    out[group] = {
      score: Math.round(100 * (1 - load)),
      hardSets: hardSets.get(group) ?? 0,
      hoursSinceLastHardSet: last === undefined ? null : Math.round(last * 10) / 10,
    };
  }
  return out;
}

// Muscle groups from the most to the least recovered. Ties keep schema order,
// so the result is stable for equal scores.
export function rankByRecovery(recovery: MuscleRecoveryMap): MuscleGroup[] {
  return [...RECOVERY_MUSCLE_GROUPS].sort((a, b) => recovery[b].score - recovery[a].score);
}
