import { describe, it, expect } from 'vitest';
import {
  CARDIO_PRESCRIPTION_KEYS,
  EMPTY_STORED_CARDIO_TARGET,
  GENERATED_CARDIO_FIELD,
  STORED_KEY_OF,
  SUGGESTED_CARDIO_FIELD,
  applyCardioPrescription,
  generatedCardioShape,
  hasCardioPrescription,
  prescriptionToStored,
  readCardioPrescription,
  storedCardioTargetSchema,
  suggestedCardioShape,
  type CardioPrescriptionKey,
} from './cardio-target';
import { programExerciseInputSchema } from './program-exercise';
import { z } from 'zod';

// Issue #558, slice 4: the cardio values the AI writes are held to the rules
// of the program editor. One set of bounds, three writers.

const editorRow = {
  exerciseId: 'ex1',
  targetSets: 1,
  targetRepsMin: 1,
  targetRepsMax: 1,
  targetRIR: 0,
  restSec: 60,
};

describe('storedCardioTargetSchema', () => {
  it('accepts an empty target and a full one', () => {
    expect(storedCardioTargetSchema.safeParse(EMPTY_STORED_CARDIO_TARGET).success).toBe(true);
    const full = {
      targetDurationSec: 1200,
      targetDistanceM: 3000,
      targetRpe: 5,
      targetHrMin: 130,
      targetHrMax: 150,
      targetSpeedKmh: 9,
      targetInclinePct: 1,
      targetResistanceLevel: 6,
    };
    expect(storedCardioTargetSchema.parse(full)).toEqual(full);
  });

  it('stores the incline to one decimal, like the editor', () => {
    const parsed = storedCardioTargetSchema.parse({
      ...EMPTY_STORED_CARDIO_TARGET,
      targetDurationSec: 600,
      targetInclinePct: 2.25,
    });
    expect(parsed.targetInclinePct).toBe(2.3);
  });

  it.each([
    'targetDistanceM',
    'targetRpe',
    'targetSpeedKmh',
    'targetInclinePct',
    'targetResistanceLevel',
  ] as const)('refuses %s without a duration', (key) => {
    const result = storedCardioTargetSchema.safeParse({ ...EMPTY_STORED_CARDIO_TARGET, [key]: 5 });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.issues.map((i) => i.path[0])).toEqual([key]);
  });

  it('refuses half a heart rate range and a range written backwards', () => {
    const base = { ...EMPTY_STORED_CARDIO_TARGET, targetDurationSec: 600 };
    expect(storedCardioTargetSchema.safeParse({ ...base, targetHrMin: 130 }).success).toBe(false);
    expect(storedCardioTargetSchema.safeParse({ ...base, targetHrMax: 150 }).success).toBe(false);
    expect(
      storedCardioTargetSchema.safeParse({ ...base, targetHrMin: 150, targetHrMax: 130 }).success,
    ).toBe(false);
    expect(
      storedCardioTargetSchema.safeParse({ ...base, targetHrMin: 140, targetHrMax: 140 }).success,
    ).toBe(true);
  });

  // The bounds are defined once and the editor schema is built from them:
  // every value at or past a bound gets the same answer from both.
  it.each([
    ['targetDurationSec', [0, 1, 1.5, 86400, 86401]],
    ['targetDistanceM', [-1, 0, 0.5, 1000000, 1000001]],
    ['targetRpe', [0, 1, 5.5, 10, 11]],
    ['targetSpeedKmh', [-1, 0, 0.1, 100, 100.1]],
    ['targetInclinePct', [-15.1, -15, 0, 40, 40.1]],
    ['targetResistanceLevel', [0, 1, 2.5, 100, 101]],
  ] as const)('agrees with the editor schema on %s', (key, values) => {
    for (const value of values) {
      const stored = storedCardioTargetSchema.safeParse({
        ...EMPTY_STORED_CARDIO_TARGET,
        targetDurationSec: 600,
        [key]: value,
      }).success;
      const editor = programExerciseInputSchema.safeParse({
        ...editorRow,
        targetDurationSec: 600,
        [key]: value,
      }).success;
      expect({ key, value, stored }).toEqual({ key, value, stored: editor });
    }
  });

  it('agrees with the editor schema on the heart rate bounds', () => {
    for (const value of [39, 40, 120.5, 250, 251]) {
      const range = { targetDurationSec: 600, targetHrMin: value, targetHrMax: value };
      const stored = storedCardioTargetSchema.safeParse({
        ...EMPTY_STORED_CARDIO_TARGET,
        ...range,
      }).success;
      const editor = programExerciseInputSchema.safeParse({ ...editorRow, ...range }).success;
      expect({ value, stored }).toEqual({ value, stored: editor });
    }
  });
});

describe('what the AI writes', () => {
  it('names every value like the coach payload, and like it with a suggested prefix', () => {
    expect(Object.keys(generatedCardioShape).sort()).toEqual(
      [
        'targetDurationMin',
        'targetDistanceKm',
        'targetRpe',
        'targetHrMinBpm',
        'targetHrMaxBpm',
        'targetSpeedKmh',
        'targetInclinePct',
        'targetResistanceLevel',
      ].sort(),
    );
    for (const key of CARDIO_PRESCRIPTION_KEYS) {
      expect(SUGGESTED_CARDIO_FIELD[key]).toBe(
        GENERATED_CARDIO_FIELD[key].replace(/^target/, 'suggested'),
      );
      expect(suggestedCardioShape[SUGGESTED_CARDIO_FIELD[key]]).toBeDefined();
    }
  });

  // A value the AI may write is one the storage accepts once converted, and
  // the first value past each bound is refused before any conversion.
  it.each([
    ['durationMin', [1 / 60, 0.5, 20, 1440], [0, 0.01, 1440.1, -5]],
    ['distanceKm', [0.001, 2.5, 1000], [0, 0.0004, 1000.1, -1]],
    ['rpe', [1, 10], [0, 11, 5.5]],
    ['hrMinBpm', [40, 250], [39, 251, 120.5]],
    ['hrMaxBpm', [40, 250], [39, 251, 120.5]],
    ['speedKmh', [0.1, 100], [0, 100.1, -3]],
    ['inclinePct', [-15, 0, 40], [-15.1, 40.1]],
    ['resistanceLevel', [1, 100], [0, 101, 2.5]],
  ] as const)('bounds %s like the stored value', (key, accepted, refused) => {
    const k: CardioPrescriptionKey = key;
    const field = z.object(generatedCardioShape).shape[GENERATED_CARDIO_FIELD[k]];
    for (const value of accepted) {
      expect({ value, ok: field.safeParse(value).success }).toEqual({ value, ok: true });
      const stored = prescriptionToStored({ [k]: value })[STORED_KEY_OF[k]];
      const whole = { ...EMPTY_STORED_CARDIO_TARGET, targetDurationSec: 600, [STORED_KEY_OF[k]]: stored };
      if (k === 'hrMinBpm' || k === 'hrMaxBpm') {
        whole.targetHrMin = value;
        whole.targetHrMax = value;
      }
      expect({ value, ok: storedCardioTargetSchema.safeParse(whole).success }).toEqual({
        value,
        ok: true,
      });
    }
    for (const value of refused) {
      expect({ value, ok: field.safeParse(value).success }).toEqual({ value, ok: false });
    }
    expect(field.safeParse(null).success).toBe(true);
    expect(field.safeParse(undefined).success).toBe(true);
    expect(field.safeParse('20').success).toBe(false);
  });

  it('converts minutes and kilometers to whole seconds and meters', () => {
    expect(prescriptionToStored({ durationMin: 12.5, distanceKm: 2.5 })).toEqual({
      targetDurationSec: 750,
      targetDistanceM: 2500,
    });
    expect(prescriptionToStored({ durationMin: 0.5 })).toEqual({ targetDurationSec: 30 });
    // Absent and null both mean "not set": nothing is written for them.
    expect(prescriptionToStored({ durationMin: null, rpe: undefined })).toEqual({});
  });

  it('reads a prescription under either set of names, leaving unset values out', () => {
    expect(
      readCardioPrescription(
        { targetDurationMin: 20, targetRpe: 5, targetDistanceKm: null },
        GENERATED_CARDIO_FIELD,
      ),
    ).toEqual({ durationMin: 20, rpe: 5 });
    expect(
      readCardioPrescription(
        { suggestedSpeedKmh: 9.5, suggestedHrMinBpm: 130, suggestedHrMaxBpm: 150 },
        SUGGESTED_CARDIO_FIELD,
      ),
    ).toEqual({ speedKmh: 9.5, hrMinBpm: 130, hrMaxBpm: 150 });
    expect(hasCardioPrescription({})).toBe(false);
    expect(hasCardioPrescription({ durationMin: null })).toBe(false);
    expect(hasCardioPrescription({ inclinePct: 0 })).toBe(true);
  });
});

describe('applyCardioPrescription', () => {
  const stored = {
    ...EMPTY_STORED_CARDIO_TARGET,
    targetDurationSec: 1200,
    targetSpeedKmh: 9,
    targetHrMin: 130,
    targetHrMax: 150,
  };

  it('lays the values set over the stored target and keeps the rest', () => {
    const result = applyCardioPrescription({ durationMin: 25, inclinePct: 1.25 }, stored);
    expect(result).toEqual({
      ok: true,
      target: { ...stored, targetDurationSec: 1500, targetInclinePct: 1.3 },
    });
  });

  it('moves one heart rate bound against the stored other one', () => {
    expect(applyCardioPrescription({ hrMaxBpm: 155 }, stored)).toEqual({
      ok: true,
      target: { ...stored, targetHrMax: 155 },
    });
    const crossed = applyCardioPrescription({ hrMaxBpm: 120 }, stored);
    expect(crossed.ok).toBe(false);
  });

  it('refuses a value that needs a duration the row does not have', () => {
    const result = applyCardioPrescription({ distanceKm: 5 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues).toEqual([
      { key: 'targetDistanceM', message: 'A cardio target needs a duration' },
    ]);
  });

  it('refuses half a heart rate range on a row that has none', () => {
    const result = applyCardioPrescription({ durationMin: 20, hrMinBpm: 130 });
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.message).toBe('A heart rate target needs both bounds');
  });

  it('clears the values named, and the whole target with the duration', () => {
    expect(applyCardioPrescription({}, stored, ['speedKmh'])).toEqual({
      ok: true,
      target: { ...stored, targetSpeedKmh: null },
    });
    // Clear one value and set another in the same change.
    expect(applyCardioPrescription({ rpe: 5 }, stored, ['hrMinBpm', 'hrMaxBpm'])).toEqual({
      ok: true,
      target: { ...stored, targetHrMin: null, targetHrMax: null, targetRpe: 5 },
    });
    // Nothing is planned without a duration, as in the editor.
    expect(applyCardioPrescription({}, stored, ['durationMin'])).toEqual({
      ok: true,
      target: EMPTY_STORED_CARDIO_TARGET,
    });
    // A new value still needs a duration once the old one is cleared.
    expect(applyCardioPrescription({ distanceKm: 5 }, stored, ['durationMin']).ok).toBe(false);
  });

  it('refuses to clear one heart rate bound without the other', () => {
    const result = applyCardioPrescription({}, stored, ['hrMinBpm']);
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.issues[0]!.message).toBe('A heart rate target needs both bounds');
  });

  it('refuses an out-of-range value even when the caller skipped the field schema', () => {
    expect(applyCardioPrescription({ durationMin: 20, rpe: 11 }).ok).toBe(false);
    expect(applyCardioPrescription({ durationMin: 2000 }).ok).toBe(false);
    expect(applyCardioPrescription({ durationMin: 20, speedKmh: 0 }).ok).toBe(false);
  });
});
