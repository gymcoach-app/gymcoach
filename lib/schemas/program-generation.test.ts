import { describe, it, expect } from 'vitest';
import {
  parseGeneratedProgram,
  extractJsonObject,
  generatedCardioPrescription,
  generatedExerciseSchema,
} from './program-generation';

const validProgram = {
  name: 'Upper / Lower',
  description: 'A 4-day split.',
  phase: 'Hypertrophy',
  workouts: [
    {
      name: 'Upper',
      dayOfWeek: 1,
      exercises: [
        {
          name: 'Barbell bench press',
          muscleGroup: 'CHEST',
          category: 'COMPOUND',
          targetSets: 4,
          targetRepsMin: 6,
          targetRepsMax: 10,
          targetRIR: 2,
          restSec: 120,
          autoregulationMode: 'PRESERVE_RIR',
          fatigueRate: 0.75,
          loadAdjustmentPct: 2.5,
          tempo: '3-0-1-0',
        },
      ],
    },
  ],
};

describe('extractJsonObject', () => {
  it('returns the object from raw text', () => {
    expect(extractJsonObject('{"a":1}')).toBe('{"a":1}');
  });

  it('strips code fences', () => {
    expect(extractJsonObject('```json\n{"a":1}\n```')).toBe('{"a":1}');
  });

  it('slices around surrounding prose', () => {
    expect(extractJsonObject('Here you go: {"a":1} done')).toBe('{"a":1}');
  });

  it('returns null when there is no object', () => {
    expect(extractJsonObject('no json here')).toBeNull();
  });
});

describe('parseGeneratedProgram', () => {
  it('parses a valid program', () => {
    const r = parseGeneratedProgram(JSON.stringify(validProgram));
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.program.name).toBe('Upper / Lower');
      expect(r.program.workouts[0]!.exercises[0]!.muscleGroup).toBe('CHEST');
      expect(r.program.workouts[0]!.exercises[0]!.autoregulationMode).toBe('PRESERVE_RIR');
    }
  });

  it('parses a fenced response with prose', () => {
    const text = `Sure!\n\`\`\`json\n${JSON.stringify(validProgram)}\n\`\`\``;
    expect(parseGeneratedProgram(text).ok).toBe(true);
  });

  it('rejects invalid JSON', () => {
    const r = parseGeneratedProgram('{ not valid');
    expect(r.ok).toBe(false);
  });

  it('rejects an unknown muscle group', () => {
    const bad = structuredClone(validProgram);
    bad.workouts[0]!.exercises[0]!.muscleGroup = 'WINGS';
    expect(parseGeneratedProgram(JSON.stringify(bad)).ok).toBe(false);
  });

  // Issue #601: a range written backwards is swapped (both numbers are the
  // model's own) and reported, instead of failing the whole program.
  it('swaps targetRepsMax below targetRepsMin and reports it', () => {
    const bad = structuredClone(validProgram);
    bad.workouts[0]!.exercises[0]!.targetRepsMin = 12;
    bad.workouts[0]!.exercises[0]!.targetRepsMax = 8;
    const r = parseGeneratedProgram(JSON.stringify(bad));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.program.workouts[0]!.exercises[0]).toMatchObject({
      targetRepsMin: 8,
      targetRepsMax: 12,
    });
    expect(r.adjustments.map((a) => [a.path, a.received, a.used])).toEqual([
      ['workouts.0.exercises.0.targetRepsMin', 12, 8],
      ['workouts.0.exercises.0.targetRepsMax', 8, 12],
    ]);
  });

  it('rejects an empty workouts array', () => {
    const bad = { ...validProgram, workouts: [] };
    expect(parseGeneratedProgram(JSON.stringify(bad)).ok).toBe(false);
  });

  // Issue #601: an out-of-range coefficient is clamped to the bound the
  // intra-set recommendation would clamp it to anyway, never stored as is.
  it('keeps autoregulation coefficients inside their safe bounds', () => {
    const bad = structuredClone(validProgram);
    bad.workouts[0]!.exercises[0]!.fatigueRate = 3;
    const r = parseGeneratedProgram(JSON.stringify(bad));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.program.workouts[0]!.exercises[0]!.fatigueRate).toBe(2);
    expect(r.adjustments).toHaveLength(1);
  });

  it('rejects an autoregulation coefficient of the wrong type', () => {
    const bad = structuredClone(validProgram) as unknown as {
      workouts: { exercises: Record<string, unknown>[] }[];
    };
    bad.workouts[0]!.exercises[0]!.fatigueRate = '3';
    expect(parseGeneratedProgram(JSON.stringify(bad)).ok).toBe(false);
  });

  it('reports the field path and the rule of a strict failure', () => {
    const bad = structuredClone(validProgram);
    bad.workouts[0]!.exercises[0]!.muscleGroup = 'WINGS';
    const r = parseGeneratedProgram(JSON.stringify(bad));
    expect(r.ok).toBe(false);
    if (r.ok) return;
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]!.path).toBe('workouts.0.exercises.0.muscleGroup');
    expect(r.issues[0]!.message).toMatch(/Invalid enum value/);
    expect(r.error).toMatch(/^workouts\.0\.exercises\.0\.muscleGroup: Invalid enum value/);
  });
});

// Issue #558, slice 4: a generated cardio exercise carries a duration and
// what goes with it, under the names the coach payload uses.
describe('cardio prescription of a generated exercise', () => {
  const cardio = {
    name: 'Running',
    muscleGroup: 'OTHER',
    category: 'CARDIO',
    equipmentType: 'CARDIO',
    targetSets: 1,
    targetRepsMin: 1,
    targetRepsMax: 1,
    targetRIR: 0,
    restSec: 60,
    targetDurationMin: 20,
  };

  function check(patch: Record<string, unknown>) {
    return generatedExerciseSchema.safeParse({ ...cardio, ...patch });
  }

  it('accepts a duration alone and a full prescription', () => {
    expect(check({}).success).toBe(true);
    const full = check({
      targetDistanceKm: 3.2,
      targetRpe: 5,
      targetHrMinBpm: 130,
      targetHrMaxBpm: 150,
      targetSpeedKmh: 9.5,
      targetInclinePct: 1.25,
      targetResistanceLevel: 6,
    });
    expect(full.success).toBe(true);
    if (!full.success) return;
    // The incline is stored to one decimal, like the editor's.
    expect(full.data.targetInclinePct).toBe(1.3);
    expect(generatedCardioPrescription(full.data)).toEqual({
      durationMin: 20,
      distanceKm: 3.2,
      rpe: 5,
      hrMinBpm: 130,
      hrMaxBpm: 150,
      speedKmh: 9.5,
      inclinePct: 1.3,
      resistanceLevel: 6,
    });
  });

  it('reads null as "not set"', () => {
    const r = check({ targetDistanceKm: null, targetHrMinBpm: null, targetHrMaxBpm: null });
    expect(r.success).toBe(true);
    if (r.success) expect(generatedCardioPrescription(r.data)).toEqual({ durationMin: 20 });
  });

  it.each([
    ['targetDurationMin', 0],
    ['targetDurationMin', 1441],
    ['targetDistanceKm', 0],
    ['targetDistanceKm', 1001],
    ['targetRpe', 0],
    ['targetRpe', 11],
    ['targetRpe', 5.5],
    ['targetSpeedKmh', 0],
    ['targetSpeedKmh', 101],
    ['targetInclinePct', -16],
    ['targetInclinePct', 41],
    ['targetResistanceLevel', 0],
    ['targetResistanceLevel', 101],
    ['targetResistanceLevel', 2.5],
    ['targetDurationMin', '20'],
  ])('refuses %s %s with its path', (field, value) => {
    const r = check({ [field]: value });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => i.path.join('.'))).toContain(field);
  });

  it('refuses a heart rate bound out of the window, half a range and a backwards one', () => {
    expect(check({ targetHrMinBpm: 39, targetHrMaxBpm: 150 }).success).toBe(false);
    expect(check({ targetHrMinBpm: 130, targetHrMaxBpm: 251 }).success).toBe(false);
    const half = check({ targetHrMinBpm: 130 });
    expect(half.success).toBe(false);
    if (!half.success) {
      expect(half.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
        ['targetHrMaxBpm', 'A heart rate target needs both bounds'],
      ]);
    }
    const backwards = check({ targetHrMinBpm: 150, targetHrMaxBpm: 130 });
    expect(backwards.success).toBe(false);
    if (!backwards.success) {
      expect(backwards.error.issues.map((i) => i.path.join('.'))).toEqual(['targetHrMaxBpm']);
    }
  });

  it('refuses any other cardio value without a duration, under the name it was sent with', () => {
    const r = check({ targetDurationMin: null, targetSpeedKmh: 9, targetRpe: 5 });
    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.issues.map((i) => [i.path.join('.'), i.message])).toEqual([
      ['targetRpe', 'A cardio target needs a duration'],
      ['targetSpeedKmh', 'A cardio target needs a duration'],
    ]);
  });

  it('still requires the strength columns: only the repair step fills them', () => {
    const { targetRepsMin: _omitted, ...withoutReps } = cardio;
    expect(generatedExerciseSchema.safeParse(withoutReps).success).toBe(false);
  });

  it('parses a whole program whose cardio exercise is written in cardio terms only', () => {
    const program = structuredClone(validProgram) as { workouts: { exercises: unknown[] }[] };
    program.workouts[0]!.exercises.push({
      name: 'Cycling',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
      targetSets: 1,
      targetDurationMin: 15,
      targetResistanceLevel: 6,
      targetDistanceKm: null,
    });
    const r = parseGeneratedProgram(JSON.stringify(program));
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.adjustments).toEqual([]);
    expect(r.program.workouts[0]!.exercises[1]).toMatchObject({
      name: 'Cycling',
      targetSets: 1,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      restSec: 60,
      targetDurationMin: 15,
      targetResistanceLevel: 6,
    });
  });
});

describe('leading reasoning block (issue #571)', () => {
  const think = '<think>Plan: {"days": 4}\n```json\n{"draft": true}\n```\n</think>\n\n';

  it('extracts the object that follows the block, not the braces inside it', () => {
    expect(extractJsonObject(`${think}{"a":1}`)).toBe('{"a":1}');
    expect(extractJsonObject(`${think}\`\`\`json\n{"a":1}\n\`\`\``)).toBe('{"a":1}');
  });

  it('parses a program prefixed by one or several blocks', () => {
    const json = JSON.stringify(validProgram);
    const one = parseGeneratedProgram(`${think}${json}`);
    expect(one.ok).toBe(true);
    const several = parseGeneratedProgram(`${think}<reasoning>more {</reasoning>\n${json}`);
    expect(several.ok).toBe(true);
    if (several.ok) expect(several.program.name).toBe('Upper / Lower');
  });

  it('fails with the existing error on an unclosed block', () => {
    const out = parseGeneratedProgram(`<think>thinking ${JSON.stringify(validProgram)}`);
    expect(out).toEqual({
      ok: false,
      error: 'No JSON object found in the model response.',
      issues: [],
    });
  });

  it('keeps a block inside a string value', () => {
    const withTag = { ...validProgram, description: '<think>kept</think> A 4-day split.' };
    const out = parseGeneratedProgram(JSON.stringify(withTag));
    expect(out.ok).toBe(true);
    if (out.ok) expect(out.program.description).toBe('<think>kept</think> A 4-day split.');
  });
});
