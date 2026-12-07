import { describe, it, expect } from 'vitest';
import {
  FULL_FATIGUE_SETS,
  RECOVERY_MUSCLE_GROUPS,
  RECOVERY_WINDOW_HOURS,
  computeMuscleRecovery,
  rankByRecovery,
  recoveryWindowStart,
  type RecoverySetInput,
} from './muscle-recovery';
import type { MuscleGroup } from '@/lib/prisma-client';

const NOW = new Date('2026-12-07T18:00:00.000Z');

function hoursAgo(hours: number): Date {
  return new Date(NOW.getTime() - hours * 60 * 60 * 1000);
}

function sets(muscleGroup: MuscleGroup, count: number, hours: number): RecoverySetInput[] {
  return Array.from({ length: count }, () => ({ muscleGroup, completedAt: hoursAgo(hours) }));
}

describe('computeMuscleRecovery (issue #539)', () => {
  it('scores every muscle group 100 when there is no set', () => {
    const recovery = computeMuscleRecovery([], NOW);
    expect(Object.keys(recovery).sort()).toEqual([...RECOVERY_MUSCLE_GROUPS].sort());
    for (const group of RECOVERY_MUSCLE_GROUPS) {
      expect(recovery[group]).toEqual({ score: 100, hardSets: 0, hoursSinceLastHardSet: null });
    }
  });

  it('scores a heavy session 12 hours ago low, and leaves other muscles at 100', () => {
    const recovery = computeMuscleRecovery(sets('QUADS', 8, 12), NOW);
    // 8 sets, each with 1 - 12/72 of its fatigue left: 6.67 of 8 units.
    expect(recovery.QUADS.score).toBe(17);
    expect(recovery.QUADS.hardSets).toBe(8);
    expect(recovery.QUADS.hoursSinceLastHardSet).toBe(12);
    expect(recovery.CHEST.score).toBe(100);
  });

  it('recovers linearly with the hours since the sets', () => {
    const scoreAt = (hours: number) =>
      computeMuscleRecovery(sets('CHEST', FULL_FATIGUE_SETS, hours), NOW).CHEST.score;
    expect(scoreAt(0)).toBe(0);
    expect(scoreAt(18)).toBe(25);
    expect(scoreAt(36)).toBe(50);
    expect(scoreAt(54)).toBe(75);
    expect(scoreAt(RECOVERY_WINDOW_HOURS)).toBe(100);
    expect(scoreAt(RECOVERY_WINDOW_HOURS + 100)).toBe(100);
  });

  it('weights the score by the number of working sets', () => {
    const light = computeMuscleRecovery(sets('BICEPS', 2, 6), NOW).BICEPS.score;
    const heavy = computeMuscleRecovery(sets('BICEPS', 6, 6), NOW).BICEPS.score;
    expect(light).toBe(77);
    expect(heavy).toBe(31);
  });

  it('never goes below 0, however many sets were done', () => {
    expect(computeMuscleRecovery(sets('GLUTES', 40, 1), NOW).GLUTES.score).toBe(0);
  });

  it('adds up sets of different sessions and reports the most recent one', () => {
    const recovery = computeMuscleRecovery(
      [...sets('BACK_WIDTH', 4, 60), ...sets('BACK_WIDTH', 4, 24)],
      NOW,
    );
    // 4 * (1 - 60/72) + 4 * (1 - 24/72) = 0.667 + 2.667 = 3.33 of 8 units.
    expect(recovery.BACK_WIDTH.score).toBe(58);
    expect(recovery.BACK_WIDTH.hardSets).toBe(8);
    expect(recovery.BACK_WIDTH.hoursSinceLastHardSet).toBe(24);
  });

  it('ignores warm-up sets and cardio sets', () => {
    const recovery = computeMuscleRecovery(
      [
        { muscleGroup: 'QUADS', completedAt: hoursAgo(2), isWarmup: true },
        { muscleGroup: 'QUADS', completedAt: hoursAgo(2), durationSec: 1800 },
      ],
      NOW,
    );
    expect(recovery.QUADS).toEqual({ score: 100, hardSets: 0, hoursSinceLastHardSet: null });
  });

  it('counts a set stamped after now as done now', () => {
    const recovery = computeMuscleRecovery(sets('CALVES', 4, -3), NOW);
    expect(recovery.CALVES.score).toBe(50);
    expect(recovery.CALVES.hoursSinceLastHardSet).toBe(0);
  });

  it('ignores a set with an invalid date', () => {
    const recovery = computeMuscleRecovery(
      [{ muscleGroup: 'ABS', completedAt: new Date('not a date') }],
      NOW,
    );
    expect(recovery.ABS.score).toBe(100);
  });

  it('is deterministic and independent of the order of the sets', () => {
    const input = [...sets('CHEST', 5, 10), ...sets('TRICEPS', 3, 30), ...sets('CHEST', 2, 50)];
    const forward = computeMuscleRecovery(input, NOW);
    const backward = computeMuscleRecovery([...input].reverse(), NOW);
    expect(backward).toEqual(forward);
    expect(computeMuscleRecovery(input, NOW)).toEqual(forward);
  });
});

describe('rankByRecovery', () => {
  it('orders muscle groups from the freshest to the most fatigued', () => {
    const recovery = computeMuscleRecovery(
      [...sets('QUADS', 8, 6), ...sets('CHEST', 3, 30)],
      NOW,
    );
    const ranked = rankByRecovery(recovery);
    expect(ranked).toHaveLength(RECOVERY_MUSCLE_GROUPS.length);
    expect(ranked[ranked.length - 1]).toBe('QUADS');
    expect(ranked[ranked.length - 2]).toBe('CHEST');
    // Ties keep schema order.
    expect(ranked[0]).toBe('BACK_WIDTH');
  });
});

describe('recoveryWindowStart', () => {
  it('is the recovery window before now', () => {
    expect(recoveryWindowStart(NOW)).toEqual(hoursAgo(RECOVERY_WINDOW_HOURS));
  });
});
