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

// What the route stores for `data` on an exercise of that category. Cardio
// sets store weight = 0 / reps = 1 by convention (the columns are NOT NULL);
// the UI never shows them for CARDIO exercises. Duration, distance, heart rate
// and machine settings (issue #558, slice 3) are cardio only.
export function storedSetFields(data: SetCreateInput, isCardio: boolean): StoredSetFields {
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

// Whether `existing`, recorded under a client key, is the set a request with
// that key would record. `serverNumbered` is set for an amend request, whose
// set number and block the server decides (they are not the request's), so
// they are not compared.
export function isSameKeyedSet(
  existing: KeyedSet,
  incoming: StoredSetFields & { block: number | null },
  serverNumbered: boolean,
): boolean {
  const keys = Object.keys(incoming) as Array<keyof typeof incoming>;
  return keys.every((key) => {
    if (serverNumbered && (key === 'setNumber' || key === 'block')) return true;
    return existing[key] === incoming[key];
  });
}
