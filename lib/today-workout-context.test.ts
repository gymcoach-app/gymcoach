import { describe, it, expect } from 'vitest';
import { computeMuscleRecovery } from '@/lib/muscle-recovery';
import {
  TODAY_CONTEXT_MARKER,
  TODAY_MAX_LISTED_EQUIPMENT,
  TODAY_MAX_LISTED_EXERCISES,
  buildTodayContext,
  lastTopSets,
  todayAvailability,
  todayUserMessage,
  type TodayContextInput,
  type TodayExerciseRow,
} from './today-workout-context';

const NOW = new Date('2026-12-07T18:00:00.000Z');
const hoursAgo = (hours: number) => new Date(NOW.getTime() - hours * 60 * 60 * 1000);

const BENCH: TodayExerciseRow = {
  id: 'ex_bench',
  name: 'Barbell bench press',
  muscleGroup: 'CHEST',
  category: 'COMPOUND',
  equipmentType: 'BARBELL',
};
const SQUAT: TodayExerciseRow = {
  id: 'ex_squat',
  name: 'Back squat',
  muscleGroup: 'QUADS',
  category: 'COMPOUND',
  equipmentType: 'BARBELL',
};
const CURL: TodayExerciseRow = {
  id: 'ex_curl',
  name: 'EZ-bar curl',
  muscleGroup: 'BICEPS',
  category: 'ISOLATION',
  equipmentType: 'BARBELL',
};

function input(overrides: Partial<TodayContextInput> = {}): TodayContextInput {
  return {
    minutes: 45,
    focus: null,
    profile: { goal: null, weeklyFrequency: null },
    recovery: computeMuscleRecovery([], NOW),
    readiness: null,
    gym: null,
    exercises: [SQUAT, CURL, BENCH],
    lastTopSets: new Map(),
    ...overrides,
  };
}

describe('lastTopSets (issue #539)', () => {
  it('takes the heaviest set of the most recent session of each exercise', () => {
    const top = lastTopSets(
      [
        { exerciseId: 'ex_bench', sessionId: 's_old', weight: 90, reps: 5, completedAt: hoursAgo(200) },
        { exerciseId: 'ex_bench', sessionId: 's_new', weight: 70, reps: 8, completedAt: hoursAgo(50) },
        { exerciseId: 'ex_bench', sessionId: 's_new', weight: 72.5, reps: 6, completedAt: hoursAgo(49.9) },
        { exerciseId: 'ex_bench', sessionId: 's_new', weight: 72.5, reps: 7, completedAt: hoursAgo(49.8) },
        { exerciseId: 'ex_curl', sessionId: 's_old', weight: 30, reps: 12, completedAt: hoursAgo(200) },
      ],
      NOW,
    );
    expect(top.get('ex_bench')).toEqual({ weightKg: 72.5, reps: 7, daysAgo: 2 });
    expect(top.get('ex_curl')).toEqual({ weightKg: 30, reps: 12, daysAgo: 8 });
    expect(top.has('ex_squat')).toBe(false);
  });

  it('does not depend on the order of the rows', () => {
    const rows = [
      { exerciseId: 'ex_bench', sessionId: 's_new', weight: 70, reps: 8, completedAt: hoursAgo(5) },
      { exerciseId: 'ex_bench', sessionId: 's_old', weight: 90, reps: 5, completedAt: hoursAgo(100) },
    ];
    expect(lastTopSets(rows, NOW)).toEqual(lastTopSets([...rows].reverse(), NOW));
    expect(lastTopSets(rows, NOW).get('ex_bench')).toEqual({ weightKg: 70, reps: 8, daysAgo: 0 });
  });
});

describe('buildTodayContext', () => {
  it('lists the most recovered muscle groups first and sends no id', () => {
    const recovery = computeMuscleRecovery(
      Array.from({ length: 8 }, () => ({ muscleGroup: 'CHEST' as const, completedAt: hoursAgo(6) })),
      NOW,
    );
    const context = buildTodayContext(
      input({ recovery, lastTopSets: new Map([['ex_bench', { weightKg: 80, reps: 6, daysAgo: 0 }]]) }),
    );
    expect(context.availableExercises.map((e) => e.name)).toEqual([
      'EZ-bar curl',
      'Back squat',
      'Barbell bench press',
    ]);
    expect(context.availableExercises[2]).toEqual({
      name: 'Barbell bench press',
      muscleGroup: 'CHEST',
      category: 'COMPOUND',
      equipmentType: 'BARBELL',
      lastTopSet: { weightKg: 80, reps: 6, daysAgo: 0 },
    });
    expect(context.availableExercises[0]).not.toHaveProperty('lastTopSet');
    expect(JSON.stringify(context)).not.toContain('ex_');
    expect(context.recovery.CHEST.score).toBeLessThan(40);
  });

  it('lists the exercises of the focus before the others', () => {
    const context = buildTodayContext(input({ focus: 'LOWER' }));
    expect(context.availableExercises.map((e) => e.name)).toEqual([
      'Back squat',
      'Barbell bench press',
      'EZ-bar curl',
    ]);
    expect(context.request).toEqual({ minutes: 45, focus: 'LOWER', gymConstrained: false });
  });

  it('marks the request as gym-constrained and names the gym when one is chosen', () => {
    const context = buildTodayContext(
      input({
        gym: {
          name: 'Hotel gym',
          hasDumbbells: true,
          hasBarbell: false,
          equipment: [{ name: 'Leg press', equipmentType: 'MACHINE' }],
        },
      }),
    );
    expect(context.request.gymConstrained).toBe(true);
    expect(context.gym).toEqual({
      name: 'Hotel gym',
      hasDumbbells: true,
      hasBarbell: false,
      equipment: [{ name: 'Leg press', equipmentType: 'MACHINE' }],
    });
  });

  it('caps the exercise list and the equipment list', () => {
    const many = Array.from({ length: TODAY_MAX_LISTED_EXERCISES + 25 }, (_, i) => ({
      ...BENCH,
      id: `ex_${i}`,
      name: `Exercise ${String(i).padStart(3, '0')}`,
    }));
    const context = buildTodayContext(
      input({
        exercises: many,
        gym: {
          name: 'Big gym',
          hasDumbbells: true,
          hasBarbell: true,
          equipment: Array.from({ length: TODAY_MAX_LISTED_EQUIPMENT + 5 }, (_, i) => ({
            name: `Item ${i}`,
            equipmentType: 'MACHINE' as const,
          })),
        },
      }),
    );
    expect(context.availableExercises).toHaveLength(TODAY_MAX_LISTED_EXERCISES);
    expect(context.gym?.equipment).toHaveLength(TODAY_MAX_LISTED_EQUIPMENT);
  });

  it('is deterministic', () => {
    expect(buildTodayContext(input())).toEqual(buildTodayContext(input()));
  });

  // Issue #611: with a gym, each exercise says what the gym says of it, and
  // within one muscle group the sure ones are listed first.
  describe('availability at the gym', () => {
    const gym = { name: 'Hotel gym', hasDumbbells: true, hasBarbell: false, equipment: [] };
    const PEC_DECK: TodayExerciseRow = {
      id: 'ex_pec',
      name: 'A pec deck',
      muscleGroup: 'CHEST',
      category: 'ISOLATION',
      equipmentType: 'MACHINE',
      availability: 'unknown',
    };
    const PUSH_UP: TodayExerciseRow = {
      id: 'ex_push',
      name: 'Push-up',
      muscleGroup: 'CHEST',
      category: 'COMPOUND',
      equipmentType: 'BODYWEIGHT',
      availability: 'bodyweight',
    };
    const DB_PRESS: TodayExerciseRow = {
      id: 'ex_db',
      name: 'Dumbbell bench press',
      muscleGroup: 'CHEST',
      category: 'COMPOUND',
      equipmentType: 'DUMBBELL',
      availability: 'confirmed',
    };

    it('carries it and lists confirmed, then bodyweight, then unknown', () => {
      const context = buildTodayContext(input({ gym, exercises: [PEC_DECK, PUSH_UP, DB_PRESS] }));
      expect(context.availableExercises.map((e) => [e.name, e.availability])).toEqual([
        ['Dumbbell bench press', 'confirmed'],
        ['Push-up', 'bodyweight'],
        ['A pec deck', 'unknown'],
      ]);
    });

    it('sends none without a gym', () => {
      const context = buildTodayContext(input({ exercises: [PEC_DECK, PUSH_UP, DB_PRESS] }));
      for (const exercise of context.availableExercises) {
        expect(exercise).not.toHaveProperty('availability');
      }
    });

    it('maps the gym rule and never lists what the gym does not offer', () => {
      expect(todayAvailability('available')).toBe('confirmed');
      expect(todayAvailability('no-equipment')).toBe('bodyweight');
      expect(todayAvailability('unknown')).toBe('unknown');
      expect(todayAvailability('missing')).toBeNull();
      expect(todayAvailability('excluded')).toBeNull();
    });
  });
});

describe('todayUserMessage', () => {
  it('carries the context as JSON after the marker', () => {
    const context = buildTodayContext(input());
    const message = todayUserMessage(context);
    const at = message.indexOf(TODAY_CONTEXT_MARKER);
    expect(at).toBeGreaterThan(-1);
    expect(JSON.parse(message.slice(at + TODAY_CONTEXT_MARKER.length))).toEqual(
      JSON.parse(JSON.stringify(context)),
    );
  });
});
