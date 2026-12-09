import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api';
import { McpWriteRefusal } from '@/lib/mcp/errors';
import {
  classifyMcpWriteError,
  digestMcpArguments,
  MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY,
  MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS,
  MCP_WRITE_AUDIT_SUMMARY_MAX_STRING,
} from './write-audit';
import { Prisma } from '@/prisma/generated/client';

describe('digestMcpArguments', () => {
  it('hashes the canonical arguments: key order does not matter, values do', () => {
    const a = digestMcpArguments({ programId: 'p1', values: { name: 'A', phase: 'B' } });
    const b = digestMcpArguments({ values: { phase: 'B', name: 'A' }, programId: 'p1' });
    const c = digestMcpArguments({ programId: 'p1', values: { name: 'A', phase: 'C' } });
    expect(a.argsHash).toMatch(/^[0-9a-f]{64}$/);
    expect(a.argsHash).toBe(b.argsHash);
    expect(a.argsHash).not.toBe(c.argsHash);
  });

  it('keeps ids, numbers and flags, and leaves the confirmation flag out', () => {
    const { argsSummary } = digestMcpArguments({
      confirmed: true,
      programExerciseId: 'clx123',
      targetSets: 4,
      fatigueRate: null,
      markExercisesAvailable: false,
    });
    expect(argsSummary).toEqual({
      programExerciseId: 'clx123',
      targetSets: 4,
      fatigueRate: null,
      markExercisesAvailable: false,
    });
  });

  it('cuts long text, redacts token-shaped strings and measures image bytes', () => {
    const notes = 'x'.repeat(5000);
    const argsSummary = digestMcpArguments({
      notes,
      description: 'my token is gmc_abcDEF123-_xyz, keep it',
      imageBase64: 'A'.repeat(100_000),
    }).argsSummary as unknown as Record<string, string>;
    expect(argsSummary.notes).toBe(
      `${'x'.repeat(MCP_WRITE_AUDIT_SUMMARY_MAX_STRING)}... (5000 chars)`,
    );
    expect(argsSummary.description).toBe('my token is [redacted], keep it');
    expect(argsSummary.imageBase64).toBe('[omitted, 100000 chars]');
  });

  it('caps arrays and nesting', () => {
    const ids = Array.from({ length: 25 }, (_, index) => `id-${index}`);
    const argsSummary = digestMcpArguments({
      setIds: ids,
      program: { workouts: [{ exercises: [{ name: 'Squat' }] }] },
    }).argsSummary as unknown as { setIds: string[]; program: unknown };
    expect(argsSummary.setIds).toHaveLength(MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY + 1);
    expect(argsSummary.setIds.at(-1)).toBe(`+${25 - MCP_WRITE_AUDIT_SUMMARY_MAX_ARRAY} more`);
    // program (1) > workouts (2) > workout object (3) is past the depth cap.
    expect(argsSummary.program).toEqual({ workouts: ['{...}'] });
  });

  it('falls back to the top-level keys when the summary would pass the size cap', () => {
    const wide = Object.fromEntries(
      Array.from({ length: 60 }, (_, index) => [`field${index}`, 'y'.repeat(80)]),
    );
    const { argsSummary } = digestMcpArguments({ confirmed: true, ...wide });
    expect(JSON.stringify(argsSummary).length).toBeLessThanOrEqual(
      MCP_WRITE_AUDIT_SUMMARY_MAX_CHARS,
    );
    expect(argsSummary).toMatchObject({ truncated: true });
    expect((argsSummary as { keys: string[] }).keys).toHaveLength(20);
    expect((argsSummary as { keys: string[] }).keys).not.toContain('confirmed');
  });
});

describe('classifyMcpWriteError', () => {
  it('maps refusals, API errors, Prisma errors and tool messages to short codes', () => {
    expect(classifyMcpWriteError(new McpWriteRefusal('missing_scope', 'x'))).toBe('missing_scope');
    expect(classifyMcpWriteError(new McpWriteRefusal('rate_limited', 'x', 1000))).toBe(
      'rate_limited',
    );
    expect(classifyMcpWriteError(new ApiError(404, 'Gym not found.'))).toBe('not_found');
    expect(classifyMcpWriteError(new ApiError(400, 'Bad.'))).toBe('invalid');
    expect(classifyMcpWriteError(new ApiError(409, 'Taken.'))).toBe('conflict');
    expect(classifyMcpWriteError(new ApiError(500, 'Oops.'))).toBe('server_error');
    const known = (code: string) =>
      new Prisma.PrismaClientKnownRequestError('m', { code, clientVersion: 'test' });
    expect(classifyMcpWriteError(known('P2025'))).toBe('not_found');
    expect(classifyMcpWriteError(known('P2002'))).toBe('conflict');
    expect(classifyMcpWriteError(known('P2034'))).toBe('server_error');
    expect(classifyMcpWriteError(new Error('Program not found.'))).toBe('not_found');
    expect(classifyMcpWriteError(new Error('No active program.'))).toBe('not_found');
    expect(classifyMcpWriteError(new Error('That exercise is already in this workout.'))).toBe(
      'rejected',
    );
    expect(classifyMcpWriteError('a string')).toBe('server_error');
  });
});
