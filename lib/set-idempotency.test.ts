import { describe, it, expect } from 'vitest';
import { setCreateSchema } from '@/lib/schemas/set';
import { isSameKeyedSet, storedSetFields } from '@/lib/set-idempotency';

// Replays of a keyed set (issue #496) are judged on the values the route
// stores, so the comparison has to normalize exactly as the route does.

const strength = setCreateSchema.parse({
  exerciseId: 'ex1',
  setNumber: 2,
  weight: 82.5,
  reps: 7,
  rir: 2,
  notes: '  offline set ',
  clientKey: 'loc_1',
});

describe('storedSetFields', () => {
  it('keeps the strength fields and clears the cardio ones on a strength set', () => {
    expect(storedSetFields({ ...strength, durationSec: 60 }, false)).toEqual({
      exerciseId: 'ex1',
      setNumber: 2,
      weight: 82.5,
      reps: 7,
      rir: 2,
      durationSec: null,
      distanceM: null,
      avgHr: null,
      maxHr: null,
      speedKmh: null,
      inclinePct: null,
      resistanceLevel: null,
      notes: 'offline set',
      isWarmup: false,
      isDropSet: false,
    });
  });

  it('stores a cardio set as weight 0 / reps 1 without RIR', () => {
    const cardio = setCreateSchema.parse({
      exerciseId: 'run',
      setNumber: 1,
      weight: 40,
      reps: 8,
      rir: 3,
      durationSec: 750,
      distanceM: 2500,
      speedKmh: 12,
    });
    expect(storedSetFields(cardio, true)).toMatchObject({
      weight: 0,
      reps: 1,
      rir: null,
      durationSec: 750,
      distanceM: 2500,
      speedKmh: 12,
      inclinePct: null,
    });
  });
});

describe('isSameKeyedSet', () => {
  const stored = { ...storedSetFields(strength, false), block: null };

  it('matches the same stored values', () => {
    expect(isSameKeyedSet(stored, { ...stored }, false)).toBe(true);
  });

  it.each([
    ['weight', 85],
    ['reps', 8],
    ['rir', null],
    ['notes', null],
    ['isWarmup', true],
    ['exerciseId', 'ex2'],
    ['setNumber', 3],
    ['block', 1],
  ] as const)('tells a different %s apart', (key, value) => {
    expect(isSameKeyedSet(stored, { ...stored, [key]: value }, false)).toBe(false);
  });

  it('ignores the set number and block the server decides for an amend', () => {
    expect(isSameKeyedSet(stored, { ...stored, setNumber: 9, block: 1 }, true)).toBe(true);
    expect(isSameKeyedSet(stored, { ...stored, setNumber: 9, weight: 1 }, true)).toBe(false);
  });
});
