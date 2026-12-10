// ============================================================
// Sync queue: flush the pending sets to the API
// ============================================================
// Strategy:
// 1. When a set is validated locally, we write it to IndexedDB
//    (status='pending') and trigger a flush.
// 2. flushPendingSets() takes each pending one in order, attempts the POST
//    and marks it according to the result.
// 3. On app startup + on the 'online' event, we call flushPendingSets().
// 4. No aggressive retry: we wait for the next trigger (online, validation,
//    startup). If you cut the wifi in the middle, the app will retry when
//    the network comes back. No background timer, to save battery.
// 5. Every flush runs for one account (issue #490): it sends that account's
//    rows and never another account's, and stops as soon as another tab
//    records a different signed-in account (lib/signed-in-account.ts). Rows
//    without a `userId` (written before the field existed) are sent too, and
//    the server decides: a 2xx proves the session is the cookie user's, so the
//    row is tagged with that user; a 404 means another account's session, so
//    the row is put back for its owner, still untagged and not failed. The
//    refusal is counted per account: after LEGACY_REFUSAL_CAP of them that
//    account stops sending the row and is asked what to do with it (issue
//    #496), since a row whose session was deleted would be refused for ever.
// 6. A claim expires (issue #496): a row left `syncing` by a tab that died
//    mid-send is taken over once its claim is older than CLAIM_TTL_MS. The
//    dead tab's request may still have reached the server, so every POST
//    carries the row's local id as an idempotency key: the server answers a
//    replay with the set it already recorded (lib/set-idempotency.ts).

import { getDB, type PendingSet } from '@/lib/indexeddb';
import { isSignedInAccount } from '@/lib/signed-in-account';

export type PendingSetUpdateState = 'missing' | 'failed' | 'refused' | 'synced' | 'queued';

// 'refused': the set is saved on the server, but the values last sent for it
// were refused there (a synced row that keeps an error, see the 409 branch of
// doFlush, issue #628). The row holds what the server kept, so an edit that
// ended here must be reported as not applied, not as saved.
export function pendingSetUpdateState(set: PendingSet | undefined): PendingSetUpdateState {
  if (!set) return 'missing';
  if (set.status === 'failed') return 'failed';
  if (set.status === 'synced') return set.lastError ? 'refused' : 'synced';
  return 'queued';
}

export interface FlushResult {
  flushed: number;
  failed: number;
  pending: number;
  // Sets the server recorded WITHOUT the equipment reference that was sent
  // (issue #326): the item was deleted, unlinked, belongs to another gym or
  // another user. The set itself is saved; only the decoration was dropped.
  droppedEquipment: DroppedEquipment[];
}

export interface DroppedEquipment {
  localId: string;
  sessionId: string;
  gymEquipmentId: string;
}

type DroppedEquipmentListener = (dropped: DroppedEquipment[]) => void;

const droppedEquipmentListeners = new Set<DroppedEquipmentListener>();

// Subscribe to equipment references the server dropped while flushing. The
// flush runs in the background (queueSet does not await it), so the session
// UI cannot read the result directly; it listens here instead. Returns the
// unsubscribe function.
export function onEquipmentDropped(listener: DroppedEquipmentListener): () => void {
  droppedEquipmentListeners.add(listener);
  return () => {
    droppedEquipmentListeners.delete(listener);
  };
}

// How long a claim on a row holds (issue #496). A claim is released by the
// flush that took it as soon as the server answers, so only a flush that died
// in between (tab closed, page reloaded, browser killed) leaves one behind.
// Taking a row over while its request is still open would send the set twice,
// so the delay has to outlast the slowest send: one claim covers at most two
// requests (the POST and its retry without equipment), neither has a timeout
// of its own, and browsers give up on a silent server after about five
// minutes each. Fifteen minutes clears that with a margin, and waiting costs
// little: the set stays counted as unsynced in the badge until then.
export const CLAIM_TTL_MS = 15 * 60 * 1000;

// How many 404s one account collects on an untagged legacy row before it
// stops sending it (issue #496). A 404 there is the server saying "not your
// session", which does not change on a retry; three leaves room for a stray
// 404 from something in front of the app without sending a dead row on every
// flush for ever.
export const LEGACY_REFUSAL_CAP = 3;

// An untagged legacy row the server refused `userId` often enough: this
// account no longer sends it, and decides whether to discard it.
function refusedFor(row: PendingSet, userId: string): boolean {
  return row.userId === undefined && (row.refusals?.[userId] ?? 0) >= LEGACY_REFUSAL_CAP;
}

// A row `userId` may send: its own, or an untagged legacy one whose owner only
// the server can tell (see `PendingSet.userId`), until the server refused it
// to this account too often.
function sendableBy(row: PendingSet, userId: string): boolean {
  if (row.userId === undefined) return !refusedFor(row, userId);
  return row.userId === userId;
}

// Rows a flush for `userId` looks at, oldest first: the queued ones, and the
// `syncing` ones, which `claimRow` takes over only when their claim expired.
async function flushCandidatesOf(userId: string): Promise<PendingSet[]> {
  const rows = await getDB()
    .pendingSets.where('status')
    .anyOf(['pending', 'failed', 'syncing'])
    .sortBy('createdAt');
  return rows.filter((row) => sendableBy(row, userId));
}

// Marks a row `syncing` for this flush and returns it as claimed, or null to
// skip it: the row is gone, belongs to another account, or is held by a claim
// that has not expired (another tab's flush is sending it). Read and write
// share one `rw` transaction, which IndexedDB runs one at a time per store, so
// two flushes, in this tab or another, never send the same row.
//
// A `syncing` row is taken over once its claim is older than CLAIM_TTL_MS. One
// without a claim time was claimed by a version that did not record it, maybe
// a moment ago by a tab still running that version: its clock starts now, and
// a later flush takes it over. Same for a claim time in the future (the device
// clock was set back), which would otherwise hold the row for as long as the
// clock was moved.
async function claimRow(localId: string, userId: string): Promise<PendingSet | null> {
  const db = getDB();
  return db.transaction('rw', db.pendingSets, async () => {
    const row = await db.pendingSets.get(localId);
    if (!row || !sendableBy(row, userId)) return null;
    const now = Date.now();
    if (row.status === 'syncing') {
      const age = row.claimedAt === undefined ? -1 : now - row.claimedAt;
      if (age < 0) {
        await db.pendingSets.update(localId, { claimedAt: now });
        return null;
      }
      if (age < CLAIM_TTL_MS) return null;
    } else if (row.status !== 'pending' && row.status !== 'failed') {
      return null;
    }
    await db.pendingSets.update(localId, { status: 'syncing', claimedAt: now });
    // Whether the dead flush had found it `pending` or `failed` is lost; it
    // was never answered, so it is handled as `pending`.
    return row.status === 'syncing' ? { ...row, status: 'pending' } : row;
  });
}

// Number of `userId`'s sets not yet confirmed by the server, for the offline
// badge. Counts `syncing` too, unlike the flush, since those are still unsaved.
// Untagged legacy rows are not counted for anyone: their owner is unknown
// until a flush hears back from the server, which tags them.
export async function countUnsyncedSets(userId: string): Promise<number> {
  return getDB()
    .pendingSets.where('status')
    .anyOf(['pending', 'syncing', 'failed'])
    .filter((row) => row.userId === userId)
    .count();
}

// Untagged legacy rows this account stopped sending, see `refusedFor`. Only
// rows at rest: one another account's flush is sending right now may turn out
// to be theirs.
// Rows the account chose to keep are left out until the choice expires (see
// KEEP_SNOOZE_MS).
function refusedLegacyRowsOf(userId: string) {
  const now = Date.now();
  return getDB()
    .pendingSets.where('status')
    .anyOf(['pending', 'failed'])
    .filter((row) => refusedFor(row, userId) && !keptBy(row, userId, now));
}

// How long "Keep" quiets the warning about the rows it was shown for (issue
// #496). The rows are still not sent by this account (the server already
// refused them LEGACY_REFUSAL_CAP times, and nothing on this device can make
// it change its mind), but the warning no longer sits in the header for good:
// it comes back a week later, in case the user changed their mind. Rows
// refused after the choice are not covered and are shown at once.
export const KEEP_SNOOZE_MS = 7 * 24 * 60 * 60 * 1000;

function keptBy(row: PendingSet, userId: string, now: number): boolean {
  return (row.keptUntil?.[userId] ?? 0) > now;
}

// Number of sets waiting for `userId` to decide (issue #496), for the notice
// next to the offline badge.
export async function countRefusedLegacySets(userId: string): Promise<number> {
  return refusedLegacyRowsOf(userId).count();
}

// Deletes the sets `countRefusedLegacySets` counts, on the user's explicit
// request, and returns how many. Nothing else ever deletes an unsynced row.
export async function discardRefusedLegacySets(userId: string): Promise<number> {
  return refusedLegacyRowsOf(userId).delete();
}

// The user chose to keep the sets `countRefusedLegacySets` counts: they stay
// on the device, untouched for every other account, and leave the count for
// KEEP_SNOOZE_MS. Returns how many.
export async function keepRefusedLegacySets(userId: string): Promise<number> {
  const until = Date.now() + KEEP_SNOOZE_MS;
  return refusedLegacyRowsOf(userId).modify((row) => {
    row.keptUntil = { ...row.keptUntil, [userId]: until };
  });
}

// Every write that ends a claim (the row leaves `syncing`) also clears its
// claim time (issue #496). A stale one left behind would let a flush still on
// an older version, which claims without recording a time, have its claim
// taken over at once by this version, as if it were long expired.
const RELEASED = { claimedAt: undefined };

// The strength values of a set as the server stored it, read from the `existing`
// row of a 409 (issue #628). Null when that answer did not carry them.
interface StoredStrengthValues {
  weight: number;
  reps: number;
  rir: number | null;
}

function storedStrengthValues(existing: unknown): StoredStrengthValues | null {
  if (typeof existing !== 'object' || existing === null) return null;
  const { weight, reps, rir } = existing as Record<string, unknown>;
  if (typeof weight !== 'number' || typeof reps !== 'number') return null;
  if (rir !== null && typeof rir !== 'number') return null;
  return { weight, reps, rir };
}

// The stored values of one set, read back from its session (issue #496): the
// fallback when a 409 named the set without carrying it (a server older than
// #634, or a body that did not parse). Null when that read fails too.
async function fetchStoredStrengthValues(
  sessionId: string,
  setId: string,
): Promise<StoredStrengthValues | null> {
  try {
    const res = await fetch(`/api/sessions/${encodeURIComponent(sessionId)}`);
    if (!res.ok) return null;
    const session = (await res.json().catch(() => null)) as { sets?: unknown } | null;
    if (!Array.isArray(session?.sets)) return null;
    const stored = session.sets.find(
      (set: unknown) =>
        typeof set === 'object' && set !== null && (set as { id?: unknown }).id === setId,
    );
    return storedStrengthValues(stored);
  } catch {
    return null;
  }
}

let inFlight: { userId: string; run: Promise<FlushResult> } | null = null;

export async function flushPendingSets(userId: string): Promise<FlushResult> {
  // Re-entrancy: if a flush for the same account is already running, we
  // return its promise. One for another account (a sign-out and sign-in in
  // the same tab) is waited for first, so two accounts never flush at once.
  while (inFlight) {
    if (inFlight.userId === userId) return inFlight.run;
    await inFlight.run.catch(() => undefined);
  }
  const run = doFlush(userId);
  inFlight = { userId, run };
  try {
    return await run;
  } finally {
    if (inFlight?.run === run) inFlight = null;
  }
}

async function doFlush(userId: string): Promise<FlushResult> {
  const db = getDB();
  const pending = await flushCandidatesOf(userId);

  let flushed = 0;
  let failed = 0;
  const droppedEquipment: DroppedEquipment[] = [];

  for (const queued of pending) {
    if (!navigator.onLine) {
      // No point trying if we know we are offline.
      break;
    }
    // Another tab signed in a different account (or logged out): this tab's
    // cookie now belongs to someone else, so stop before sending anything.
    if (!isSignedInAccount(userId)) break;
    const item = await claimRow(queued.localId, userId);
    if (!item) continue;
    const legacy = item.userId === undefined;
    // A 2xx proves the session is the cookie user's (the routes scope by
    // user), so an untagged row becomes this account's.
    const owner = legacy ? { userId } : {};

    try {
      // The server id the row had when it was claimed, to tell whether a
      // newer local edit replaced it meanwhile (see the PATCH branch below).
      const claimedServerId = item.serverId;
      let existingServerId = claimedServerId;
      let updatesExistingSet = existingServerId != null;
      const sentPatch = { weight: item.weight, reps: item.reps, rir: item.rir };
      let res: Response;
      let sentEquipmentId: string | null = null;
      // Set once a 409 named the set this row already recorded: the values
      // the server holds for it, when the answer carried them.
      let keptBy409: StoredStrengthValues | null | undefined;
      const patch = (serverId: string) =>
        fetch(`/api/sets/${encodeURIComponent(serverId)}`, {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(sentPatch),
        });

      if (existingServerId != null) {
        res = await patch(existingServerId);
      } else {
        const payload = {
          exerciseId: item.exerciseId,
          gymEquipmentId: item.gymEquipmentId ?? null,
          setNumber: item.setNumber,
          weight: item.weight,
          reps: item.reps,
          rir: item.rir,
          durationSec: item.durationSec ?? null,
          distanceM: item.distanceM ?? null,
          speedKmh: item.speedKmh ?? null,
          inclinePct: item.inclinePct ?? null,
          resistanceLevel: item.resistanceLevel ?? null,
          notes: item.notes,
          isWarmup: item.isWarmup,
          isDropSet: item.isDropSet,
          block: item.block ?? null,
          // Idempotency key (issue #496): a send this flush took over from a
          // tab that died mid-request may already be recorded. The server
          // answers a replay with the set it holds instead of a second one.
          clientKey: item.localId,
        };
        const post = (gymEquipmentId: string | null) =>
          fetch(`/api/sessions/${item.sessionId}/sets`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ ...payload, gymEquipmentId }),
          });

        sentEquipmentId = payload.gymEquipmentId;
        res = await post(sentEquipmentId);
        // Equipment is optional metadata. If a server version rejects a stale
        // reference with 400, retry once without it so the actual queued set is
        // never stranded by an inventory decoration.
        if (res.status === 400 && sentEquipmentId) {
          res = await post(null);
        }
        // The server already holds a set under this key, recorded by an
        // earlier send of this row, with other values: the row was edited
        // since (the only fields a queued row can change are the ones a PATCH
        // sends). Apply the edit to that set rather than recording another.
        if (res.status === 409) {
          const conflict = (await res
            .clone()
            .json()
            .catch(() => null)) as { existingId?: unknown; existing?: unknown } | null;
          if (typeof conflict?.existingId === 'string') {
            existingServerId = conflict.existingId;
            updatesExistingSet = true;
            keptBy409 = storedStrengthValues(conflict.existing);
            res = await patch(existingServerId);
          }
        }
      }

      // Another tab switched this browser to another account (or logged out)
      // while the request was out, so it went with that account's cookie and
      // its refusal says nothing about this account's rows: put the row back
      // as it was, uncounted, and stop sending (issue #496). Checked here too
      // because the check before the claim cannot see a switch that lands
      // during the request.
      if (!res.ok && !isSignedInAccount(userId)) {
        await db.pendingSets.update(item.localId, { status: item.status, ...RELEASED });
        break;
      }

      if (legacy && res.status === 404) {
        // Not this account's session (or set): put the row back untagged and
        // not failed, so its owner can still send it, and count the refusal
        // for this account only (see LEGACY_REFUSAL_CAP).
        await db.pendingSets.update(item.localId, {
          status: item.status,
          refusals: { ...item.refusals, [userId]: (item.refusals?.[userId] ?? 0) + 1 },
          ...RELEASED,
        });
        continue;
      }

      if (res.status === 400 && keptBy409 !== undefined) {
        // The set is recorded (the 409 named it), but the PATCH carrying this
        // row's newer values was refused for good: in practice the session
        // was finished meanwhile, and the queue never amends a finished
        // session (issue #628). Posting again would be answered 409 again and
        // retrying the PATCH 400 again, so the row would stay failed, counted
        // as unsaved for ever, and invite the user to log the set a second
        // time. It is synced instead: the server holds exactly one set for
        // it. Its local values become the server's when the 409 carried them,
        // so the row shows what was saved; the refused edit is the one thing
        // not applied, as for any edit sent after the session was finished,
        // and the history editor can still make it.
        // Any 400 here is handled so, not only a finished session: whatever
        // the reason, the server holds the set and refuses these values, and
        // a retry cannot change that. The refusal stays in `lastError`, which
        // pendingSetUpdateState reports as 'refused', so an edit that ended
        // here is shown to the user as not applied.
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        const refusal = data?.error ?? `HTTP ${res.status}`;
        // A 409 without a readable stored set (issue #496): read the set back
        // from its session, so the row does not keep the refused values as if
        // they were saved. If that read fails too, the row keeps its local
        // values; `lastError` still reports the edit as not applied.
        const kept =
          keptBy409 ??
          (existingServerId != null
            ? await fetchStoredStrengthValues(item.sessionId, existingServerId)
            : null);
        // Same check as the PATCH success below: a local edit that landed
        // while the requests were out is kept, pending, for the next flush
        // (which patches the named set), rather than overwritten.
        const settled = await db.transaction('rw', db.pendingSets, async () => {
          const latest = await db.pendingSets.get(item.localId);
          const stillCurrent =
            latest != null &&
            latest.serverId === claimedServerId &&
            latest.weight === sentPatch.weight &&
            latest.reps === sentPatch.reps &&
            latest.rir === sentPatch.rir;
          await db.pendingSets.update(
            item.localId,
            stillCurrent
              ? {
                  status: 'synced',
                  serverId: existingServerId,
                  syncedAt: Date.now(),
                  lastError: refusal,
                  ...(kept ?? {}),
                  ...owner,
                  ...RELEASED,
                }
              : {
                  status: 'pending',
                  serverId: existingServerId,
                  lastError: null,
                  ...owner,
                  ...RELEASED,
                },
          );
          return stillCurrent;
        });
        if (settled) flushed += 1;
        continue;
      }

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { error?: string } | null;
        // If the session is closed or the exercise invalid, retrying is
        // pointless: we mark it failed so we do not loop. The user can manually
        // purge the queue later if needed.
        const fatal = res.status === 400 || res.status === 404;
        await db.pendingSets.update(item.localId, {
          status: fatal ? 'failed' : 'pending',
          attempts: (item.attempts ?? 0) + 1,
          lastError: data?.error ?? `HTTP ${res.status}`,
          // A set the server named on a 409 exists: keep its id, so a retry
          // patches it rather than posting the set again.
          ...(existingServerId !== claimedServerId ? { serverId: existingServerId } : {}),
          ...RELEASED,
        });
        failed += 1;
        continue;
      }

      const saved = (await res.json()) as { id: string; gymEquipmentId?: string | null };
      // Equipment metadata only applies when creating a new set. Editing an
      // existing row preserves the equipment reference already stored server-side.
      const equipmentDropped =
        !updatesExistingSet && sentEquipmentId !== null && !saved.gymEquipmentId;

      if (updatesExistingSet) {
        // A newer local edit may land while this PATCH is in flight. Compare
        // the current row and update its status inside one IndexedDB write
        // transaction so another edit cannot slip between the check and the
        // status write. Newer values stay pending for the next flush.
        await db.transaction('rw', db.pendingSets, async () => {
          const latest = await db.pendingSets.get(item.localId);
          const patchStillCurrent =
            latest != null &&
            latest.serverId === claimedServerId &&
            latest.weight === sentPatch.weight &&
            latest.reps === sentPatch.reps &&
            latest.rir === sentPatch.rir;
          await db.pendingSets.update(
            item.localId,
            patchStillCurrent
              ? {
                  status: 'synced',
                  serverId: saved.id,
                  syncedAt: Date.now(),
                  lastError: null,
                  ...owner,
                  ...RELEASED,
                }
              : { status: 'pending', serverId: saved.id, lastError: null, ...owner, ...RELEASED },
          );
        });
      } else {
        await db.pendingSets.update(item.localId, {
          status: 'synced',
          serverId: saved.id,
          syncedAt: Date.now(),
          lastError: null,
          ...owner,
          ...RELEASED,
          // Written before the broadcast below, so a listener that drains
          // immediately still finds the record it is being told about.
          ...(equipmentDropped
            ? { gymEquipmentId: null, equipmentDroppedNotice: sentEquipmentId }
            : {}),
        });
      }
      if (equipmentDropped && sentEquipmentId !== null) {
        droppedEquipment.push({
          localId: item.localId,
          sessionId: item.sessionId,
          gymEquipmentId: sentEquipmentId,
        });
      }
      flushed += 1;
    } catch (err) {
      // Network error (offline, timeout): we keep 'pending' to retry later.
      await db.pendingSets.update(item.localId, {
        status: 'pending',
        attempts: (item.attempts ?? 0) + 1,
        lastError: err instanceof Error ? err.message : 'network',
        ...RELEASED,
      });
      failed += 1;
    }
  }

  // Still queued for this account. A row another flush holds is not counted,
  // as before: it is that flush's to report.
  const remaining = (await flushCandidatesOf(userId)).filter(
    (row) => row.status !== 'syncing',
  ).length;
  if (droppedEquipment.length > 0) {
    for (const listener of droppedEquipmentListeners) {
      listener(droppedEquipment);
    }
  }
  return { flushed, failed, pending: remaining, droppedEquipment };
}

// Helper: adds a set to the queue (status pending) and triggers a flush.
export async function queueSet(
  set: Omit<
    PendingSet,
    'userId' | 'createdAt' | 'status' | 'serverId' | 'syncedAt' | 'attempts' | 'lastError'
  > & { userId: string },
): Promise<PendingSet> {
  const db = getDB();
  const record: PendingSet = {
    ...set,
    createdAt: Date.now(),
    status: 'pending',
    serverId: null,
    syncedAt: null,
    attempts: 0,
    lastError: null,
  };
  await db.pendingSets.add(record);
  // Kick off the flush in the background (not awaited so as not to block the UI).
  void flushPendingSets(set.userId);
  return record;
}

// Returns the equipment drops recorded for `sessionId` that nobody has shown
// yet, and clears them so they are shown exactly once (issue #337).
//
// This is the single consumer of a drop. `onEquipmentDropped` stays a *signal*
// that something changed rather than the payload itself, because a flush can
// finish while no SessionRunner is mounted (log a set offline, close the app,
// reopen on the dashboard) and a broadcast with no listener was lost. Draining
// on mount picks up exactly those, and draining on the signal covers the live
// in-session case, with the clear making the two paths idempotent rather than
// double-reporting.
//
// It also removes the ordering dependency in `SessionRunner`, where
// `bindAutoSync()` runs just before `onEquipmentDropped` registers and was only
// safe because `flushPendingSets` happens to suspend at its first `await`.
//
// Read and clear happen in one `rw` transaction, and each row is claimed by the
// cursor that nulls it, so "exactly once" holds against a concurrent drain
// rather than only against a sequential one. Two drains do overlap in practice:
// `reactStrictMode` fires the mount effect twice in development, and in
// production a broadcast can land while the mount drain is mid-await. Whichever
// transaction runs second sees the field already null and returns nothing.
export async function drainDroppedEquipment(sessionId: string): Promise<DroppedEquipment[]> {
  const db = getDB();
  return db.transaction('rw', db.pendingSets, async () => {
    const notices: DroppedEquipment[] = [];
    // `modify` reads and writes each row through one cursor, so the row is read
    // out and nulled without a window in between. It writes the whole record
    // where the previous version patched one key, which is safe only because
    // the value it writes back is the one this transaction just read: an
    // `update()` from the flush path runs in its own `rw` transaction on the
    // same store, and those cannot interleave with this one.
    await db.pendingSets
      .where('sessionId')
      .equals(sessionId)
      .modify((row) => {
        if (row.equipmentDroppedNotice == null) return;
        notices.push({
          localId: row.localId,
          sessionId: row.sessionId,
          gymEquipmentId: row.equipmentDroppedNotice,
        });
        row.equipmentDroppedNotice = null;
      });
    return notices;
  });
}

// Deletes synced sets older than `maxAgeMs` to keep Dexie lightweight.
export async function pruneSyncedSets(maxAgeMs = 7 * 24 * 60 * 60 * 1000): Promise<number> {
  const db = getDB();
  const cutoff = Date.now() - maxAgeMs;
  return db.pendingSets
    .where('status')
    .equals('synced')
    .and((s) => (s.syncedAt ?? 0) < cutoff)
    .delete();
}

// Deletes every synced set on logout (#357), so the next user of the device
// does not inherit them. Synced rows are copies of server data, so nothing is
// lost; pending, syncing and failed rows are unsynced work and are kept, out
// of sight of any other account until their own user signs in again (#490).
// Best-effort: never throws, so it cannot block a logout.
export async function deleteSyncedSets(): Promise<void> {
  try {
    await getDB().pendingSets.where('status').equals('synced').delete();
  } catch {
    // IndexedDB unavailable (private mode, blocked storage): nothing to clear.
  }
}

// Hook event listener to start/stop the auto-sync on online/offline, for the
// account this page was rendered for. Without one (no session) there is
// nothing to send. Each flush checks that this account is still the one the
// browser is signed in to, so a tab left open after another tab switched
// accounts sends nothing (lib/signed-in-account.ts).
export function bindAutoSync(userId: string | null): () => void {
  if (typeof window === 'undefined' || !userId) return () => {};
  const onOnline = () => {
    void flushPendingSets(userId);
  };
  window.addEventListener('online', onOnline);
  // First flush on mount: sets left from an earlier visit, including this
  // account's rows queued before another account used the device.
  if (navigator.onLine) {
    void flushPendingSets(userId);
  }
  return () => window.removeEventListener('online', onOnline);
}
