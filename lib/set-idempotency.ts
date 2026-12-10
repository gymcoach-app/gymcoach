// ============================================================
// Idempotent set creation (issue #496)
// ============================================================
// The offline queue (lib/sync.ts) sends each queued set with its local id as
// `clientKey`. A flush that takes over a row from a tab that died mid-request
// cannot know whether that request reached the server, so it sends the set
// again with the same key. POST /api/sessions/[id]/sets then finds the set the
// first request recorded and decides here whether the second one is the same
// set (answer with it, record nothing) or a different one (409).
//
// "The same" is judged on what would be stored, not on the raw request: the
// route normalizes a cardio set to weight 0 / reps 1 and drops its RIR, so two
// requests that differ only in those ignored fields record the same row.
// Equipment is left out on purpose: it is optional decoration the server may
// drop (a stale reference), and the queue itself retries without it, so a
// replay that carries it or not is still the same set.

import type { Set } from '@/lib/prisma-client';
import type { SetCreateInput } from '@/lib/schemas/set';

// The columns a created set takes from the request, after normalization.
export interface StoredSetFields {
  exerciseId: string;
  setNumber: number;
  weight: number;
  reps: number;
  rir: number | null;
  durationSec: number | null;
  distanceM: number | null;
  avgHr: number | null;
  maxHr: number | null;
  speedKmh: number | null;
  inclinePct: number | null;
  resistanceLevel: number | null;
  notes: string | null;
  isWarmup: boolean;
  isDropSet: boolean;
}

// The request fields a stored set is built from.
export type StoredSetSource = Pick<
  SetCreateInput,
  | 'exerciseId'
  | 'setNumber'
  | 'weight'
  | 'reps'
  | 'rir'
  | 'durationSec'
  | 'distanceM'
  | 'avgHr'
  | 'maxHr'
  | 'speedKmh'
  | 'inclinePct'
  | 'resistanceLevel'
  | 'notes'
  | 'isWarmup'
  | 'isDropSet'
>;

// What the route stores for `data` on an exercise of that category. Cardio
// sets store weight = 0 / reps = 1 by convention (the columns are NOT NULL);
// the UI never shows them for CARDIO exercises. Duration, distance, heart rate
// and machine settings (issue #558, slice 3) are cardio only. Shared by the
// MCP log_session tool (issue #331), so both writers store a set the same way.
export function storedSetFields(data: StoredSetSource, isCardio: boolean): StoredSetFields {
  return {
    exerciseId: data.exerciseId,
    setNumber: data.setNumber,
    weight: isCardio ? 0 : data.weight,
    reps: isCardio ? 1 : data.reps,
    rir: isCardio ? null : (data.rir ?? null),
    durationSec: isCardio ? (data.durationSec ?? null) : null,
    distanceM: isCardio ? (data.distanceM ?? null) : null,
    avgHr: isCardio ? (data.avgHr ?? null) : null,
    maxHr: isCardio ? (data.maxHr ?? null) : null,
    speedKmh: isCardio ? (data.speedKmh ?? null) : null,
    inclinePct: isCardio ? (data.inclinePct ?? null) : null,
    resistanceLevel: isCardio ? (data.resistanceLevel ?? null) : null,
    notes: data.notes ?? null,
    isWarmup: data.isWarmup ?? false,
    isDropSet: data.isDropSet ?? false,
  };
}

type KeyedSet = Pick<Set, keyof StoredSetFields | 'block'>;

// Whether a stored block could have been recorded for a request that asked
// for `requested`. The route stores `effectiveSetBlock(requested, n)`, where n
// is how many times the session's workout held the exercise when the set was
// recorded (lib/exercise-blocks.ts). n is not stored, and the workout may have
// been edited since, so a replay is not compared with the block recomputed
// from the workout as it is now (a removed or added occurrence would turn a
// true replay into a 409): it is checked against every n.
// - NULL: the exercise was not repeated (n <= 1), whatever was asked for.
// - b > 0: only a request for b itself is stored as b.
// - 0: a request for no block or block 0, or for a block past the end
//   (b >= n, with n >= 2), is normalized to 0; a request for block 1 never is.
export function blockFitsRequest(stored: number | null, requested: number | null): boolean {
  if (stored === null) return true;
  if (stored > 0) return requested === stored;
  return requested !== 1;
}

// Whether `existing`, recorded under a client key, is the set a request with
// that key would record. `incoming.block` is the block the request asked for,
// before normalization (see blockFitsRequest). `serverNumbered` is set for an
// amend request, whose set number and block the server decides (they are not
// the request's), so they are not compared.
export function isSameKeyedSet(
  existing: KeyedSet,
  incoming: StoredSetFields & { block: number | null },
  serverNumbered: boolean,
): boolean {
  const keys = Object.keys(incoming) as Array<keyof typeof incoming>;
  return keys.every((key) => {
    if (serverNumbered && (key === 'setNumber' || key === 'block')) return true;
    if (key === 'block') return blockFitsRequest(existing.block, incoming.block);
    return existing[key] === incoming[key];
  });
}

// Whether `existing`, recorded under a client key, is the set the request
// `data` with that key would have recorded (issue #628). The comparison reads
// only the stored set and the request, never the current state of the
// exercise or the workout: either may have been edited between the first send
// and its replay. The block is already checked that way (blockFitsRequest).
// The exercise category is too: it is read from the request itself. The
// route records a set with a duration only on a cardio exercise (a cardio set
// requires one, a strength set may not carry one), so a request with a
// duration can only ever have been stored as cardio, and one without as
// strength. A strength set turned cardio since (or the reverse) is then still
// recognized. Only that one normalization is tried: the cardio one blanks the
// strength fields (weight 0, reps 1, no RIR), so trying it on a strength
// request would match a stored 0 kg x 1 set against any weight and reps.
export function isReplayOf(
  existing: KeyedSet,
  data: StoredSetSource & { block?: number | null },
  serverNumbered: boolean,
): boolean {
  const recordedAsCardio = data.durationSec != null;
  return isSameKeyedSet(
    existing,
    { ...storedSetFields(data, recordedAsCardio), block: data.block ?? null },
    serverNumbered,
  );
}
