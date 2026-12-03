import { describe, expect, it } from 'vitest';
import { isWorkoutOrderPermutation } from './workout-order';

// The acceptance rule shared by PUT /api/workouts/[id]/order and the
// reorder_workout_exercises MCP tool (issues #557, #602): the new order must
// hold every row of the workout exactly once and nothing else. The database
// side (ownership, writes) is pinned by the integration tests.

describe('isWorkoutOrderPermutation', () => {
  const current = ['a', 'b', 'c'];

  it('accepts any order of exactly the current rows', () => {
    expect(isWorkoutOrderPermutation(current, ['a', 'b', 'c'])).toBe(true);
    expect(isWorkoutOrderPermutation(current, ['c', 'a', 'b'])).toBe(true);
  });

  it('accepts an empty list for an empty workout', () => {
    expect(isWorkoutOrderPermutation([], [])).toBe(true);
  });

  it('refuses a missing row', () => {
    expect(isWorkoutOrderPermutation(current, ['a', 'b'])).toBe(false);
  });

  it('refuses an extra or foreign row', () => {
    expect(isWorkoutOrderPermutation(current, ['a', 'b', 'c', 'd'])).toBe(false);
    expect(isWorkoutOrderPermutation(current, ['a', 'b', 'd'])).toBe(false);
  });

  it('refuses a duplicated row, even when the length matches', () => {
    expect(isWorkoutOrderPermutation(current, ['a', 'a', 'b'])).toBe(false);
    expect(isWorkoutOrderPermutation(current, ['a', 'b', 'c', 'c'])).toBe(false);
  });

  it('refuses a non-empty list for an empty workout', () => {
    expect(isWorkoutOrderPermutation([], ['a'])).toBe(false);
  });
});
