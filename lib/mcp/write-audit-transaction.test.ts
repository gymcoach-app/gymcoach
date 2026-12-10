// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Prisma } from '@/prisma/generated/client';

// Issue #623: the interactive transaction of an audited write (and of a dry
// run) runs with explicit limits, not Prisma's 2 s wait and 5 s run time.

const mocks = vi.hoisted(() => {
  const audit = {
    create: vi.fn(async () => ({})),
    deleteMany: vi.fn(async () => ({ count: 0 })),
    findFirst: vi.fn(async () => null),
  };
  const transaction = vi.fn(
    async (run: (tx: unknown) => Promise<unknown>, _options?: Record<string, unknown>) =>
      run({ mcpWriteAudit: audit }),
  );
  return { audit, transaction };
});

vi.mock('@/lib/db', () => ({
  db: { $transaction: mocks.transaction, mcpWriteAudit: mocks.audit },
}));

import {
  boundTrackingMap,
  MCP_WRITE_TRANSACTION_MAX_WAIT_MS,
  MCP_WRITE_TRANSACTION_TIMEOUT_MS,
  resetMcpWriteAuditThrottles,
  runAuditedMcpWrite,
} from './write-audit';
import { runMcpDryRun } from './write-preview';
import { GYMCOACH_MCP_LONG_WRITE_TOOLS } from './server';

const principal = { tokenId: 'token-tx', userId: 'user-tx', scopes: [] };

beforeEach(() => {
  mocks.transaction.mockClear();
  resetMcpWriteAuditThrottles();
});

describe('MCP write transaction limits', () => {
  it('are above the Prisma defaults and still bounded', () => {
    expect(MCP_WRITE_TRANSACTION_MAX_WAIT_MS).toBeGreaterThan(2_000);
    expect(MCP_WRITE_TRANSACTION_TIMEOUT_MS).toBeGreaterThan(5_000);
    expect(MCP_WRITE_TRANSACTION_TIMEOUT_MS).toBeLessThanOrEqual(60_000);
  });

  it('applies them to a long audited write only, with its isolation level when it has one', async () => {
    for (const long of [false, true]) {
      for (const isolationLevel of [undefined, Prisma.TransactionIsolationLevel.RepeatableRead]) {
        mocks.transaction.mockClear();
        const output = await runAuditedMcpWrite({
          principal,
          tool: 'set_gym_equipment_image',
          scope: 'equipment:write',
          args: {},
          authorize: () => {},
          run: async () => 'saved',
          isolationLevel,
          long,
        });
        expect(output).toBe('saved');
        expect(mocks.transaction).toHaveBeenCalledTimes(1);
        expect(mocks.transaction.mock.calls[0]![1]).toEqual({
          ...(long
            ? {
                maxWait: MCP_WRITE_TRANSACTION_MAX_WAIT_MS,
                timeout: MCP_WRITE_TRANSACTION_TIMEOUT_MS,
              }
            : {}),
          ...(isolationLevel ? { isolationLevel } : {}),
        });
      }
    }
  });

  it('applies them to a long dry run only', async () => {
    for (const long of [false, true]) {
      mocks.transaction.mockClear();
      const preview = await runMcpDryRun(
        { capture: async () => ({}), run: async () => null },
        () => 'f'.repeat(64),
        { long },
      );
      expect(preview.changes).toEqual([]);
      expect(mocks.transaction.mock.calls[0]![1]).toEqual(
        long
          ? {
              maxWait: MCP_WRITE_TRANSACTION_MAX_WAIT_MS,
              timeout: MCP_WRITE_TRANSACTION_TIMEOUT_MS,
            }
          : {},
      );
    }
  });

  it('are given to the image upload and log_session only', () => {
    expect([...GYMCOACH_MCP_LONG_WRITE_TOOLS].sort()).toEqual([
      'log_session',
      'set_gym_equipment_image',
    ]);
  });
});

// Issue #623: the in-memory throttles never grow past their cap.
describe('boundTrackingMap', () => {
  it('leaves a map under the cap alone', () => {
    const map = new Map([
      ['a', 1],
      ['b', 2],
    ]);
    boundTrackingMap(map, () => true, 3);
    expect([...map.keys()]).toEqual(['a', 'b']);
  });

  it('drops the expired entries first, then the oldest, to make room for one more', () => {
    const map = new Map([
      ['old', 10],
      ['expired', 1],
      ['new', 30],
    ]);
    boundTrackingMap(map, (value) => value < 5, 3);
    // The expired entry was enough.
    expect([...map.keys()]).toEqual(['old', 'new']);

    map.set('newer', 40);
    boundTrackingMap(map, (value) => value < 5, 3);
    // Nothing expired: the oldest inserted goes.
    expect([...map.keys()]).toEqual(['new', 'newer']);
  });
});
