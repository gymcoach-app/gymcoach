import { describe, expect, it } from 'vitest';
import { moveExerciseBlock, type SupersetItem } from '@/lib/supersets';
import { dropExerciseBlock } from './drag-reorder';
import { isWorkoutOrderPermutation, keepsSupersetsTogether } from './workout-order';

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

// An order that splits a superset is refused (#602). Membership follows
// lib/supersets: a group number shared by at least two rows of the workout.
describe('keepsSupersetsTogether', () => {
  // a1/a2 form superset 1, b1/b2 superset 2; x and y are standalone; s is
  // alone in group 3, so it is standalone too.
  const rows = [
    { id: 'a1', supersetGroup: 1 },
    { id: 'a2', supersetGroup: 1 },
    { id: 'b1', supersetGroup: 2 },
    { id: 'b2', supersetGroup: 2 },
    { id: 'x', supersetGroup: null },
    { id: 'y', supersetGroup: null },
    { id: 's', supersetGroup: 3 },
  ];

  it('accepts supersets kept contiguous, in any block order and member order', () => {
    expect(keepsSupersetsTogether(rows, ['a1', 'a2', 'b1', 'b2', 'x', 'y', 's'])).toBe(true);
    expect(keepsSupersetsTogether(rows, ['x', 'b2', 'b1', 's', 'a2', 'a1', 'y'])).toBe(true);
  });

  it('refuses a superset split by a standalone row', () => {
    expect(keepsSupersetsTogether(rows, ['a1', 'x', 'a2', 'b1', 'b2', 'y', 's'])).toBe(false);
  });

  it('refuses two supersets interleaved', () => {
    expect(keepsSupersetsTogether(rows, ['a1', 'b1', 'a2', 'b2', 'x', 'y', 's'])).toBe(false);
    expect(keepsSupersetsTogether(rows, ['a1', 'b1', 'b2', 'a2', 'x', 'y', 's'])).toBe(false);
  });

  it('lets rows without a superset go anywhere, even with supersets between them', () => {
    // Standalone rows are not one "null group": x and y may sit apart.
    expect(keepsSupersetsTogether(rows, ['y', 'a1', 'a2', 's', 'b1', 'b2', 'x'])).toBe(true);
  });

  it('keeps every member of a larger superset together', () => {
    // c joins group 1: a1, a2 and c are one superset of three.
    const three = [...rows, { id: 'c', supersetGroup: 1 }];
    expect(keepsSupersetsTogether(three, ['a1', 'a2', 'c', 'b1', 'b2', 'x', 'y', 's'])).toBe(true);
    expect(keepsSupersetsTogether(three, ['a1', 'a2', 'x', 'c', 'b1', 'b2', 'y', 's'])).toBe(false);
  });

  // The editor's two reorder paths move a superset as one block, so every
  // order they can produce passes the rule: the server refusal never fires
  // for the UI.
  it('accepts every order the editor can send (move up/down and drag-and-drop)', () => {
    const items: SupersetItem[] = [
      { id: 'x', order: 1, supersetGroup: null },
      { id: 'a1', order: 2, supersetGroup: 1 },
      { id: 'b1', order: 3, supersetGroup: 2 },
      { id: 'y', order: 4, supersetGroup: null },
      // Stored apart from their partners: the editor shows them together anyway.
      { id: 'a2', order: 5, supersetGroup: 1 },
      { id: 'b2', order: 6, supersetGroup: 2 },
      { id: 's', order: 7, supersetGroup: 3 },
    ];
    const produced: string[][] = [];
    for (const it of items) {
      for (const direction of ['up', 'down'] as const) {
        const ids = moveExerciseBlock(items, it.id, direction);
        if (ids) produced.push(ids);
      }
      for (let dropIndex = 0; dropIndex <= items.length; dropIndex++) {
        const ids = dropExerciseBlock(items, it.id, dropIndex);
        if (ids) produced.push(ids);
      }
    }
    expect(produced.length).toBeGreaterThan(10);
    for (const ids of produced) {
      expect(keepsSupersetsTogether(items, ids), ids.join(',')).toBe(true);
    }
  });
});
