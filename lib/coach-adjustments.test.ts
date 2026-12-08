import { describe, expect, it } from 'vitest';
import {
  adjustmentCardioClears,
  adjustmentCardioPrescription,
  applyAdjustmentsSchema,
  extractAdjustments,
  touchesCardioTarget,
} from './coach-adjustments';

describe('extractAdjustments', () => {
  it('returns the original markdown when no tag is present', () => {
    const md = '## Recap\n\nGood volume this week.';
    const r = extractAdjustments(md);
    expect(r.cleaned).toBe(md);
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors).toEqual([]);
  });

  it('strips the adjustments block and parses a valid array', () => {
    const md = `## Recap

Great progression on the squat.

<adjustments>
[
  {
    "exerciseName": "Squat",
    "summary": "Move up to 82.5 kg",
    "suggestedLoad": 82.5,
    "currentLoad": 80
  },
  {
    "exerciseName": "Barbell curl",
    "summary": "Lower the rep range to 8-12",
    "suggestedRepsMin": 8,
    "suggestedRepsMax": 12,
    "rationale": "You have been stuck at 12 reps for 3 weeks."
  }
]
</adjustments>`;
    const r = extractAdjustments(md);
    expect(r.cleaned).not.toContain('<adjustments>');
    expect(r.cleaned).toContain('## Recap');
    expect(r.adjustments).toHaveLength(2);
    expect(r.adjustments[0]).toMatchObject({
      exerciseName: 'Squat',
      summary: 'Move up to 82.5 kg',
      suggestedLoad: 82.5,
    });
    expect(r.adjustments[1]?.suggestedRepsMin).toBe(8);
    expect(r.parseErrors).toEqual([]);
  });

  it('returns parseErrors when JSON is malformed (markdown still cleaned)', () => {
    const md = `Some text
<adjustments>
[ { "exerciseName": "Squat" }
</adjustments>`;
    const r = extractAdjustments(md);
    expect(r.cleaned).toBe('Some text');
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors[0]).toMatch(/Invalid JSON/);
  });

  it('returns parseErrors when schema validation fails', () => {
    const md = `Text
<adjustments>
[
  { "exerciseName": "", "summary": "empty" }
]
</adjustments>`;
    const r = extractAdjustments(md);
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors[0]).toMatch(/Invalid schema/);
  });

  it('handles an empty adjustments tag', () => {
    const md = `Text\n<adjustments></adjustments>`;
    const r = extractAdjustments(md);
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors[0]).toMatch(/Empty/);
  });

  it('clamps RIR and reps to the documented bounds', () => {
    const md = `<adjustments>
[
  { "exerciseName": "Squat", "summary": "x", "suggestedRIR": 9 }
]
</adjustments>`;
    const r = extractAdjustments(md);
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors).toHaveLength(1);
  });
});

// Issue #558, slice 4: the coach retunes a cardio exercise in cardio terms.
describe('cardio targets of an adjustment', () => {
  const wrap = (adjustment: Record<string, unknown>) =>
    `<adjustments>${JSON.stringify([{ exerciseName: 'Running', summary: 'x', ...adjustment }])}</adjustments>`;

  it('parses every cardio field and reads it as a prescription', () => {
    const r = extractAdjustments(
      wrap({
        suggestedDurationMin: 25,
        suggestedDistanceKm: 4,
        suggestedSpeedKmh: 9.5,
        suggestedInclinePct: 1.25,
        suggestedResistanceLevel: 6,
        suggestedRpe: 5,
        suggestedHrMinBpm: 135,
        suggestedHrMaxBpm: 150,
      }),
    );
    expect(r.parseErrors).toEqual([]);
    expect(adjustmentCardioPrescription(r.adjustments[0]!)).toEqual({
      durationMin: 25,
      distanceKm: 4,
      speedKmh: 9.5,
      // Stored to one decimal, like the editor's incline.
      inclinePct: 1.3,
      resistanceLevel: 6,
      rpe: 5,
      hrMinBpm: 135,
      hrMaxBpm: 150,
    });
  });

  it('reads an absent or null cardio field as unchanged', () => {
    const r = extractAdjustments(wrap({ suggestedDurationMin: 25, suggestedRpe: null }));
    expect(r.parseErrors).toEqual([]);
    expect(adjustmentCardioPrescription(r.adjustments[0]!)).toEqual({ durationMin: 25 });
    const none = extractAdjustments(wrap({ suggestedSets: 3 }));
    expect(adjustmentCardioPrescription(none.adjustments[0]!)).toEqual({});
  });

  it.each([
    ['suggestedDurationMin', 0],
    ['suggestedDurationMin', 1441],
    ['suggestedDistanceKm', 1001],
    ['suggestedSpeedKmh', 0],
    ['suggestedSpeedKmh', 101],
    ['suggestedInclinePct', 41],
    ['suggestedInclinePct', -16],
    ['suggestedResistanceLevel', 0],
    ['suggestedResistanceLevel', 2.5],
    ['suggestedRpe', 11],
    ['suggestedRpe', 5.5],
    ['suggestedHrMinBpm', 39],
    ['suggestedHrMaxBpm', 251],
    ['suggestedDurationMin', '25'],
  ])('refuses %s %s, with the editor bounds', (field, value) => {
    expect(applyAdjustmentsSchema.safeParse({
      adjustments: [{ exerciseName: 'Running', summary: 'x', [field]: value }],
    }).success).toBe(false);
    const r = extractAdjustments(wrap({ [field]: value }));
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors[0]).toContain(field);
  });

  // One bad adjustment must not cost the valid ones next to it.
  it.each([
    ['a fractional RPE', { suggestedRpe: 6.5 }],
    ['a duration of zero', { suggestedDurationMin: 0 }],
    ['a heart rate under the window', { suggestedHrMinBpm: 35, suggestedHrMaxBpm: 150 }],
  ])('keeps the valid adjustments next to one with %s', (_label, bad) => {
    const strength = {
      exerciseName: 'Bench',
      summary: 'One more set',
      suggestedSets: 5,
      suggestedRepsMin: 6,
      suggestedRepsMax: 10,
      suggestedRIR: 2,
      suggestedRestSec: 120,
    };
    const cardio = { exerciseName: 'Rower', summary: 'Longer', suggestedDurationMin: 12 };
    const block = JSON.stringify([
      strength,
      { exerciseName: 'Running', summary: 'x', ...bad },
      cardio,
    ]);
    const r = extractAdjustments(`## Recap\n\n<adjustments>${block}</adjustments>`);
    expect(r.cleaned).toBe('## Recap');
    expect(r.adjustments).toEqual([strength, cardio]);
    // The one left out is named by its index and field.
    expect(r.parseErrors).toHaveLength(1);
    expect(r.parseErrors[0]).toMatch(/^Invalid schema: 1\./);
    expect(r.parseErrors[0]).toContain(Object.keys(bad)[0]);
  });

  it('leaves a bad adjustment out whole: it is not applied in part', () => {
    const r = extractAdjustments(
      wrap({ suggestedDurationMin: 25, suggestedSpeedKmh: 150, note: 'Faster' }),
    );
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors).toHaveLength(1);
  });

  it('keeps the valid ones next to a bad strength adjustment and a non-object', () => {
    const block = JSON.stringify([
      { exerciseName: 'Squat', summary: 'x', suggestedRIR: 9 },
      'nope',
      { exerciseName: 'Running', summary: 'Longer', suggestedDurationMin: 25 },
    ]);
    const r = extractAdjustments(`<adjustments>${block}</adjustments>`);
    expect(r.adjustments).toEqual([
      { exerciseName: 'Running', summary: 'Longer', suggestedDurationMin: 25 },
    ]);
    expect(r.parseErrors).toHaveLength(2);
  });

  it('reports a block that is not an array', () => {
    const r = extractAdjustments('<adjustments>{"exerciseName":"Squat","summary":"x"}</adjustments>');
    expect(r.adjustments).toEqual([]);
    expect(r.parseErrors[0]).toMatch(/must hold a JSON array/);
  });

  // Clearing is the user's: null in an apply request clears a value, but a
  // null the model writes is "not set" and never reaches the apply route.
  it('drops a null the model wrote, so the coach cannot clear a target', () => {
    const r = extractAdjustments(wrap({ suggestedDurationMin: 25, suggestedSpeedKmh: null }));
    expect(r.adjustments).toEqual([
      { exerciseName: 'Running', summary: 'x', suggestedDurationMin: 25 },
    ]);
    expect(adjustmentCardioClears(r.adjustments[0]!)).toEqual([]);
  });

  it('reads a null of an apply request as a value to clear', () => {
    const parsed = applyAdjustmentsSchema.parse({
      adjustments: [
        { exerciseName: 'Running', summary: 'x', suggestedSpeedKmh: null, suggestedRpe: 5 },
        { exerciseName: 'Bench', summary: 'x', suggestedSets: 5 },
      ],
    });
    const [cardio, strength] = parsed.adjustments;
    expect(adjustmentCardioClears(cardio!)).toEqual(['speedKmh']);
    expect(adjustmentCardioPrescription(cardio!)).toEqual({ rpe: 5 });
    expect(touchesCardioTarget(cardio!)).toBe(true);
    expect(touchesCardioTarget(strength!)).toBe(false);
    expect(adjustmentCardioClears(strength!)).toEqual([]);
  });

  it('puts a heart rate range written backwards in order', () => {
    const r = extractAdjustments(wrap({ suggestedHrMinBpm: 150, suggestedHrMaxBpm: 135 }));
    expect(adjustmentCardioPrescription(r.adjustments[0]!)).toEqual({
      hrMinBpm: 135,
      hrMaxBpm: 150,
    });
  });
});

describe('extractAdjustments with a leading reasoning block (issue #571)', () => {
  const block = '<adjustments>[{"exerciseName":"Squat","summary":"Move up to 82.5 kg"}]</adjustments>';

  it('drops the block and reads the real adjustments, not a draft in the thinking', () => {
    const r = extractAdjustments(
      `<think>Draft: <adjustments>[{"nope":1}]</adjustments></think>\n## Recap\n\nGood week.\n\n${block}`,
    );
    expect(r.cleaned).toBe('## Recap\n\nGood week.');
    expect(r.parseErrors).toEqual([]);
    expect(r.adjustments).toEqual([{ exerciseName: 'Squat', summary: 'Move up to 82.5 kg' }]);
  });

  it('returns nothing to show or apply for an unclosed block', () => {
    const r = extractAdjustments(`<think>never closed ${block}`);
    expect(r).toEqual({ cleaned: '', adjustments: [], parseErrors: [] });
  });

  it('keeps a reasoning tag that is not leading', () => {
    const r = extractAdjustments(`## Recap\n\n<think>kept</think>\n\n${block}`);
    expect(r.cleaned).toBe('## Recap\n\n<think>kept</think>');
    expect(r.adjustments).toHaveLength(1);
  });
});
