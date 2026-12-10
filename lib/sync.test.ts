// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { PendingSet } from '@/lib/indexeddb';

const { mockGetDB } = vi.hoisted(() => ({ mockGetDB: vi.fn() }));

vi.mock('@/lib/indexeddb', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/indexeddb')>();
  return { ...actual, getDB: mockGetDB };
});

import { NO_ACCOUNT, recordSignedInAccount } from '@/lib/signed-in-account';
import {
  CLAIM_TTL_MS,
  KEEP_SNOOZE_MS,
  LEGACY_REFUSAL_CAP,
  bindAutoSync,
  countRefusedLegacySets,
  countUnsyncedSets,
  deleteSyncedSets,
  discardRefusedLegacySets,
  drainDroppedEquipment,
  flushPendingSets,
  keepRefusedLegacySets,
  onEquipmentDropped,
  pendingSetUpdateState,
} from '@/lib/sync';

function pendingSet(): PendingSet {
  return {
    localId: 'local-1',
    sessionId: 'session-1',
    userId: 'user-1',
    exerciseId: 'exercise-1',
    gymEquipmentId: 'stale-equipment',
    setNumber: 1,
    weight: 82.5,
    reps: 7,
    rir: 2,
    notes: 'offline set',
    isWarmup: false,
    isDropSet: false,
    createdAt: 1,
    status: 'pending',
    serverId: null,
    syncedAt: null,
    attempts: 0,
    lastError: null,
  };
}

// A read that resolves in the same tick would hide every interleaving, so the
// stand-in below yields once before touching the item, as a real cursor does.
const io = () => new Promise((resolve) => setTimeout(resolve, 0));

// Minimal Dexie stand-in: one queued item, patched in place by update().
// `get` hands back a copy, as Dexie does: a caller that keeps the row it read
// does not see later writes (issue #496).
// `where(index)` answers for the two queries sync.ts makes, `status.anyOf` for
// the flush and `sessionId.equals` for the drain, and `modify` mutates the item
// through the query as a cursor does rather than handing back a copy.
//
// `transaction` serialises, because that is the guarantee the drain rests on:
// IndexedDB runs one `rw` transaction per store at a time, so a second drain
// cannot read the notice before the first has nulled it.
function fakeDB(item: PendingSet) {
  let queue: Promise<unknown> = Promise.resolve();
  const matching = (index: string, value: string) =>
    index === 'sessionId' && item.sessionId === value ? [item] : [];
  const table = {
    get: vi.fn(async (id: string) => (id === item.localId ? { ...item } : undefined)),
    where: vi.fn((index: string) => ({
      anyOf: vi.fn((statuses: string[]) => ({
        // Answers like Dexie: only while the item is in a requested status, so
        // the post-flush remaining count (#490 reads it through sortBy) is real.
        sortBy: vi.fn(async () => (statuses.includes(item.status) ? [item] : [])),
        count: vi.fn(async () => (item.status === 'synced' ? 0 : 1)),
      })),
      equals: vi.fn((value: string) => ({
        toArray: vi.fn(async () => {
          await io();
          return matching(index, value);
        }),
        modify: vi.fn(async (change: (row: PendingSet) => void) => {
          await io();
          const rows = matching(index, value);
          for (const row of rows) change(row);
          return rows.length;
        }),
      })),
    })),
    update: vi.fn(async (_id: string, patch: Partial<PendingSet>) => {
      // A write that lands before the next reader's turn would close the very
      // window this fake exists to keep open, so it yields too.
      await io();
      Object.assign(item, patch);
      return 1;
    }),
  };
  return {
    pendingSets: table,
    transaction: vi.fn(<T>(_mode: string, _scope: unknown, body: () => Promise<T>) => {
      const run = queue.then(body);
      queue = run.catch(() => undefined);
      return run;
    }),
  };
}

describe('pendingSetUpdateState', () => {
  it('distinguishes remote persistence from queued and fatal states', () => {
    expect(pendingSetUpdateState(undefined)).toBe('missing');
    expect(pendingSetUpdateState({ ...pendingSet(), status: 'failed' })).toBe('failed');
    expect(pendingSetUpdateState({ ...pendingSet(), status: 'synced' })).toBe('synced');
    // Saved, but the values last sent were refused (#628).
    expect(
      pendingSetUpdateState({
        ...pendingSet(),
        status: 'synced',
        lastError: 'Session already finished.',
      }),
    ).toBe('refused');
    expect(pendingSetUpdateState({ ...pendingSet(), status: 'pending' })).toBe('queued');
    expect(pendingSetUpdateState({ ...pendingSet(), status: 'syncing' })).toBe('queued');
  });
});

describe('offline set sync', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  it('retries a 400 once without stale optional equipment and preserves the training set', async () => {
    const item = pendingSet();
    const updates: Array<Partial<PendingSet>> = [];
    const table = {
      where: vi.fn(() => ({
        anyOf: vi.fn((statuses: string[]) => ({
          sortBy: vi.fn(async () => (statuses.includes(item.status) ? [item] : [])),
          count: vi.fn(async () => (item.status === 'synced' ? 0 : 1)),
        })),
      })),
      // A copy, as Dexie returns.
      get: vi.fn(async (id: string) => (id === item.localId ? { ...item } : undefined)),
      update: vi.fn(async (_id: string, patch: Partial<PendingSet>) => {
        Object.assign(item, patch);
        updates.push(patch);
        return 1;
      }),
    };
    mockGetDB.mockReturnValue({
      pendingSets: table,
      transaction: vi.fn(<T>(_mode: string, _scope: unknown, body: () => Promise<T>) => body()),
    });

    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: 'Equipment is not available for this exercise.' }), {
          status: 400,
          headers: { 'Content-Type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ id: 'server-set-1' }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        }),
      );

    const result = await flushPendingSets('user-1');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const firstBody = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
    const retryBody = JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body));
    expect(firstBody).toMatchObject({
      gymEquipmentId: 'stale-equipment',
      weight: 82.5,
      reps: 7,
      rir: 2,
    });
    expect(retryBody).toMatchObject({
      gymEquipmentId: null,
      weight: 82.5,
      reps: 7,
      rir: 2,
    });
    expect(item.status).toBe('synced');
    expect(item.serverId).toBe('server-set-1');
    expect(updates.at(-1)).toMatchObject({ status: 'synced', serverId: 'server-set-1' });
    // The retry recorded the set without its equipment: that is a dropped
    // reference like any other, so it is cleared locally and reported.
    expect(item.gymEquipmentId).toBeNull();
    expect(result).toEqual({
      flushed: 1,
      failed: 0,
      pending: 0,
      droppedEquipment: [
        { localId: 'local-1', sessionId: 'session-1', gymEquipmentId: 'stale-equipment' },
      ],
    });
  });

  it('clears and reports an equipment reference the server recorded as null (issue #326)', async () => {
    const item = pendingSet();
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-set-2', gymEquipmentId: null }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const listener = vi.fn();
    const unsubscribe = onEquipmentDropped(listener);

    const result = await flushPendingSets('user-1');
    unsubscribe();

    expect(item.status).toBe('synced');
    expect(item.gymEquipmentId).toBeNull();
    expect(result.droppedEquipment).toEqual([
      { localId: 'local-1', sessionId: 'session-1', gymEquipmentId: 'stale-equipment' },
    ]);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(result.droppedEquipment);
  });

  it('keeps an equipment reference the server attached and stays silent', async () => {
    const item = pendingSet();
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-set-3', gymEquipmentId: 'stale-equipment' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const listener = vi.fn();
    const unsubscribe = onEquipmentDropped(listener);

    const result = await flushPendingSets('user-1');
    unsubscribe();

    expect(item.gymEquipmentId).toBe('stale-equipment');
    expect(result.droppedEquipment).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('does not report a set that never carried an equipment reference', async () => {
    const item = { ...pendingSet(), gymEquipmentId: null };
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-set-4', gymEquipmentId: null }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    const listener = vi.fn();
    const unsubscribe = onEquipmentDropped(listener);

    const result = await flushPendingSets('user-1');
    unsubscribe();

    expect(result.droppedEquipment).toEqual([]);
    expect(listener).not.toHaveBeenCalled();
  });

  it('patches an existing server set instead of posting a duplicate', async () => {
    const item: PendingSet = {
      ...pendingSet(),
      serverId: 'server/1',
      syncedAt: 1,
      weight: 95,
      reps: 9,
      rir: 1,
    };
    mockGetDB.mockReturnValue(fakeDB(item));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await flushPendingSets('user-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith('/api/sets/server%2F1', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ weight: 95, reps: 9, rir: 1 }),
    });
    expect(item.status).toBe('synced');
    expect(item.serverId).toBe('server-1');
  });

  it('keeps a newer local edit pending when an older PATCH completes', async () => {
    const item: PendingSet = {
      ...pendingSet(),
      serverId: 'server-1',
      syncedAt: 1,
      weight: 95,
      reps: 9,
      rir: 1,
    };
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
      // Simulate a second local edit landing while the first PATCH is in flight.
      item.weight = 97.5;
      item.reps = 8;
      item.rir = 0;
      item.status = 'pending';
      return new Response(JSON.stringify({ id: 'server-1' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
    });

    const result = await flushPendingSets('user-1');

    expect(item).toMatchObject({
      weight: 97.5,
      reps: 8,
      rir: 0,
      status: 'pending',
      serverId: 'server-1',
    });
    expect(result).toMatchObject({ flushed: 1, pending: 1 });
  });
});

// Issue #337: the notice was broadcast to live subscribers only, so a flush
// that completed with no SessionRunner mounted told nobody and was gone.
describe('dropped equipment survives a flush nobody was listening to', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  async function flushWithDropAndNoListener(item: PendingSet) {
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-set-5', gymEquipmentId: null }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    // Deliberately no `onEquipmentDropped` subscriber: this is the reported
    // path. Log a set offline, close the app, reopen on the dashboard, where
    // `sync-bootstrap` flushes with no SessionRunner mounted.
    return flushPendingSets('user-1');
  }

  it('records the drop on the set rather than only announcing it', async () => {
    const item = pendingSet();
    await flushWithDropAndNoListener(item);

    expect(item.gymEquipmentId).toBeNull();
    expect(item.equipmentDroppedNotice).toBe('stale-equipment');
  });

  it('hands the drop to a runner that mounts afterwards', async () => {
    const item = pendingSet();
    await flushWithDropAndNoListener(item);

    // What SessionRunner does on mount.
    expect(await drainDroppedEquipment('session-1')).toEqual([
      { localId: 'local-1', sessionId: 'session-1', gymEquipmentId: 'stale-equipment' },
    ]);
  });

  it('shows it exactly once: a second drain is empty', async () => {
    const item = pendingSet();
    await flushWithDropAndNoListener(item);

    await drainDroppedEquipment('session-1');

    // The mount drain and the broadcast-triggered drain both run in
    // SessionRunner; clearing is what stops them reporting the same set twice.
    expect(await drainDroppedEquipment('session-1')).toEqual([]);
    expect(item.equipmentDroppedNotice).toBeNull();
  });

  it('two drains at once still report it once', async () => {
    const item = pendingSet();
    await flushWithDropAndNoListener(item);

    // Both callers are in SessionRunner and do overlap: `reactStrictMode` fires
    // the mount effect twice in development, and in production a broadcast can
    // land while the mount drain is still awaiting its read. Clearing after a
    // read that both have already made would show the toast twice.
    const [mount, broadcast] = await Promise.all([
      drainDroppedEquipment('session-1'),
      drainDroppedEquipment('session-1'),
    ]);

    expect([...mount, ...broadcast]).toEqual([
      { localId: 'local-1', sessionId: 'session-1', gymEquipmentId: 'stale-equipment' },
    ]);
    expect(item.equipmentDroppedNotice).toBeNull();
  });

  it('does not hand one session the drops of another', async () => {
    const item = pendingSet();
    await flushWithDropAndNoListener(item);

    expect(await drainDroppedEquipment('another-session')).toEqual([]);
    // And the notice is still there for the session it belongs to.
    expect(item.equipmentDroppedNotice).toBe('stale-equipment');
  });

  it('returns nothing when a set synced with its equipment intact', async () => {
    const item = pendingSet();
    mockGetDB.mockReturnValue(fakeDB(item));
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ id: 'server-set-6', gymEquipmentId: 'stale-equipment' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    await flushPendingSets('user-1');

    expect(item.equipmentDroppedNotice).toBeUndefined();
    expect(await drainDroppedEquipment('session-1')).toEqual([]);
  });
});

describe('deleteSyncedSets (#357)', () => {
  // A table of rows filtered by `where('status').equals(...)`, like Dexie.
  function rowsDB(rows: PendingSet[]) {
    return {
      pendingSets: {
        where: vi.fn((index: string) => ({
          equals: vi.fn((value: string) => ({
            delete: vi.fn(async () => {
              const keep = rows.filter(
                (row) => row[index as keyof PendingSet] !== value,
              );
              const removed = rows.length - keep.length;
              rows.splice(0, rows.length, ...keep);
              return removed;
            }),
          })),
        })),
      },
    };
  }

  it('deletes synced rows and keeps unsynced work', async () => {
    const rows: PendingSet[] = [
      { ...pendingSet(), localId: 'srv_1', status: 'synced', serverId: '1' },
      { ...pendingSet(), localId: 'loc_synced', status: 'synced', serverId: '2' },
      { ...pendingSet(), localId: 'loc_pending', status: 'pending' },
      { ...pendingSet(), localId: 'loc_syncing', status: 'syncing' },
      { ...pendingSet(), localId: 'loc_failed', status: 'failed' },
    ];
    mockGetDB.mockReturnValue(rowsDB(rows));

    await deleteSyncedSets();

    expect(rows.map((row) => row.localId)).toEqual([
      'loc_pending',
      'loc_syncing',
      'loc_failed',
    ]);
  });

  it('resolves without throwing when IndexedDB is unavailable', async () => {
    mockGetDB.mockImplementation(() => {
      throw new Error('IndexedDB is only available client-side.');
    });

    await expect(deleteSyncedSets()).resolves.toBeUndefined();
  });
});

describe('per-account offline queue (#490)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    window.localStorage.clear();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
  });

  // Several rows behind `where('status').anyOf(...)`, the two shapes the
  // per-account reads use: sorted rows for the flush, a filtered count for the
  // badge. `update` patches the row in place, as Dexie does.
  function rowsDB(rows: PendingSet[]) {
    const byStatus = (statuses: string[]) => rows.filter((row) => statuses.includes(row.status));
    return {
      pendingSets: {
        where: vi.fn(() => ({
          anyOf: vi.fn((statuses: string[]) => ({
            sortBy: vi.fn(async () =>
              [...byStatus(statuses)].sort((a, b) => a.createdAt - b.createdAt),
            ),
            filter: vi.fn((keep: (row: PendingSet) => boolean) => ({
              count: vi.fn(async () => byStatus(statuses).filter(keep).length),
              delete: vi.fn(async () => {
                const gone = byStatus(statuses).filter(keep);
                rows.splice(0, rows.length, ...rows.filter((row) => !gone.includes(row)));
                return gone.length;
              }),
              // Changes each matching row in place, as a cursor does.
              modify: vi.fn(async (change: (row: PendingSet) => void) => {
                const hit = byStatus(statuses).filter(keep);
                for (const row of hit) change(row);
                return hit.length;
              }),
            })),
          })),
        })),
        // A copy, as Dexie returns: later updates do not reach a row already read.
        get: vi.fn(async (id: string) => {
          const row = rows.find((candidate) => candidate.localId === id);
          return row ? { ...row } : undefined;
        }),
        update: vi.fn(async (id: string, patch: Partial<PendingSet>) => {
          const row = rows.find((candidate) => candidate.localId === id);
          if (row) Object.assign(row, patch);
          return row ? 1 : 0;
        }),
      },
      transaction: vi.fn(<T>(_mode: string, _scope: unknown, body: () => Promise<T>) => body()),
    };
  }

  function created(id: string) {
    return new Response(JSON.stringify({ id }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  function jsonResponse(status: number, body: unknown) {
    return new Response(JSON.stringify(body), {
      status,
      headers: { 'Content-Type': 'application/json' },
    });
  }

  function queue(): PendingSet[] {
    return [
      { ...pendingSet(), localId: 'a1', sessionId: 'session-a', userId: 'user-a', createdAt: 1 },
      { ...pendingSet(), localId: 'b1', sessionId: 'session-b', userId: 'user-b', createdAt: 2 },
      // Written before rows carried an owner: nobody may send it yet.
      { ...pendingSet(), localId: 'legacy', sessionId: 'session-a', userId: undefined, createdAt: 3 },
    ];
  }

  it("sends only the signed-in account's rows and counts only those as remaining", async () => {
    const rows = queue().filter((row) => row.localId !== 'legacy');
    mockGetDB.mockReturnValue(rowsDB(rows));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-b1'));

    const result = await flushPendingSets('user-b');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions/session-b/sets');
    expect(result).toMatchObject({ flushed: 1, failed: 0, pending: 0 });
    expect(rows.find((row) => row.localId === 'a1')?.status).toBe('pending');
  });

  it("leaves another account's rows dormant, then syncs them when it signs in again", async () => {
    const rows = queue().filter((row) => row.localId !== 'legacy');
    mockGetDB.mockReturnValue(rowsDB(rows));
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(created('srv-b1'))
      .mockResolvedValueOnce(created('srv-a1'));

    await flushPendingSets('user-b');
    expect(rows.find((row) => row.localId === 'a1')).toMatchObject({
      status: 'pending',
      attempts: 0,
      lastError: null,
    });

    const result = await flushPendingSets('user-a');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sessions/session-a/sets');
    expect(result).toMatchObject({ flushed: 1, pending: 0 });
    expect(rows.find((row) => row.localId === 'a1')).toMatchObject({
      status: 'synced',
      serverId: 'srv-a1',
    });
  });

  it('sends a legacy row and tags it with the account once the server accepts it', async () => {
    const rows = queue().filter((row) => row.localId === 'legacy');
    mockGetDB.mockReturnValue(rowsDB(rows));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-legacy'));

    const result = await flushPendingSets('user-a');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions/session-a/sets');
    expect(result).toMatchObject({ flushed: 1, failed: 0, pending: 0 });
    expect(rows[0]).toMatchObject({ status: 'synced', serverId: 'srv-legacy', userId: 'user-a' });
  });

  it.each(['pending', 'failed'] as const)(
    'puts a %s legacy row back untouched when the session is not this account (404)',
    async (status) => {
      const rows = queue()
        .filter((row) => row.localId === 'legacy')
        .map((row) => ({ ...row, status, attempts: 2, lastError: 'earlier' }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'Session not found.' }), { status: 404 }),
      );

      const result = await flushPendingSets('user-b');

      expect(result).toMatchObject({ flushed: 0, failed: 0, pending: 1 });
      expect(rows[0]).toMatchObject({ status, attempts: 2, lastError: 'earlier' });
      expect(rows[0]?.userId).toBeUndefined();
    },
  );

  it('keeps the usual failed handling for a legacy row refused with 400', async () => {
    const rows = queue().filter((row) => row.localId === 'legacy');
    mockGetDB.mockReturnValue(rowsDB(rows));
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      new Response(JSON.stringify({ error: 'Session already finished.' }), { status: 400 }),
    );

    const result = await flushPendingSets('user-a');

    expect(result).toMatchObject({ flushed: 0, failed: 1 });
    expect(rows[0]).toMatchObject({
      status: 'failed',
      attempts: 1,
      lastError: 'Session already finished.',
    });
    expect(rows[0]?.userId).toBeUndefined();
  });

  it('skips a row another flush claimed between the read and the send', async () => {
    const rows = queue().filter((row) => row.localId === 'a1');
    const db = rowsDB(rows);
    // The queue read sees it pending; by the time this flush claims it,
    // another tab's flush has marked it syncing.
    db.pendingSets.get.mockImplementation(async (id: string) => {
      const row = rows.find((candidate) => candidate.localId === id);
      return row ? { ...row, status: 'syncing' } : undefined;
    });
    mockGetDB.mockReturnValue(db);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    await flushPendingSets('user-a');

    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('skips a row that another account claimed between the read and the send (#496)', async () => {
    const rows = queue().filter((row) => row.localId === 'legacy');
    const db = rowsDB(rows);
    // The queue read sees it untagged; by the time this flush claims it, its
    // owner's session page has tagged it (`hydrateFromServerSets`).
    db.pendingSets.get.mockImplementation(async (id: string) => {
      const row = rows.find((candidate) => candidate.localId === id);
      return row ? { ...row, userId: 'user-a' } : undefined;
    });
    mockGetDB.mockReturnValue(db);
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    const result = await flushPendingSets('user-b');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(db.pendingSets.update).not.toHaveBeenCalled();
    expect(rows[0]?.status).toBe('pending');
    expect(result).toMatchObject({ flushed: 0, failed: 0 });
  });

  describe('timed claims (#496)', () => {
    const NOW = 1_800_000_000_000;

    function stuck(claimedAt: number | undefined): PendingSet[] {
      return [
        {
          ...pendingSet(),
          localId: 'a1',
          sessionId: 'session-a',
          userId: 'user-a',
          status: 'syncing',
          ...(claimedAt === undefined ? {} : { claimedAt }),
        },
      ];
    }

    beforeEach(() => {
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
    });

    it('records when it claims a row', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      let duringSend: PendingSet | undefined;
      vi.spyOn(globalThis, 'fetch').mockImplementationOnce(async () => {
        duringSend = { ...rows[0]! };
        return created('srv-a1');
      });

      await flushPendingSets('user-a');

      expect(duringSend).toMatchObject({ status: 'syncing', claimedAt: NOW });
      expect(rows[0]?.status).toBe('synced');
    });

    it('leaves a row whose claim has not expired to the flush that holds it', async () => {
      const rows = stuck(NOW - CLAIM_TTL_MS + 1);
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch');

      const result = await flushPendingSets('user-a');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ status: 'syncing', claimedAt: NOW - CLAIM_TTL_MS + 1 });
      expect(result).toMatchObject({ flushed: 0, failed: 0, pending: 0 });
    });

    it('takes over a row whose claim expired and sends it', async () => {
      const rows = stuck(NOW - CLAIM_TTL_MS);
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-a1'));

      const result = await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/sessions/session-a/sets');
      expect(rows[0]).toMatchObject({ status: 'synced', serverId: 'srv-a1' });
      // The claim ended with the send, so its time is gone too (see the
      // "releases" cases below).
      expect(rows[0]?.claimedAt).toBeUndefined();
      expect(result).toMatchObject({ flushed: 1, failed: 0, pending: 0 });
      // The take-over sends the row's key, so a send the dead tab got through
      // is answered with the set already recorded.
      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(body.clientKey).toBe('a1');
    });

    it.each([
      ['synced', () => created('srv-a1'), 'synced'],
      ['refused (fatal)', () => jsonResponse(400, { error: 'Invalid exercise.' }), 'failed'],
      ['refused (transient)', () => jsonResponse(503, { error: 'Unavailable.' }), 'pending'],
    ] as const)('releases its claim time when the row is %s (#496)', async (_label, answer, status) => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => answer());

      await flushPendingSets('user-a');

      expect(rows[0]?.status).toBe(status);
      expect(rows[0]?.claimedAt).toBeUndefined();
    });

    it('releases its claim time after a network error (#496)', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('Failed to fetch'));

      await flushPendingSets('user-a');

      expect(rows[0]).toMatchObject({ status: 'pending', attempts: 1 });
      expect(rows[0]?.claimedAt).toBeUndefined();
    });

    it('releases its claim time when a legacy row is put back on a 404 (#496)', async () => {
      const rows = stuck(NOW - CLAIM_TTL_MS).map((row) => ({ ...row, userId: undefined }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(404, { error: 'Session not found.' }));

      await flushPendingSets('user-b');

      expect(rows[0]?.status).toBe('pending');
      expect(rows[0]?.claimedAt).toBeUndefined();
    });

    it('starts a fresh clock when a released row is claimed again by an older version', async () => {
      // An older version claims by writing `syncing` alone. With the previous
      // claim time cleared, that claim reads as "no claim time" and gets a
      // full CLAIM_TTL_MS instead of being taken over at once.
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
        jsonResponse(503, { error: 'Unavailable.' }),
      );
      await flushPendingSets('user-a');
      expect(fetchMock).toHaveBeenCalledTimes(1);

      rows[0]!.status = 'syncing';
      vi.spyOn(Date, 'now').mockReturnValue(NOW + CLAIM_TTL_MS);
      await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows[0]).toMatchObject({ status: 'syncing', claimedAt: NOW + CLAIM_TTL_MS });
    });

    it('starts the clock of a syncing row that has no claim time, then takes it over', async () => {
      const rows = stuck(undefined);
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-a1'));

      await flushPendingSets('user-a');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ status: 'syncing', claimedAt: NOW });

      vi.spyOn(Date, 'now').mockReturnValue(NOW + CLAIM_TTL_MS - 1);
      await flushPendingSets('user-a');
      expect(fetchMock).not.toHaveBeenCalled();

      vi.spyOn(Date, 'now').mockReturnValue(NOW + CLAIM_TTL_MS);
      await flushPendingSets('user-a');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows[0]?.status).toBe('synced');
    });

    it('restarts the clock of a claim dated in the future instead of waiting for it', async () => {
      const rows = stuck(NOW + 24 * 60 * 60 * 1000);
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch');

      await flushPendingSets('user-a');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ status: 'syncing', claimedAt: NOW });
    });

    it("does not take over another account's expired claim", async () => {
      const rows = stuck(NOW - CLAIM_TTL_MS);
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch');

      await flushPendingSets('user-b');

      expect(fetchMock).not.toHaveBeenCalled();
      expect(rows[0]).toMatchObject({ status: 'syncing', claimedAt: NOW - CLAIM_TTL_MS });
    });

    it('puts a taken-over legacy row back as pending, not syncing, on a 404', async () => {
      const rows = stuck(NOW - CLAIM_TTL_MS).map((row) => ({ ...row, userId: undefined }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        new Response(JSON.stringify({ error: 'Session not found.' }), { status: 404 }),
      );

      const result = await flushPendingSets('user-b');

      expect(rows[0]?.status).toBe('pending');
      expect(rows[0]?.userId).toBeUndefined();
      expect(result).toMatchObject({ flushed: 0, failed: 0, pending: 1 });
    });
  });

  describe('legacy rows the server keeps refusing (#496)', () => {
    const notFound = () =>
      new Response(JSON.stringify({ error: 'Session not found.' }), { status: 404 });

    function legacyRows(): PendingSet[] {
      return queue().filter((row) => row.localId === 'legacy');
    }

    it('stops sending the row for an account after the cap, and keeps it', async () => {
      const rows = legacyRows();
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => notFound());

      for (let flush = 1; flush <= LEGACY_REFUSAL_CAP; flush += 1) {
        expect(await countRefusedLegacySets('user-b')).toBe(0);
        await flushPendingSets('user-b');
        expect(fetchMock).toHaveBeenCalledTimes(flush);
        expect(rows[0]?.refusals).toEqual({ 'user-b': flush });
      }
      const result = await flushPendingSets('user-b');

      expect(fetchMock).toHaveBeenCalledTimes(LEGACY_REFUSAL_CAP);
      expect(result).toMatchObject({ flushed: 0, failed: 0, pending: 0 });
      expect(rows).toHaveLength(1);
      expect(rows[0]).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
      expect(rows[0]?.userId).toBeUndefined();
      expect(await countRefusedLegacySets('user-b')).toBe(1);
    });

    it('counts refusals per account: the owner still sends a row refused to someone else', async () => {
      const rows = legacyRows().map((row) => ({
        ...row,
        refusals: { 'user-b': LEGACY_REFUSAL_CAP },
      }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-legacy'));

      expect(await countRefusedLegacySets('user-a')).toBe(0);
      const result = await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(result).toMatchObject({ flushed: 1, pending: 0 });
      expect(rows[0]).toMatchObject({ status: 'synced', serverId: 'srv-legacy', userId: 'user-a' });
      // Tagged now, so it is nobody's to discard.
      expect(await countRefusedLegacySets('user-b')).toBe(0);
    });

    it('keeps the counts of the other accounts when one more refusal is recorded', async () => {
      const rows = legacyRows().map((row) => ({ ...row, refusals: { 'user-b': 2 } }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockImplementation(async () => notFound());

      await flushPendingSets('user-c');

      expect(rows[0]?.refusals).toEqual({ 'user-b': 2, 'user-c': 1 });
    });

    it('does not cap a refused row that has an owner: it stays failed and counted', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => notFound());

      for (let flush = 0; flush <= LEGACY_REFUSAL_CAP; flush += 1) {
        await flushPendingSets('user-a');
      }

      expect(fetchMock).toHaveBeenCalledTimes(LEGACY_REFUSAL_CAP + 1);
      expect(rows[0]).toMatchObject({ status: 'failed', attempts: LEGACY_REFUSAL_CAP + 1 });
      expect(rows[0]?.refusals).toBeUndefined();
      expect(await countUnsyncedSets('user-a')).toBe(1);
      expect(await countRefusedLegacySets('user-a')).toBe(0);
    });

    it('discards only the rows refused to this account, on request', async () => {
      const refused = { 'user-b': LEGACY_REFUSAL_CAP, 'user-c': 1 };
      const rows: PendingSet[] = [
        { ...legacyRows()[0]!, localId: 'refused', refusals: refused },
        { ...legacyRows()[0]!, localId: 'refused-failed', status: 'failed', refusals: refused },
        // Another account's flush is sending it right now: it may be theirs.
        { ...legacyRows()[0]!, localId: 'refused-syncing', status: 'syncing', refusals: refused },
        { ...legacyRows()[0]!, localId: 'below-cap', refusals: { 'user-b': LEGACY_REFUSAL_CAP - 1 } },
        { ...legacyRows()[0]!, localId: 'never-tried' },
        ...queue().filter((row) => row.localId !== 'legacy'),
      ];
      mockGetDB.mockReturnValue(rowsDB(rows));

      expect(await countRefusedLegacySets('user-b')).toBe(2);
      expect(await countRefusedLegacySets('user-c')).toBe(0);
      expect(await discardRefusedLegacySets('user-c')).toBe(0);
      expect(rows).toHaveLength(7);

      expect(await discardRefusedLegacySets('user-b')).toBe(2);

      expect(rows.map((row) => row.localId)).toEqual([
        'refused-syncing',
        'below-cap',
        'never-tried',
        'a1',
        'b1',
      ]);
      expect(await countRefusedLegacySets('user-b')).toBe(0);
    });

    it('quiets the warning for KEEP_SNOOZE_MS when the account keeps the rows, then asks again', async () => {
      const NOW = 1_800_000_000_000;
      vi.spyOn(Date, 'now').mockReturnValue(NOW);
      const refused = { 'user-b': LEGACY_REFUSAL_CAP, 'user-c': LEGACY_REFUSAL_CAP };
      const rows: PendingSet[] = [
        { ...legacyRows()[0]!, localId: 'refused', refusals: refused },
        { ...legacyRows()[0]!, localId: 'below-cap', refusals: { 'user-b': 1 } },
      ];
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () => notFound());

      expect(await keepRefusedLegacySets('user-b')).toBe(1);

      expect(rows[0]?.keptUntil).toEqual({ 'user-b': NOW + KEEP_SNOOZE_MS });
      expect(rows[1]?.keptUntil).toBeUndefined();
      expect(await countRefusedLegacySets('user-b')).toBe(0);
      // Only this account's choice: another account is still asked.
      expect(await countRefusedLegacySets('user-c')).toBe(1);
      // Kept, not deleted, and Discard has nothing to delete while it holds.
      expect(await discardRefusedLegacySets('user-b')).toBe(0);
      expect(rows).toHaveLength(2);

      // Keeping does not send the row again: the server refused it enough.
      // Only `below-cap` goes out (and is refused a second time, still
      // below the cap).
      await flushPendingSets('user-b');
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows[0]?.refusals).toEqual(refused);
      expect(rows[1]?.refusals).toEqual({ 'user-b': 2 });

      vi.spyOn(Date, 'now').mockReturnValue(NOW + KEEP_SNOOZE_MS - 1);
      expect(await countRefusedLegacySets('user-b')).toBe(0);
      vi.spyOn(Date, 'now').mockReturnValue(NOW + KEEP_SNOOZE_MS);
      expect(await countRefusedLegacySets('user-b')).toBe(1);
    });
  });

  describe('an account switch while a request is out (#496)', () => {
    // Another tab signs in user-b while user-a's request is on the wire: the
    // request leaves with user-a's cookie checked, and lands with user-b's.
    function switchDuring(answer: () => Response) {
      return vi.spyOn(globalThis, 'fetch').mockImplementation(async () => {
        recordSignedInAccount('user-b');
        return answer();
      });
    }

    it("does not count a legacy row's refusal against the account it was sent for", async () => {
      const rows: PendingSet[] = [
        { ...queue().find((row) => row.localId === 'legacy')!, refusals: { 'user-a': 2 } },
      ];
      mockGetDB.mockReturnValue(rowsDB(rows));
      recordSignedInAccount('user-a');
      switchDuring(() => jsonResponse(404, { error: 'Session not found.' }));

      const result = await flushPendingSets('user-a');

      expect(rows[0]).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
      expect(rows[0]?.refusals).toEqual({ 'user-a': 2 });
      expect(rows[0]?.claimedAt).toBeUndefined();
      expect(await countRefusedLegacySets('user-a')).toBe(0);
      expect(result).toMatchObject({ flushed: 0, failed: 0 });
    });

    it("does not mark the account's own row failed, and sends nothing more", async () => {
      const rows = queue()
        .filter((row) => row.localId !== 'b1')
        .map((row) => ({ ...row, userId: 'user-a' }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      recordSignedInAccount('user-a');
      const fetchMock = switchDuring(() => jsonResponse(404, { error: 'Session not found.' }));

      await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows[0]).toMatchObject({ status: 'pending', attempts: 0, lastError: null });
      expect(rows[1]).toMatchObject({ status: 'pending', attempts: 0 });
    });

    it('still counts the refusal when the account did not change', async () => {
      const rows: PendingSet[] = [queue().find((row) => row.localId === 'legacy')!];
      mockGetDB.mockReturnValue(rowsDB(rows));
      recordSignedInAccount('user-a');
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(jsonResponse(404, { error: 'Session not found.' }));

      await flushPendingSets('user-a');

      expect(rows[0]?.refusals).toEqual({ 'user-a': 1 });
    });
  });

  describe('idempotent sends (#496)', () => {
    it('sends the local id as the idempotency key of the POST', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-a1'));

      await flushPendingSets('user-a');

      const body = JSON.parse(String(fetchMock.mock.calls[0]?.[1]?.body));
      expect(body.clientKey).toBe('a1');
    });

    it('applies a newer local edit to the set the server already holds under the key', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse(409, { error: 'Another set was already recorded.', existingId: 'srv/old' }),
        )
        .mockResolvedValueOnce(jsonResponse(200, { id: 'srv/old', gymEquipmentId: null }));

      const result = await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sets/srv%2Fold');
      expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'PATCH' });
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).toEqual({
        weight: 82.5,
        reps: 7,
        rir: 2,
      });
      expect(rows[0]).toMatchObject({ status: 'synced', serverId: 'srv/old' });
      // The set was not created by this send: its equipment is not reported
      // as dropped.
      expect(result).toMatchObject({ flushed: 1, failed: 0, droppedEquipment: [] });
    });

    it('keeps the id the server named when that PATCH is refused, so a retry patches it', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(409, { error: 'Conflict.', existingId: 'srv-old' }))
        .mockResolvedValueOnce(jsonResponse(503, { error: 'Unavailable.' }));

      await flushPendingSets('user-a');

      expect(rows[0]).toMatchObject({ status: 'pending', serverId: 'srv-old', attempts: 1 });
    });

    it('treats the row as synced when the session was finished meanwhile (#628)', async () => {
      // A dead tab's POST was recorded, the queued row was edited, and the
      // session was finished before the takeover: the set is saved, but the
      // live queue never amends a finished session, so the edit is refused.
      // The server holds exactly one set for the row: it is synced to that
      // set, with the values the server kept, and never posted again.
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse(409, {
            error: 'Conflict.',
            existingId: 'srv-old',
            existing: { id: 'srv-old', weight: 80, reps: 6, rir: null },
          }),
        )
        .mockResolvedValueOnce(jsonResponse(400, { error: 'Session already finished.' }));

      const first = await flushPendingSets('user-a');

      expect(first).toMatchObject({ flushed: 1, failed: 0, pending: 0, droppedEquipment: [] });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sets/srv-old');
      expect(fetchMock.mock.calls[1]?.[1]).toMatchObject({ method: 'PATCH' });
      expect(JSON.parse(String(fetchMock.mock.calls[1]?.[1]?.body))).not.toHaveProperty('amend');
      expect(rows[0]).toMatchObject({
        status: 'synced',
        serverId: 'srv-old',
        weight: 80,
        reps: 6,
        rir: null,
        lastError: 'Session already finished.',
      });
      expect(rows[0]?.syncedAt).toEqual(expect.any(Number));
      expect(rows[0]?.claimedAt).toBeUndefined();

      // Nothing is left to send: a later flush sends nothing.
      fetchMock.mockReset();
      const second = await flushPendingSets('user-a');
      expect(fetchMock).not.toHaveBeenCalled();
      expect(second).toMatchObject({ flushed: 0, failed: 0, pending: 0 });
    });

    it('reads the stored set back from its session when the 409 did not carry it (#496)', async () => {
      // An older server names the set but not its values: the row is synced
      // to it, with the values read back from the session, not the refused
      // local ones.
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(409, { error: 'Conflict.', existingId: 'srv/old' }))
        .mockResolvedValueOnce(jsonResponse(400, { error: 'Session already finished.' }))
        .mockResolvedValueOnce(
          jsonResponse(200, {
            id: rows[0]!.sessionId,
            sets: [
              { id: 'srv-other', weight: 100, reps: 1, rir: 0 },
              { id: 'srv/old', weight: 80, reps: 6, rir: null },
            ],
          }),
        );

      const result = await flushPendingSets('user-a');

      expect(result).toMatchObject({ flushed: 1, failed: 0, pending: 0 });
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect(fetchMock.mock.calls[2]?.[0]).toBe(
        `/api/sessions/${encodeURIComponent(rows[0]!.sessionId)}`,
      );
      expect(rows[0]).toMatchObject({
        status: 'synced',
        serverId: 'srv/old',
        weight: 80,
        reps: 6,
        rir: null,
        lastError: 'Session already finished.',
      });
    });

    it('keeps the local values, reported as refused, when the stored set cannot be read back', async () => {
      // Neither the 409 nor the session read gives the stored values: the
      // row is still synced to the set rather than left failed for ever, and
      // its lastError reports the edit as not applied.
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(409, { error: 'Conflict.', existingId: 'srv-old' }))
        .mockResolvedValueOnce(jsonResponse(400, { error: 'Session already finished.' }))
        .mockResolvedValueOnce(jsonResponse(404, { error: 'Session not found.' }));

      const result = await flushPendingSets('user-a');

      expect(result).toMatchObject({ flushed: 1, failed: 0 });
      expect(rows[0]).toMatchObject({
        status: 'synced',
        serverId: 'srv-old',
        weight: 82.5,
        reps: 7,
        lastError: 'Session already finished.',
      });
      expect(pendingSetUpdateState(rows[0])).toBe('refused');
    });

    it('keeps the local values when the session read omits the set or its values', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(jsonResponse(409, { error: 'Conflict.', existingId: 'srv-old' }))
        .mockResolvedValueOnce(jsonResponse(400, { error: 'Session already finished.' }))
        .mockResolvedValueOnce(
          jsonResponse(200, { sets: [{ id: 'srv-old', weight: '80', reps: 6, rir: null }] }),
        );

      await flushPendingSets('user-a');

      expect(rows[0]).toMatchObject({ status: 'synced', weight: 82.5, reps: 7 });
    });

    it('keeps a local edit made while that refused PATCH was out, pending on the set', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch')
        .mockResolvedValueOnce(
          jsonResponse(409, {
            error: 'Conflict.',
            existingId: 'srv-old',
            existing: { id: 'srv-old', weight: 80, reps: 6, rir: null },
          }),
        )
        .mockImplementationOnce(async () => {
          // The user edits the row in the live table while the PATCH is out.
          Object.assign(rows[0]!, { weight: 90, reps: 5 });
          return jsonResponse(400, { error: 'Session already finished.' });
        });

      const result = await flushPendingSets('user-a');

      expect(result).toMatchObject({ flushed: 0, failed: 0, pending: 1 });
      expect(rows[0]).toMatchObject({
        status: 'pending',
        serverId: 'srv-old',
        weight: 90,
        reps: 5,
        lastError: null,
      });
      expect(rows[0]?.claimedAt).toBeUndefined();
    });

    it('still marks a row failed when the PATCH of a set it already held is refused', async () => {
      // Not a 409 takeover: an edit of a synced set after the session was
      // finished keeps the usual failed handling, so the live table can undo
      // the edit and tell the user (components/session/session-runner.tsx).
      const rows = queue()
        .filter((row) => row.localId === 'a1')
        .map((row) => ({ ...row, serverId: 'srv-a1' }));
      mockGetDB.mockReturnValue(rowsDB(rows));
      vi.spyOn(globalThis, 'fetch').mockResolvedValue(
        jsonResponse(400, { error: 'Session already finished.' }),
      );

      const result = await flushPendingSets('user-a');

      expect(result).toMatchObject({ flushed: 0, failed: 1 });
      expect(rows[0]).toMatchObject({
        status: 'failed',
        serverId: 'srv-a1',
        lastError: 'Session already finished.',
      });
    });

    it('handles a 409 that names no set as a transient refusal', async () => {
      const rows = queue().filter((row) => row.localId === 'a1');
      mockGetDB.mockReturnValue(rowsDB(rows));
      const fetchMock = vi
        .spyOn(globalThis, 'fetch')
        .mockResolvedValue(jsonResponse(409, { error: 'Conflict.' }));

      await flushPendingSets('user-a');

      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(rows[0]).toMatchObject({
        status: 'pending',
        serverId: null,
        attempts: 1,
        lastError: 'Conflict.',
      });
    });
  });

  it('sends nothing once another tab signed in a different account or logged out', async () => {
    const rows = queue().filter((row) => row.localId === 'a1');
    mockGetDB.mockReturnValue(rowsDB(rows));
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(created('srv-a1'));

    recordSignedInAccount('user-b');
    await flushPendingSets('user-a');
    recordSignedInAccount(null);
    expect(window.localStorage.getItem('gymcoach-signed-in-account')).toBe(NO_ACCOUNT);
    await flushPendingSets('user-a');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(rows[0]?.status).toBe('pending');

    recordSignedInAccount('user-a');
    await flushPendingSets('user-a');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("waits for another account's flush to finish before starting", async () => {
    const rows = queue().filter((row) => row.localId !== 'legacy');
    mockGetDB.mockReturnValue(rowsDB(rows));
    let releaseA!: (res: Response) => void;
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            releaseA = resolve;
          }),
      )
      .mockResolvedValueOnce(created('srv-b1'));

    const flushA = flushPendingSets('user-a');
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
    const flushB = flushPendingSets('user-b');
    // B's flush must not start while A's request is still open.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(fetchMock).toHaveBeenCalledTimes(1);

    releaseA(created('srv-a1'));
    await flushA;
    await flushB;
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/sessions/session-b/sets');
  });

  it('binds nothing without a signed-in account', () => {
    const add = vi.spyOn(window, 'addEventListener');
    const fetchMock = vi.spyOn(globalThis, 'fetch');

    const cleanup = bindAutoSync(null);
    cleanup();

    expect(add).not.toHaveBeenCalledWith('online', expect.anything());
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("counts only the signed-in account's unsynced rows for the badge", async () => {
    const rows: PendingSet[] = [
      ...queue(),
      { ...pendingSet(), localId: 'a2', userId: 'user-a', status: 'syncing' },
      { ...pendingSet(), localId: 'a3', userId: 'user-a', status: 'failed' },
      { ...pendingSet(), localId: 'a4', userId: 'user-a', status: 'synced' },
    ];
    mockGetDB.mockReturnValue(rowsDB(rows));

    expect(await countUnsyncedSets('user-a')).toBe(3);
    expect(await countUnsyncedSets('user-b')).toBe(1);
    expect(await countUnsyncedSets('user-c')).toBe(0);
  });
});
