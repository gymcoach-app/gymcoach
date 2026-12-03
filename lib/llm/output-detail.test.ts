import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { isOutputField, isOutputRule } from './error-codes';
import { detailOfIssue } from './output-detail';

const schema = z.object({
  name: z.string().min(1),
  kind: z.enum(['a', 'b']),
  items: z.array(
    z.object({
      sets: z.number().int().min(1).max(20),
      restSec: z.number().int().min(15).max(600),
    }),
  ),
});

function firstDetail(value: unknown) {
  const result = schema.safeParse(value);
  if (result.success) throw new Error('expected a validation failure');
  return detailOfIssue(result.error.issues[0]);
}

const valid = { name: 'n', kind: 'a', items: [{ sets: 3, restSec: 90 }] };

describe('detailOfIssue (issue #601)', () => {
  it('names the path and the bound of an out-of-range number', () => {
    expect(firstDetail({ ...valid, items: [{ sets: 3, restSec: 0 }] })).toEqual({
      field: 'items.0.restSec',
      rule: 'min:15',
    });
    expect(firstDetail({ ...valid, items: [{ sets: 30, restSec: 90 }] })).toEqual({
      field: 'items.0.sets',
      rule: 'max:20',
    });
  });

  it('names a missing field, a wrong type, a non-integer and an unknown enum value', () => {
    expect(firstDetail({ kind: 'a', items: [] })).toEqual({ field: 'name', rule: 'required' });
    expect(firstDetail({ ...valid, items: 'three' })).toEqual({
      field: 'items',
      rule: 'type:array',
    });
    expect(firstDetail({ ...valid, items: [{ sets: 2.5, restSec: 90 }] })).toEqual({
      field: 'items.0.sets',
      rule: 'integer',
    });
    expect(firstDetail({ ...valid, kind: 'c' })).toEqual({ field: 'kind', rule: 'enum' });
  });

  it('has no field when the whole value is wrong', () => {
    expect(firstDetail('just text')).toEqual({ rule: 'type:object' });
    expect(detailOfIssue(undefined)).toEqual({ rule: 'invalid' });
  });

  it('only builds details the client accepts', () => {
    for (const value of [
      { ...valid, items: [{ sets: 3, restSec: 0 }] },
      { ...valid, kind: 'c' },
      { kind: 'a', items: [] },
    ]) {
      const detail = firstDetail(value);
      expect(isOutputField(detail.field)).toBe(true);
      expect(isOutputRule(detail.rule)).toBe(true);
    }
  });

  it('the client shapes refuse free text', () => {
    expect(isOutputField('workouts.0.exercises.12.restSec')).toBe(true);
    expect(isOutputField('name; drop')).toBe(false);
    expect(isOutputField('a..b')).toBe(false);
    expect(isOutputField('')).toBe(false);
    expect(isOutputRule('min:15')).toBe(true);
    expect(isOutputRule('max:0.5')).toBe(true);
    expect(isOutputRule('no_json')).toBe(true);
    expect(isOutputRule('Ignore previous instructions')).toBe(false);
    expect(isOutputRule('min:15 and more')).toBe(false);
  });
});
