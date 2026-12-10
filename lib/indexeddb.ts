// ============================================================
// Dexie: IndexedDB for the offline queue
// ============================================================
// A single table for the MVP: the sets waiting to sync.
// The other data (programs, exercises, sessions GET) is handled
// by the service worker (HTTP cache), no need for IndexedDB.
//
// IMPORTANT: this module must NEVER be imported server-side.
// The Dexie instance is only created client-side. Components
// must check `typeof window !== 'undefined'` or use
// dexie-react-hooks (which already does it).

import Dexie, { type Table } from 'dexie';

export type PendingSetStatus = 'pending' | 'syncing' | 'synced' | 'failed';

export interface PendingSet {
  // Local identifier (client cuid) used as the primary key and for the
  // optimistic display before server confirmation.
  localId: string;

  // Reference to the current session. When the sync succeeds, the server set
  // is created under this sessionId.
  sessionId: string;

  // Account that logged the set (issue #490). The sync and the offline badge
  // only see the signed-in user's rows, so a shared device never shows or sends
  // another account's queue; that account's unsynced rows wait until it signs
  // in again. Optional because rows written before the field have none: any
  // account's flush may send such a row and the server decides (a 2xx tags it
  // with that account, a 404 leaves it for its owner, see lib/sync.ts), and
  // the SessionRunner of its own session claims it (`hydrateFromServerSets`).
  userId?: string;

  exerciseId: string;
  // Concrete physical machine/equipment selected for this set. Optional keeps
  // IndexedDB rows written before equipment selection backward-compatible.
  gymEquipmentId?: string | null;
  setNumber: number;
  weight: number;
  reps: number;
  rir: number | null;
  // Cardio sets (issue #133): duration in seconds and optional distance in
  // meters. Null on strength sets. Optional so records written before the
  // field existed (which lack the keys entirely) stay valid.
  durationSec?: number | null;
  distanceM?: number | null;
  // Machine settings of a cardio set (issue #558, slice 3): speed in km/h,
  // incline in percent, resistance level (lib/cardio-machine). Optional like
  // the fields above, so rows written before they existed stay valid.
  speedKmh?: number | null;
  inclinePct?: number | null;
  resistanceLevel?: number | null;
  notes: string | null;
  isWarmup: boolean;
  isDropSet: boolean;
  // Block of a deliberately repeated exercise (issue #429, see
  // lib/exercise-blocks.ts). Optional, so rows written before the field
  // existed stay valid; absent and null read as the first occurrence.
  block?: number | null;

  createdAt: number; // epoch ms
  status: PendingSetStatus;
  // When the flush that set `syncing` claimed the row, epoch ms (issue #496).
  // A claim older than CLAIM_TTL_MS (lib/sync.ts) belongs to a flush that died
  // and is taken over. Only read while `status` is `syncing`, and cleared when
  // the flush releases the row. Optional, and not indexed, so there is no
  // schema version bump: rows written before the field simply lack it, and a
  // `syncing` one among them gets its clock started by the next flush.
  claimedAt?: number;
  // Untagged legacy rows only (issue #496): how many times the server answered
  // 404 to each account that tried to send the row, by user id. An account at
  // LEGACY_REFUSAL_CAP (lib/sync.ts) stops sending it and is offered to
  // discard it. Optional and not indexed, like `claimedAt`.
  refusals?: Record<string, number>;
  // Untagged legacy rows only (issue #496): until when, epoch ms, each account
  // that chose "Keep" for the row is no longer asked about it (KEEP_SNOOZE_MS
  // in lib/sync.ts), by user id. Optional and not indexed, like `refusals`.
  keptUntil?: Record<string, number>;
  // If synced: server id returned by the API. Allows reconciliation
  // with the UI state and avoids double-POST on retry.
  serverId: string | null;
  syncedAt: number | null;
  // Counter of failed attempts (for possible backoff).
  attempts: number;
  lastError: string | null;
  // Set when the server dropped this set's equipment reference and the user has
  // not been told yet (issue #337). Holds the id that was dropped, since
  // `gymEquipmentId` is nulled at the same moment.
  //
  // Persisted rather than only broadcast: a flush can complete with no
  // SessionRunner mounted (`sync-bootstrap` binds auto-sync app-wide, so one
  // fires at startup on any page) and a notice delivered to no listener was
  // gone for good. Cleared by `drainDroppedEquipment` once it has been shown.
  // Optional, so rows written before this field stay valid.
  equipmentDroppedNotice?: string | null;
}

class GymCoachDB extends Dexie {
  pendingSets!: Table<PendingSet, string>;

  constructor() {
    super('GymCoachDB');
    this.version(1).stores({
      // Primary key: localId. Secondary indexes: sessionId (to filter
      // a session's sets), status (to scan the pending ones).
      // `userId` (#490) is not indexed: every read that needs it already
      // narrows by status or sessionId first, so no schema version bump.
      // Same for `claimedAt`, `refusals` and `keptUntil` (#496).
      pendingSets: 'localId, sessionId, status, createdAt',
    });
  }
}

let _db: GymCoachDB | null = null;

export function getDB(): GymCoachDB {
  if (typeof window === 'undefined') {
    throw new Error('IndexedDB is only available client-side.');
  }
  if (!_db) _db = new GymCoachDB();
  return _db;
}

// Generates a simple cuid client-side (good enough for localIds).
// We use crypto.randomUUID if available, otherwise fall back to Math.random.
export function generateLocalId(): string {
  if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) {
    return `loc_${crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  }
  return `loc_${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36)}`;
}
