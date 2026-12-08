import { describe, expect, it } from 'vitest';
import {
  EMPTY_MACHINE_INPUTS,
  MACHINE_INCLINE_PCT_MAX,
  MACHINE_INCLINE_PCT_MIN,
  MACHINE_RESISTANCE_MAX,
  MACHINE_RESISTANCE_MIN,
  MACHINE_SPEED_KMH_MAX,
  formatMachineIncline,
  formatMachineResistance,
  formatMachineSettings,
  formatMachineSpeed,
  hasMachineSettings,
  inclineInputToPct,
  isMachineInclinePct,
  isMachineResistanceLevel,
  isMachineSpeedKmh,
  machineInputsToSettings,
  machineSettingsParts,
  machineSettingsToInputs,
  maxMachineSpeed,
  resistanceInputToLevel,
  roundInclinePct,
  speedInUnit,
  speedInputToKmh,
  speedToKmh,
  speedUnitLabel,
} from '@/lib/cardio-machine';
import {
  cardioTargetMachineInputs,
  coachCardioTarget,
  formatCardioMachineTarget,
  formatCardioTarget,
  formatCardioTargetParts,
  machineTargetSettings,
} from '@/lib/cardio-target';
import { programExerciseInputSchema } from '@/lib/schemas/program-exercise';
import {
  cardioSetPatchSchema,
  setInputSchema,
  setPatchSchema,
  validateSetForCategory,
} from '@/lib/schemas/set';
import { buildPrintSheet } from '@/lib/print-sheet';
import { machineInclinePctSchema } from '@/lib/schemas/cardio-machine';

// Machine settings of a cardio exercise (issue #558, slice 3): speed, incline
// and resistance level, as a target of a programmed exercise and as fields of
// a logged cardio set.

const cardio = { category: 'CARDIO' as const };

describe('bounds', () => {
  it('keeps the documented bounds', () => {
    expect(MACHINE_SPEED_KMH_MAX).toBe(100);
    expect([MACHINE_INCLINE_PCT_MIN, MACHINE_INCLINE_PCT_MAX]).toEqual([-15, 40]);
    expect([MACHINE_RESISTANCE_MIN, MACHINE_RESISTANCE_MAX]).toEqual([1, 100]);
  });

  it('accepts a speed above 0 up to the bound', () => {
    expect(isMachineSpeedKmh(0.1)).toBe(true);
    expect(isMachineSpeedKmh(100)).toBe(true);
    expect(isMachineSpeedKmh(0)).toBe(false);
    expect(isMachineSpeedKmh(-5)).toBe(false);
    expect(isMachineSpeedKmh(100.01)).toBe(false);
    expect(isMachineSpeedKmh(Number.NaN)).toBe(false);
    expect(isMachineSpeedKmh(Number.POSITIVE_INFINITY)).toBe(false);
    expect(isMachineSpeedKmh(null)).toBe(false);
    expect(isMachineSpeedKmh(undefined)).toBe(false);
  });

  it('accepts an incline from a decline to the bound, a flat belt included', () => {
    expect(isMachineInclinePct(0)).toBe(true);
    expect(isMachineInclinePct(-15)).toBe(true);
    expect(isMachineInclinePct(40)).toBe(true);
    expect(isMachineInclinePct(-15.1)).toBe(false);
    expect(isMachineInclinePct(40.5)).toBe(false);
    expect(isMachineInclinePct(Number.NaN)).toBe(false);
    expect(isMachineInclinePct(null)).toBe(false);
  });

  it('accepts a whole resistance level in bounds', () => {
    expect(isMachineResistanceLevel(1)).toBe(true);
    expect(isMachineResistanceLevel(100)).toBe(true);
    expect(isMachineResistanceLevel(0)).toBe(false);
    expect(isMachineResistanceLevel(101)).toBe(false);
    expect(isMachineResistanceLevel(6.5)).toBe(false);
    expect(isMachineResistanceLevel(null)).toBe(false);
  });

  it('knows when a record carries at least one usable setting', () => {
    expect(hasMachineSettings({})).toBe(false);
    expect(hasMachineSettings({ speedKmh: null, inclinePct: null, resistanceLevel: null })).toBe(
      false,
    );
    expect(hasMachineSettings({ speedKmh: 5 })).toBe(true);
    // A flat belt is a setting: 0 is not "nothing".
    expect(hasMachineSettings({ inclinePct: 0 })).toBe(true);
    expect(hasMachineSettings({ resistanceLevel: 6 })).toBe(true);
    expect(hasMachineSettings({ speedKmh: 0, resistanceLevel: 0 })).toBe(false);
  });
});

describe('speed unit', () => {
  it('shows the stored km/h as is in kilometers and converted in miles', () => {
    expect(speedInUnit(5)).toBe(5);
    expect(speedInUnit(5, 'km')).toBe(5);
    expect(speedInUnit(9.66, 'mi')).toBe(6);
    expect(speedInUnit(5, 'mi')).toBe(3.11);
  });

  it('stores a typed speed in km/h, to the hundredth', () => {
    expect(speedToKmh(5, 'km')).toBe(5);
    expect(speedToKmh(12.5, 'km')).toBe(12.5);
    expect(speedToKmh(6, 'mi')).toBe(9.66);
    expect(speedToKmh(6.2, 'mi')).toBe(9.98);
  });

  it('round-trips every speed a miles user can type with up to 2 decimals', () => {
    for (let hundredths = 1; hundredths <= 6200; hundredths += 7) {
      const mph = hundredths / 100;
      expect(speedInUnit(speedToKmh(mph, 'mi'), 'mi')).toBe(mph);
    }
  });

  it('keeps the stored km/h of a field left as it was shown', () => {
    // 5 km/h reads 3.11 mph; converting 3.11 back gives 5.01.
    expect(speedToKmh(3.11, 'mi')).toBe(5.01);
    expect(speedToKmh(3.11, 'mi', [5])).toBe(5);
    expect(speedToKmh(3.11, 'mi', [null, undefined, 8, 5])).toBe(5);
    // A value that was really typed is converted.
    expect(speedToKmh(3.2, 'mi', [5])).toBe(5.15);
  });

  it('gives the largest speed a field accepts in each unit', () => {
    expect(maxMachineSpeed('km')).toBe(100);
    expect(maxMachineSpeed('mi')).toBe(62);
  });

  it('names the unit for a label', () => {
    expect(speedUnitLabel('km')).toBe('km/h');
    expect(speedUnitLabel('mi')).toBe('mph');
  });
});

describe('text', () => {
  it('writes the speed in the unit of the reader', () => {
    expect(formatMachineSpeed(5)).toBe('5 km/h');
    expect(formatMachineSpeed(12.5)).toBe('12.5 km/h');
    expect(formatMachineSpeed(9.66, { distanceUnit: 'mi' })).toBe('6 mph');
    expect(formatMachineSpeed(5, { distanceUnit: 'mi' })).toBe('3.11 mph');
  });

  it('uses the decimal mark of the reader language', () => {
    expect(formatMachineSpeed(12.5, { locale: 'de' })).toBe('12,5 km/h');
  });

  it('writes the incline in percent, a decline with its sign', () => {
    expect(formatMachineIncline(2)).toBe('2% incline');
    expect(formatMachineIncline(1.5)).toBe('1.5% incline');
    expect(formatMachineIncline(-3)).toBe('-3% incline');
    expect(formatMachineIncline(0)).toBe('0% incline');
    expect(formatMachineIncline(-0)).toBe('0% incline');
  });

  it('writes the resistance as a level', () => {
    expect(formatMachineResistance(6)).toBe('level 6');
  });

  it('lets the caller word the incline and the level in the reader language', () => {
    const options = {
      incline: (value: string) => `pente ${value}`,
      level: (value: string) => `niveau ${value}`,
    };
    expect(formatMachineIncline(2, options)).toBe('pente 2%');
    expect(formatMachineResistance(6, options)).toBe('niveau 6');
  });

  it('lists the settings that are set, in reading order', () => {
    expect(machineSettingsParts({ speedKmh: 5, inclinePct: 2, resistanceLevel: 6 })).toEqual([
      '5 km/h',
      '2% incline',
      'level 6',
    ]);
    expect(machineSettingsParts({ resistanceLevel: 6 })).toEqual(['level 6']);
    expect(machineSettingsParts({})).toEqual([]);
  });

  it('joins them on one line, null when none is set', () => {
    expect(formatMachineSettings({ speedKmh: 5, inclinePct: 2 })).toBe('5 km/h · 2% incline');
    expect(formatMachineSettings({ resistanceLevel: 6 })).toBe('level 6');
    expect(formatMachineSettings({ speedKmh: null, inclinePct: null })).toBeNull();
  });

  it('leaves out a value no writer stores rather than showing it', () => {
    expect(formatMachineSettings({ speedKmh: -1, inclinePct: 90, resistanceLevel: 0 })).toBeNull();
    expect(formatMachineSettings({ speedKmh: 500, resistanceLevel: 6 })).toBe('level 6');
  });
});

describe('typed fields', () => {
  it('reads a speed with up to 2 decimals, a comma included', () => {
    expect(speedInputToKmh('5')).toBe(5);
    expect(speedInputToKmh(' 12,5 ')).toBe(12.5);
    expect(speedInputToKmh('9.75')).toBe(9.75);
    expect(speedInputToKmh('6', 'mi')).toBe(9.66);
    expect(speedInputToKmh('3.11', 'mi', [5])).toBe(5);
  });

  it('reads a speed with a leading or a trailing decimal point', () => {
    expect(speedInputToKmh('5.')).toBe(5);
    expect(speedInputToKmh('.5')).toBe(0.5);
    expect(speedInputToKmh('0,5')).toBe(0.5);
    expect(speedInputToKmh('.')).toBeUndefined();
    expect(speedInputToKmh('.555')).toBeUndefined();
    expect(speedInputToKmh('5..')).toBeUndefined();
  });

  it('reads an empty speed as no speed and anything else as invalid', () => {
    expect(speedInputToKmh('')).toBeNull();
    expect(speedInputToKmh('   ')).toBeNull();
    expect(speedInputToKmh('0')).toBeUndefined();
    expect(speedInputToKmh('-5')).toBeUndefined();
    expect(speedInputToKmh('abc')).toBeUndefined();
    expect(speedInputToKmh('5.123')).toBeUndefined();
    expect(speedInputToKmh('100.5')).toBeUndefined();
    expect(speedInputToKmh('1e2')).toBeUndefined();
    // 62 mph is under 100 km/h, 63 mph is over.
    expect(speedInputToKmh('62', 'mi')).toBe(99.78);
    expect(speedInputToKmh('63', 'mi')).toBeUndefined();
  });

  it('reads an incline with one decimal and an optional minus sign', () => {
    expect(inclineInputToPct('2')).toBe(2);
    expect(inclineInputToPct('1,5')).toBe(1.5);
    expect(inclineInputToPct('-3')).toBe(-3);
    expect(inclineInputToPct('0')).toBe(0);
    expect(Object.is(inclineInputToPct('-0'), 0)).toBe(true);
    expect(inclineInputToPct('-15')).toBe(-15);
    expect(inclineInputToPct('40')).toBe(40);
  });

  it('reads an empty incline as none and anything else as invalid', () => {
    expect(inclineInputToPct('')).toBeNull();
    expect(inclineInputToPct('-16')).toBeUndefined();
    expect(inclineInputToPct('40.5')).toBeUndefined();
    expect(inclineInputToPct('2.25')).toBeUndefined();
    expect(inclineInputToPct('2%')).toBeUndefined();
    expect(inclineInputToPct('--2')).toBeUndefined();
  });

  it('reads a whole resistance level in bounds', () => {
    expect(resistanceInputToLevel('6')).toBe(6);
    expect(resistanceInputToLevel(' 100 ')).toBe(100);
    expect(resistanceInputToLevel('')).toBeNull();
    expect(resistanceInputToLevel('0')).toBeUndefined();
    expect(resistanceInputToLevel('101')).toBeUndefined();
    expect(resistanceInputToLevel('6.5')).toBeUndefined();
    expect(resistanceInputToLevel('-2')).toBeUndefined();
    expect(resistanceInputToLevel('six')).toBeUndefined();
  });

  it('reads the three fields together', () => {
    expect(
      machineInputsToSettings({ speedInput: '5', inclineInput: '2', resistanceInput: '' }),
    ).toEqual({ speedKmh: 5, inclinePct: 2, resistanceLevel: null });
    expect(machineInputsToSettings(EMPTY_MACHINE_INPUTS)).toEqual({
      speedKmh: null,
      inclinePct: null,
      resistanceLevel: null,
    });
    expect(
      machineInputsToSettings({ speedInput: '3.11', inclineInput: '', resistanceInput: '8' }, 'mi', [
        5,
      ]),
    ).toEqual({ speedKmh: 5, inclinePct: null, resistanceLevel: 8 });
  });

  it('refuses the three fields when one of them is invalid', () => {
    expect(
      machineInputsToSettings({ speedInput: '5', inclineInput: '99', resistanceInput: '' }),
    ).toBeUndefined();
    expect(
      machineInputsToSettings({ speedInput: 'fast', inclineInput: '', resistanceInput: '' }),
    ).toBeUndefined();
    expect(
      machineInputsToSettings({ speedInput: '', inclineInput: '', resistanceInput: '0' }),
    ).toBeUndefined();
  });

  it('fills the fields from stored settings, the speed in the unit of the user', () => {
    expect(machineSettingsToInputs({ speedKmh: 5, inclinePct: 2, resistanceLevel: 6 })).toEqual({
      speedInput: '5',
      inclineInput: '2',
      resistanceInput: '6',
    });
    expect(machineSettingsToInputs({ speedKmh: 5, inclinePct: -1.5 }, 'mi')).toEqual({
      speedInput: '3.11',
      inclineInput: '-1.5',
      resistanceInput: '',
    });
    expect(machineSettingsToInputs({ inclinePct: 0 })).toEqual({
      speedInput: '',
      inclineInput: '0',
      resistanceInput: '',
    });
    expect(machineSettingsToInputs({})).toEqual(EMPTY_MACHINE_INPUTS);
  });

  it('reads back what it filled, in both units', () => {
    const stored = { speedKmh: 9.66, inclinePct: 2.5, resistanceLevel: 12 };
    for (const unit of ['km', 'mi'] as const) {
      expect(
        machineInputsToSettings(machineSettingsToInputs(stored, unit), unit, [stored.speedKmh]),
      ).toEqual(stored);
    }
  });
});

describe('cardio target of a programmed row', () => {
  const treadmill = {
    targetDurationSec: 1200,
    targetSpeedKmh: 5,
    targetInclinePct: 2,
    targetRpe: 5,
  };
  const bike = { targetDurationSec: 900, targetResistanceLevel: 6 };

  it('maps the target columns to the neutral names', () => {
    expect(machineTargetSettings(treadmill)).toEqual({
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: undefined,
    });
  });

  it('reads the two examples of the request', () => {
    expect(formatCardioTarget(treadmill)).toBe('20 min · 5 km/h · 2% incline · RPE 5');
    expect(formatCardioTarget(bike)).toBe('15 min · level 6');
  });

  it('puts the settings after the distance and before the intensity', () => {
    expect(
      formatCardioTarget({
        targetDurationSec: 1800,
        targetDistanceM: 5000,
        targetSpeedKmh: 10,
        targetInclinePct: 1,
        targetResistanceLevel: 3,
        targetRpe: 7,
        targetHrMin: 150,
        targetHrMax: 160,
      }),
    ).toBe('30 min · 5 km · 10 km/h · 1% incline · level 3 · RPE 7 · 150-160 bpm');
  });

  it('writes the speed in mph for a miles user', () => {
    expect(formatCardioTarget(treadmill, { distanceUnit: 'mi' })).toBe(
      '20 min · 3.11 mph · 2% incline · RPE 5',
    );
  });

  it('keeps the settings in the line when the intensity is shown elsewhere', () => {
    expect(formatCardioTarget(treadmill, { intensity: false })).toBe('20 min · 5 km/h · 2% incline');
  });

  it('words the settings through the caller', () => {
    expect(
      formatCardioTarget(
        { ...treadmill, targetResistanceLevel: 4 },
        { incline: (v) => `pente ${v}`, level: (v) => `niveau ${v}` },
      ),
    ).toBe('20 min · 5 km/h · pente 2% · niveau 4 · RPE 5');
  });

  it('leaves a target without settings exactly as the earlier slices wrote it', () => {
    expect(formatCardioTarget({ targetDurationSec: 1200 })).toBe('20 min');
    expect(formatCardioTarget({ targetDurationSec: 1200, targetDistanceM: 5000 })).toBe(
      '20 min · 5 km',
    );
    expect(
      formatCardioTarget({
        targetDurationSec: 1200,
        targetRpe: 6,
        targetHrMin: 140,
        targetHrMax: 150,
        targetSpeedKmh: null,
        targetInclinePct: null,
        targetResistanceLevel: null,
      }),
    ).toBe('20 min · RPE 6 · 140-150 bpm');
  });

  it('shows no setting without a duration target', () => {
    expect(formatCardioTarget({ targetSpeedKmh: 5 })).toBeNull();
    expect(formatCardioMachineTarget({ targetSpeedKmh: 5 })).toBeNull();
    expect(formatCardioMachineTarget(treadmill)).toBe('5 km/h · 2% incline');
    expect(formatCardioMachineTarget({ targetDurationSec: 600 })).toBeNull();
  });

  it('keeps the duration and distance boxes of the print sheet free of the settings', () => {
    expect(formatCardioTargetParts(treadmill)).toEqual({ duration: '20 min', distance: null });
  });

  it('starts the fields of the logger from the target, in the unit of the user', () => {
    expect(cardioTargetMachineInputs(treadmill)).toEqual({
      speedInput: '5',
      inclineInput: '2',
      resistanceInput: '',
    });
    expect(cardioTargetMachineInputs(treadmill, 'mi').speedInput).toBe('3.11');
    expect(cardioTargetMachineInputs(bike)).toEqual({
      speedInput: '',
      inclineInput: '',
      resistanceInput: '6',
    });
    // No duration target: nothing is prefilled.
    expect(cardioTargetMachineInputs({ targetSpeedKmh: 5 })).toEqual(EMPTY_MACHINE_INPUTS);
  });
});

describe('print sheet plan of a cardio row', () => {
  it('prints the settings in the plan and leaves the boxes as they were', () => {
    const sheet = buildPrintSheet([
      {
        id: 'pe1',
        order: 0,
        supersetGroup: null,
        targetSets: 1,
        targetRepsMin: 1,
        targetRepsMax: 1,
        targetRIR: 0,
        restSec: 60,
        tempo: null,
        notes: null,
        targetDurationSec: 1200,
        targetSpeedKmh: 5,
        targetInclinePct: 2,
        targetRpe: 5,
        exercise: { name: 'Treadmill', category: 'CARDIO' },
      },
      {
        id: 'pe2',
        order: 1,
        supersetGroup: null,
        targetSets: 1,
        targetRepsMin: 1,
        targetRepsMax: 1,
        targetRIR: 0,
        restSec: 60,
        tempo: null,
        notes: null,
        targetDurationSec: 900,
        targetResistanceLevel: 6,
        exercise: { name: 'Stationary Bike', category: 'CARDIO' },
      },
    ]);
    expect(sheet.rows.map((row) => row.cardioTarget)).toEqual([
      '20 min · 5 km/h · 2% incline · RPE 5',
      '15 min · level 6',
    ]);
    expect(sheet.rows[0]!.cells).toEqual([
      { set: 1, kind: 'duration', target: '20 min' },
      { set: 1, kind: 'distance' },
    ]);
  });
});

describe('coach payload', () => {
  it('carries the settings as plain numbers under self-describing keys', () => {
    expect(
      coachCardioTarget(cardio, {
        targetDurationSec: 1200,
        targetSpeedKmh: 5,
        targetInclinePct: 2,
        targetResistanceLevel: 6,
      }),
    ).toEqual({
      targetDurationMin: 20,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetResistanceLevel: 6,
    });
  });

  it('stays in km/h and keeps a flat belt, whatever the reader', () => {
    expect(
      coachCardioTarget(cardio, { targetDurationSec: 600, targetSpeedKmh: 9.66, targetInclinePct: 0 }),
    ).toEqual({ targetDurationMin: 10, targetSpeedKmh: 9.66, targetInclinePct: 0 });
  });

  it('omits each key that is not set, so earlier payloads are unchanged', () => {
    expect(
      coachCardioTarget(cardio, {
        targetDurationSec: 1200,
        targetRpe: 6,
        targetSpeedKmh: null,
        targetInclinePct: null,
        targetResistanceLevel: null,
      }),
    ).toEqual({ targetDurationMin: 20, targetRpe: 6 });
  });

  it('adds nothing on a strength row or a cardio row without a duration', () => {
    expect(
      coachCardioTarget({ category: 'COMPOUND' }, { targetDurationSec: 600, targetSpeedKmh: 5 }),
    ).toEqual({});
    expect(coachCardioTarget(cardio, { targetSpeedKmh: 5, targetResistanceLevel: 6 })).toEqual({});
  });
});

describe('programExerciseInputSchema: machine settings', () => {
  const valid = {
    exerciseId: 'ex1',
    targetSets: 1,
    targetRepsMin: 1,
    targetRepsMax: 1,
    targetRIR: 0,
    restSec: 60,
    targetDurationSec: 1200,
  };
  const ok = (extra: Record<string, unknown>) =>
    programExerciseInputSchema.safeParse({ ...valid, ...extra }).success;

  it('accepts a setting, null, or absent as three distinct states', () => {
    const set = programExerciseInputSchema.parse({
      ...valid,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
      targetResistanceLevel: 6,
    });
    expect(set).toMatchObject({ targetSpeedKmh: 5, targetInclinePct: 2, targetResistanceLevel: 6 });

    const cleared = programExerciseInputSchema.parse({
      ...valid,
      targetSpeedKmh: null,
      targetInclinePct: null,
      targetResistanceLevel: null,
    });
    expect(cleared.targetSpeedKmh).toBeNull();
    expect(cleared.targetInclinePct).toBeNull();
    expect(cleared.targetResistanceLevel).toBeNull();

    const absent = programExerciseInputSchema.parse(valid);
    expect('targetSpeedKmh' in absent).toBe(false);
    expect('targetInclinePct' in absent).toBe(false);
    expect('targetResistanceLevel' in absent).toBe(false);
  });

  it('takes each setting alone', () => {
    expect(ok({ targetSpeedKmh: 5 })).toBe(true);
    expect(ok({ targetInclinePct: -2 })).toBe(true);
    expect(ok({ targetInclinePct: 0 })).toBe(true);
    expect(ok({ targetResistanceLevel: 6 })).toBe(true);
  });

  it('bounds the speed above 0 and up to 100 km/h', () => {
    expect(ok({ targetSpeedKmh: 0.1 })).toBe(true);
    expect(ok({ targetSpeedKmh: 100 })).toBe(true);
    expect(ok({ targetSpeedKmh: 0 })).toBe(false);
    expect(ok({ targetSpeedKmh: -5 })).toBe(false);
    expect(ok({ targetSpeedKmh: 100.1 })).toBe(false);
    expect(ok({ targetSpeedKmh: '5' })).toBe(false);
  });

  it('bounds the incline from -15 to 40 percent', () => {
    expect(ok({ targetInclinePct: -15 })).toBe(true);
    expect(ok({ targetInclinePct: 40 })).toBe(true);
    expect(ok({ targetInclinePct: -15.5 })).toBe(false);
    expect(ok({ targetInclinePct: 41 })).toBe(false);
  });

  it('bounds the resistance to whole levels from 1 to 100', () => {
    expect(ok({ targetResistanceLevel: 1 })).toBe(true);
    expect(ok({ targetResistanceLevel: 100 })).toBe(true);
    expect(ok({ targetResistanceLevel: 0 })).toBe(false);
    expect(ok({ targetResistanceLevel: 101 })).toBe(false);
    expect(ok({ targetResistanceLevel: 6.5 })).toBe(false);
  });

  it('refuses a setting sent while the duration is cleared', () => {
    expect(ok({ targetDurationSec: null, targetSpeedKmh: 5 })).toBe(false);
    expect(ok({ targetDurationSec: null, targetInclinePct: 0 })).toBe(false);
    expect(ok({ targetDurationSec: null, targetResistanceLevel: 6 })).toBe(false);
    expect(
      ok({
        targetDurationSec: null,
        targetSpeedKmh: null,
        targetInclinePct: null,
        targetResistanceLevel: null,
      }),
    ).toBe(true);
  });
});

describe('set schemas: machine settings', () => {
  const cardioSet = { exerciseId: 'ex1', setNumber: 1, weight: 0, reps: 1, durationSec: 1200 };
  const ok = (extra: Record<string, unknown>) =>
    setInputSchema.safeParse({ ...cardioSet, ...extra }).success;

  it('takes the three settings on a set, each optional', () => {
    const parsed = setInputSchema.parse({
      ...cardioSet,
      speedKmh: 5,
      inclinePct: 2,
      resistanceLevel: 6,
    });
    expect(parsed).toMatchObject({ speedKmh: 5, inclinePct: 2, resistanceLevel: 6 });
    expect(ok({})).toBe(true);
    expect(ok({ speedKmh: null, inclinePct: null, resistanceLevel: null })).toBe(true);
  });

  it('keeps a null incline null: it is never read as a flat belt', () => {
    expect(setInputSchema.parse({ ...cardioSet, inclinePct: null }).inclinePct).toBeNull();
    expect(setInputSchema.parse({ ...cardioSet, inclinePct: 0 }).inclinePct).toBe(0);
  });

  it('refuses each setting out of bounds or of the wrong type', () => {
    expect(ok({ speedKmh: 0 })).toBe(false);
    expect(ok({ speedKmh: 100.5 })).toBe(false);
    expect(ok({ speedKmh: '5' })).toBe(false);
    expect(ok({ inclinePct: -16 })).toBe(false);
    expect(ok({ inclinePct: 40.1 })).toBe(false);
    expect(ok({ resistanceLevel: 0 })).toBe(false);
    expect(ok({ resistanceLevel: 101 })).toBe(false);
    expect(ok({ resistanceLevel: 2.5 })).toBe(false);
  });

  it('refuses them on a strength exercise', () => {
    expect(validateSetForCategory('COMPOUND', { speedKmh: 5 })).toMatch(/cardio/i);
    expect(validateSetForCategory('ISOLATION', { inclinePct: 0 })).toMatch(/cardio/i);
    expect(validateSetForCategory('COMPOUND', { resistanceLevel: 6 })).toMatch(/cardio/i);
    expect(
      validateSetForCategory('COMPOUND', { speedKmh: null, inclinePct: null, resistanceLevel: null }),
    ).toBeNull();
    expect(
      validateSetForCategory('CARDIO', { durationSec: 600, speedKmh: 5, inclinePct: 2 }),
    ).toBeNull();
  });

  it('edits them on a cardio set of a finished session, absent, null and set apart', () => {
    const set = cardioSetPatchSchema.parse({ durationSec: 1200, speedKmh: 6, inclinePct: null });
    expect(set.speedKmh).toBe(6);
    expect(set.inclinePct).toBeNull();
    expect('resistanceLevel' in set).toBe(false);
    expect(cardioSetPatchSchema.safeParse({ durationSec: 1200, resistanceLevel: 0 }).success).toBe(
      false,
    );
    expect(setPatchSchema.safeParse({ durationSec: 1200, speedKmh: 250 }).success).toBe(false);
  });
});

// Review of #612: the fields show an incline to one decimal, so it is stored
// to one decimal by every writer. A stored value then always reads back as
// the text of its field, and saving a row again never changes it.
describe('incline precision: one decimal, at every input', () => {
  it('rounds to one decimal and never returns a negative zero', () => {
    expect(roundInclinePct(2.25)).toBe(2.3);
    expect(roundInclinePct(2.24)).toBe(2.2);
    expect(roundInclinePct(-1.55)).toBe(-1.6);
    expect(roundInclinePct(2)).toBe(2);
    expect(Object.is(roundInclinePct(-0.04), 0)).toBe(true);
    expect(Object.is(roundInclinePct(-0), 0)).toBe(true);
  });

  it('is the rule of the shared schema, bounds checked on the value sent', () => {
    expect(machineInclinePctSchema.parse(2.25)).toBe(2.3);
    expect(machineInclinePctSchema.parse(1.5)).toBe(1.5);
    expect(machineInclinePctSchema.parse(-15)).toBe(-15);
    expect(machineInclinePctSchema.safeParse(40.04).success).toBe(false);
    expect(machineInclinePctSchema.safeParse(-15.04).success).toBe(false);
    expect(machineInclinePctSchema.safeParse(null).success).toBe(false);
    expect(machineInclinePctSchema.safeParse('2').success).toBe(false);
  });

  const row = {
    exerciseId: 'ex1',
    targetSets: 1,
    targetRepsMin: 1,
    targetRepsMax: 1,
    targetRIR: 0,
    restSec: 60,
    targetDurationSec: 1200,
  };
  const set = { exerciseId: 'ex1', setNumber: 1, weight: 0, reps: 1, durationSec: 1200 };

  it('stores the target of a programmed exercise to one decimal', () => {
    expect(
      programExerciseInputSchema.parse({ ...row, targetInclinePct: 2.25 }).targetInclinePct,
    ).toBe(2.3);
    expect(
      programExerciseInputSchema.parse({ ...row, targetInclinePct: null }).targetInclinePct,
    ).toBeNull();
    expect('targetInclinePct' in programExerciseInputSchema.parse(row)).toBe(false);
  });

  it('stores a logged set and its edit to one decimal', () => {
    expect(setInputSchema.parse({ ...set, inclinePct: 2.25 }).inclinePct).toBe(2.3);
    expect(setInputSchema.parse({ ...set, inclinePct: -0.04 }).inclinePct).toBe(0);
    expect(cardioSetPatchSchema.parse({ durationSec: 600, inclinePct: 7.77 }).inclinePct).toBe(7.8);
    expect(cardioSetPatchSchema.parse({ durationSec: 600, inclinePct: null }).inclinePct).toBeNull();
    expect('inclinePct' in cardioSetPatchSchema.parse({ durationSec: 600 })).toBe(false);
  });

  it('reads a stored value back as the text it was typed with', () => {
    for (let tenths = -150; tenths <= 400; tenths += 1) {
      const typed = String(tenths / 10);
      const stored = machineInclinePctSchema.parse(inclineInputToPct(typed));
      expect(machineSettingsToInputs({ inclinePct: stored }).inclineInput).toBe(typed);
    }
  });
});
