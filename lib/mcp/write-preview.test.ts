// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  addPreviewRows,
  computeMcpPreviewToken,
  diffPreviewSnapshots,
  isPreviewWriteConflict,
  McpPreviewConflict,
  withPlaceholderIds,
  type PreviewSnapshot,
} from './write-preview';
import { classifyMcpWriteError } from './write-audit';
import { Prisma } from '@/prisma/generated/client';

describe('diffPreviewSnapshots', () => {
  it('lists created, updated (changed fields only) and deleted rows', () => {
    const before: PreviewSnapshot = {};
    addPreviewRows(before, 'programExercise', [
      { id: 'a', order: 1, targetSets: 3, notes: null },
      { id: 'b', order: 2, targetSets: 3, notes: 'keep' },
      { id: 'c', order: 3, targetSets: 3, notes: null },
    ]);
    const after: PreviewSnapshot = {};
    addPreviewRows(after, 'programExercise', [
      { id: 'a', order: 1, targetSets: 5, notes: null },
      { id: 'b', order: 2, targetSets: 3, notes: 'keep' },
      { id: 'd', order: 3, targetSets: 4, notes: null },
    ]);

    expect(diffPreviewSnapshots(before, after)).toEqual([
      {
        entity: 'programExercise',
        id: 'a',
        action: 'update',
        fields: { targetSets: { before: 3, after: 5 } },
      },
      {
        entity: 'programExercise',
        id: 'd',
        action: 'create',
        values: { id: 'd', order: 3, targetSets: 4, notes: null },
      },
      {
        entity: 'programExercise',
        id: 'c',
        action: 'delete',
        values: { id: 'c', order: 3, targetSets: 3, notes: null },
      },
    ]);
  });

  it('compares lists and dates by value and reports nothing for an unchanged state', () => {
    const at = new Date('2026-12-09T10:00:00Z');
    const snapshot = () =>
      addPreviewRows({}, 'gym', [{ id: 'g', dumbbellWeights: [10, 20], updated: new Date(at) }]);
    expect(diffPreviewSnapshots(snapshot(), snapshot())).toEqual([]);
    expect(snapshot().gym!.g!.updated).toBe('2026-12-09T10:00:00.000Z');
  });

  it('never copies bytes into a preview', () => {
    const snapshot = addPreviewRows({}, 'gymEquipment', [
      { id: 'e', imageData: new Uint8Array([1, 2, 3]) },
    ]);
    expect(snapshot.gymEquipment!.e!.imageData).toMatch(/^\[3 bytes sha256:[0-9a-f]{16}\]$/);
  });
});

describe('withPlaceholderIds', () => {
  it('replaces the id of every created row, wherever the preview refers to it', () => {
    const after: PreviewSnapshot = {};
    addPreviewRows(after, 'program', [{ id: 'p1', name: 'New' }]);
    addPreviewRows(after, 'workout', [{ id: 'w1', programId: 'p1' }]);
    addPreviewRows(
      after,
      'link',
      [{ equipmentId: 'w1', exerciseId: 'x' }],
      (row) => `${row.equipmentId}|${row.exerciseId}`,
    );
    const changes = withPlaceholderIds(diffPreviewSnapshots({}, after));
    expect(changes).toEqual([
      {
        entity: 'program',
        id: 'new:program:1',
        action: 'create',
        values: { id: 'new:program:1', name: 'New' },
      },
      {
        entity: 'workout',
        id: 'new:workout:1',
        action: 'create',
        values: { id: 'new:workout:1', programId: 'new:program:1' },
      },
      {
        entity: 'link',
        id: 'new:workout:1|x',
        action: 'create',
        values: { equipmentId: 'new:workout:1', exerciseId: 'x' },
      },
    ]);
  });
});

describe('computeMcpPreviewToken', () => {
  const before = addPreviewRows({}, 'program', [{ id: 'p', isActive: false }]);
  const base = { tool: 'activate_program', userId: 'u', args: { programId: 'p' }, before };

  it('is stable for the same tool, user, arguments and state, whatever the key order', () => {
    const token = computeMcpPreviewToken(base);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeMcpPreviewToken({
        ...base,
        before: { program: { p: { isActive: false, id: 'p' } } },
      }),
    ).toBe(token);
  });

  it('changes with the state, the arguments, the tool and the user', () => {
    const token = computeMcpPreviewToken(base);
    const changed = [
      { ...base, before: addPreviewRows({}, 'program', [{ id: 'p', isActive: true }]) },
      { ...base, args: { programId: 'q' } },
      { ...base, tool: 'update_program_metadata' },
      { ...base, userId: 'v' },
    ];
    for (const input of changed) expect(computeMcpPreviewToken(input)).not.toBe(token);
  });
});

describe('McpPreviewConflict', () => {
  it('is audited as a conflict and tells the agent to preview again', () => {
    const conflict = new McpPreviewConflict('activate_program');
    expect(classifyMcpWriteError(conflict)).toBe('conflict');
    expect(conflict.message).toMatch(/^Preview conflict: .*dryRun: true/);
  });
});

describe('isPreviewWriteConflict', () => {
  const known = (code: string, meta?: Record<string, unknown>) =>
    new Prisma.PrismaClientKnownRequestError('failed', { code, clientVersion: 'test', meta });

  it('recognizes the serialization failure of a REPEATABLE READ write (P2034, or P2010 from a raw query) only', () => {
    expect(isPreviewWriteConflict(known('P2034'))).toBe(true);
    // The same failure of a raw query: P2010 with the driver adapter's kind.
    const rawFailure = (kind: string, originalCode: string) =>
      known('P2010', {
        driverAdapterError: { name: 'DriverAdapterError', cause: { kind, originalCode } },
      });
    expect(isPreviewWriteConflict(rawFailure('TransactionWriteConflict', '40001'))).toBe(true);
    expect(isPreviewWriteConflict(rawFailure('UniqueConstraintViolation', '23505'))).toBe(false);
    expect(isPreviewWriteConflict(known('P2010'))).toBe(false);
    expect(isPreviewWriteConflict(known('P2002'))).toBe(false);
    expect(isPreviewWriteConflict(known('P2025'))).toBe(false);
    expect(isPreviewWriteConflict(new Error('P2034'))).toBe(false);
    expect(isPreviewWriteConflict(undefined)).toBe(false);
  });
});
