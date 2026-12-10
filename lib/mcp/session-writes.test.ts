// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  MCP_LOG_SESSION_MAX_EXERCISES,
  MCP_LOG_SESSION_MAX_SETS,
  MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE,
} from './limits';
import {
  logSessionExerciseSchema,
  logSessionInputShape,
  matchEntries,
  spreadSetTimes,
} from './session-writes';

const input = z.object(logSessionInputShape);
const valid = {
  importKey: 'sheet-2026-12-01/legs',
  startedAt: '2026-12-01T18:00:00+01:00',
  durationMin: 60,
  exercises: [{ name: 'Back Squat', sets: [{ weight: 100, reps: 5 }] }],
};

describe('spreadSetTimes', () => {
  it('spreads the sets evenly inside the window, the last one at the finish', () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const finish = new Date('2026-12-01T11:00:00Z');
    expect(spreadSetTimes(start, finish, 4).map((date) => date.toISOString())).toEqual([
      '2026-12-01T10:15:00.000Z',
      '2026-12-01T10:30:00.000Z',
      '2026-12-01T10:45:00.000Z',
      '2026-12-01T11:00:00.000Z',
    ]);
    expect(spreadSetTimes(start, finish, 0)).toEqual([]);
  });

  it('keeps every time strictly after the start and never past the finish', () => {
    const start = new Date('2026-12-01T10:00:00Z');
    const finish = new Date(start.getTime() + 60_000);
    const times = spreadSetTimes(start, finish, MCP_LOG_SESSION_MAX_SETS);
    for (const time of times) {
      expect(time.getTime()).toBeGreaterThan(start.getTime());
      expect(time.getTime()).toBeLessThanOrEqual(finish.getTime());
    }
    // In the order given.
    expect([...times].sort((a, b) => a.getTime() - b.getTime())).toEqual(times);
  });
});

describe('log_session input', () => {
  it('accepts a well-formed import', () => {
    expect(input.safeParse(valid).success).toBe(true);
  });

  it.each([
    ['an importKey with spaces', { importKey: 'my sheet' }],
    ['an empty importKey', { importKey: '' }],
    ['a start without an offset', { startedAt: '2026-12-01T18:00:00' }],
    ['a duration of zero', { durationMin: 0 }],
    ['a duration over 24 hours', { durationMin: 24 * 60 + 1 }],
    ['no exercise', { exercises: [] }],
    [
      'too many exercises',
      { exercises: Array(MCP_LOG_SESSION_MAX_EXERCISES + 1).fill(valid.exercises[0]) },
    ],
    [
      'too many sets in all',
      {
        exercises: Array(4).fill({
          name: 'Back Squat',
          sets: Array(Math.ceil((MCP_LOG_SESSION_MAX_SETS + 1) / 4)).fill({ weight: 1, reps: 1 }),
        }),
      },
    ],
  ])('refuses %s', (_label, patch) => {
    expect(input.safeParse({ ...valid, ...patch }).success).toBe(false);
  });

  it('takes exactly one of exerciseId or name, and the set bounds of the app', () => {
    const set = { weight: 100, reps: 5 };
    expect(logSessionExerciseSchema.safeParse({ sets: [set] }).success).toBe(false);
    expect(
      logSessionExerciseSchema.safeParse({ exerciseId: 'abc', name: 'Squat', sets: [set] }).success,
    ).toBe(false);
    expect(logSessionExerciseSchema.safeParse({ exerciseId: 'abc', sets: [set] }).success).toBe(
      true,
    );
    expect(logSessionExerciseSchema.safeParse({ name: 'Squat', sets: [] }).success).toBe(false);
    expect(
      logSessionExerciseSchema.safeParse({
        name: 'Squat',
        sets: Array(MCP_LOG_SESSION_MAX_SETS_PER_EXERCISE + 1).fill(set),
      }).success,
    ).toBe(false);
    for (const bad of [
      { weight: 501, reps: 5 },
      { weight: 100, reps: 101 },
      { weight: 100, reps: 5, rir: 6 },
      { durationSec: 0 },
      { durationSec: 60, avgHr: 300 },
      { durationSec: 60, inclinePct: 41 },
      { weight: 100, reps: 5, notes: 'x'.repeat(501) },
    ]) {
      expect(logSessionExerciseSchema.safeParse({ name: 'Squat', sets: [bad] }).success).toBe(
        false,
      );
    }
    // A cardio set needs no weight or reps.
    expect(
      logSessionExerciseSchema.safeParse({ name: 'Rower', sets: [{ durationSec: 600 }] }).success,
    ).toBe(true);
  });
});

// Issue #632: log_session takes an exact name (case and outer spaces aside),
// never the near-duplicate tier the program paths use since #633.
describe('matchEntries', () => {
  const catalog = [
    { id: 'ex-push', name: 'Push-up', category: 'COMPOUND' as const },
    { id: 'ex-squat', name: 'Back Squat', category: 'COMPOUND' as const },
  ];

  it('matches by id, by exact name and by name without case or outer spaces', () => {
    expect(
      matchEntries(catalog, [
        { exerciseId: 'ex-squat' },
        { name: 'Push-up' },
        { name: '  back squat ' },
      ]).map((row) => row?.id),
    ).toEqual(['ex-squat', 'ex-push', 'ex-squat']);
  });

  it('matches no near-duplicate spelling of a catalog name', () => {
    expect(
      matchEntries(catalog, [{ name: 'Push-ups' }, { name: 'Pushup' }, { name: 'Back Squats' }]),
    ).toEqual([undefined, undefined, undefined]);
  });
});
