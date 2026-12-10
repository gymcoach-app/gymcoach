import { describe, it, expect } from 'vitest';
import { setCreateSchema } from '@/lib/schemas/set';
import {
  blockFitsRequest,
  isReplayOf,
  isSameKeyedSet,
  storedSetFields,
} from '@/lib/set-idempotency';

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
  ] as const)('tells a different %s apart', (key, value) => {
    expect(isSameKeyedSet(stored, { ...stored, [key]: value }, false)).toBe(false);
  });

  it('tells a block the request could not have been stored as apart', () => {
    const inBlock2 = { ...stored, block: 2 };
    expect(isSameKeyedSet(inBlock2, { ...inBlock2 }, false)).toBe(true);
    expect(isSameKeyedSet(inBlock2, { ...inBlock2, block: 1 }, false)).toBe(false);
    expect(isSameKeyedSet(inBlock2, { ...inBlock2, block: null }, false)).toBe(false);
  });

  it('ignores the set number and block the server decides for an amend', () => {
    expect(isSameKeyedSet(stored, { ...stored, setNumber: 9, block: 1 }, true)).toBe(true);
    expect(isSameKeyedSet(stored, { ...stored, setNumber: 9, weight: 1 }, true)).toBe(false);
  });
});

describe('blockFitsRequest', () => {
  // The stored block depends on how often the workout held the exercise when
  // the set was recorded, which may have changed by the replay: the requested
  // block is checked against every workout shape that could have stored it.
  it('accepts any request for a set stored without a block (exercise not repeated then)', () => {
    for (const requested of [null, 0, 1, 2]) {
      expect(blockFitsRequest(null, requested)).toBe(true);
    }
  });

  it('accepts only the same request for a set stored in a later block', () => {
    expect(blockFitsRequest(2, 2)).toBe(true);
    expect(blockFitsRequest(2, 1)).toBe(false);
    expect(blockFitsRequest(2, 0)).toBe(false);
    expect(blockFitsRequest(2, null)).toBe(false);
  });

  it('accepts the requests normalized to the first block, and refuses block 1', () => {
    expect(blockFitsRequest(0, null)).toBe(true);
    expect(blockFitsRequest(0, 0)).toBe(true);
    // Past the end of a workout that held the exercise twice.
    expect(blockFitsRequest(0, 2)).toBe(true);
    // Block 1 exists in every workout that stores a block, so it is kept.
    expect(blockFitsRequest(0, 1)).toBe(false);
  });
});

describe('isReplayOf', () => {
  // Issue #628: a replay is judged on the stored set and the request alone,
  // never on the exercise as it is now, whose category may have changed since
  // the first send.
  const cardioRequest = setCreateSchema.parse({
    exerciseId: 'ex1',
    setNumber: 1,
    weight: 0,
    reps: 0,
    durationSec: 750,
    distanceM: 2500,
    clientKey: 'loc_1',
  });
  const storedStrength = { ...storedSetFields(strength, false), block: null };
  const storedCardio = { ...storedSetFields(cardioRequest, true), block: null };

  it('recognizes a strength set and a cardio set from the request alone', () => {
    expect(isReplayOf(storedStrength, strength, false)).toBe(true);
    expect(isReplayOf(storedCardio, cardioRequest, false)).toBe(true);
    // Ignored strength fields on a cardio replay do not matter.
    expect(isReplayOf(storedCardio, { ...cardioRequest, weight: 40, reps: 8 }, false)).toBe(true);
  });

  it('still tells a different payload apart under either normalization', () => {
    expect(isReplayOf(storedStrength, { ...strength, weight: 85 }, false)).toBe(false);
    expect(isReplayOf(storedStrength, { ...strength, exerciseId: 'ex2' }, false)).toBe(false);
    expect(isReplayOf(storedStrength, cardioRequest, false)).toBe(false);
    expect(isReplayOf(storedCardio, { ...cardioRequest, durationSec: 800 }, false)).toBe(false);
    expect(isReplayOf(storedCardio, strength, false)).toBe(false);
  });

  it('does not match a stored 0 kg x 1 strength set against other weights and reps', () => {
    // The cardio normalization blanks weight, reps and RIR to 0 / 1 / null:
    // tried on a strength request, it would match this row whatever was sent.
    const zeroByOne = setCreateSchema.parse({ ...strength, weight: 0, reps: 1, rir: null });
    const storedZero = { ...storedSetFields(zeroByOne, false), block: null };
    expect(isReplayOf(storedZero, zeroByOne, false)).toBe(true);
    expect(isReplayOf(storedZero, { ...zeroByOne, weight: 20, reps: 8, rir: 2 }, false)).toBe(
      false,
    );
  });

  it('checks the requested block against the stored one', () => {
    const inBlock2 = { ...storedStrength, block: 2 };
    expect(isReplayOf(inBlock2, { ...strength, block: 2 }, false)).toBe(true);
    expect(isReplayOf(inBlock2, { ...strength, block: 1 }, false)).toBe(false);
  });
});
