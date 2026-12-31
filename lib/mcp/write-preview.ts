import { createHash } from 'node:crypto';
import { ApiError } from '@/lib/api';
import { db } from '@/lib/db';
import { canonicalJson, mcpWriteTransactionOptions } from '@/lib/mcp/write-audit';
import { isTransactionWriteConflict } from '@/lib/tx-conflict';
import { Prisma } from '@/prisma/generated/client';

// Preview before writing (issue #331, step 4). A write tool called with
// dryRun: true runs its real write inside a transaction that is always rolled
// back, and returns what that write changed: rows to create, rows to delete,
// and the before and after of every field it updates. Nothing is saved, so a
// preview is exactly the write the trainee is asked to confirm, computed by
// the same code, with no second planner to drift from it.
//
// The preview also returns a previewToken: a SHA-256 of the tool, the user,
// the arguments and the "before" state the write reads. The confirming call
// may pass it back; the write then recomputes the before state in its own
// transaction and is refused with a conflict, saving nothing, when the hash no
// longer matches (the data changed since the preview, or the arguments are not
// the ones that were previewed). That confirming transaction runs at
// REPEATABLE READ, so the check and the write read one snapshot: a change
// committed after the check to a row the write then updates or deletes fails
// the write with a serialization error, reported as the same conflict, instead
// of being overwritten. What REPEATABLE READ does not stop is write skew: a
// row the write only reads (an exercise's equipment type) may change after the
// check, and the write then applies to the state the trainee previewed.
//
// What a tool captures is the state its write can change, read through the
// trainee's ownership (every capture filters by user), never the whole
// database: an unrelated change elsewhere does not void a preview.

type PreviewScalar = string | number | boolean | null;
export type PreviewValue = PreviewScalar | PreviewValue[] | { [key: string]: PreviewValue };
export type PreviewRow = Record<string, PreviewValue>;
// Entity name -> row key -> row.
export type PreviewSnapshot = Record<string, Record<string, PreviewRow>>;

export interface PreviewFieldChange {
  before: PreviewValue;
  after: PreviewValue;
}

export type PreviewChange =
  | { entity: string; id: string; action: 'create'; values: PreviewRow }
  | { entity: string; id: string; action: 'update'; fields: Record<string, PreviewFieldChange> }
  | { entity: string; id: string; action: 'delete'; values: PreviewRow };

export interface WritePreview {
  previewToken: string;
  summary: { create: number; update: number; delete: number };
  changes: PreviewChange[];
}

// Placeholder prefix of a row the preview created: its real id is only known
// once the confirmed write runs.
export const MCP_PREVIEW_NEW_ID_PREFIX = 'new:';
const PREVIEW_TOKEN_VERSION = 1;
export const MCP_PREVIEW_TOKEN_PATTERN = /^[0-9a-f]{64}$/;

function toPreviewValue(value: unknown): PreviewValue {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string' || typeof value === 'boolean') return value;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value === 'bigint') return value.toString();
  if (Array.isArray(value)) return value.map(toPreviewValue);
  if (value instanceof Uint8Array) {
    // Never copy bytes into a preview; a digest still notices a change.
    return `[${value.byteLength} bytes sha256:${createHash('sha256').update(value).digest('hex').slice(0, 16)}]`;
  }
  if (typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, field]) => [
        key,
        toPreviewValue(field),
      ]),
    );
  }
  return null;
}

// Adds rows of one entity to a snapshot, keyed by id (or by `key` for a row
// with a composite key, such as an equipment-exercise link).
export function addPreviewRows<Row extends object>(
  snapshot: PreviewSnapshot,
  entity: string,
  rows: readonly Row[],
  key: (row: Row) => string = (row) => String((row as { id?: unknown }).id),
): PreviewSnapshot {
  const table = (snapshot[entity] ??= {});
  for (const row of rows) table[key(row)] = toPreviewValue(row) as PreviewRow;
  return snapshot;
}

function sameValue(a: PreviewValue | undefined, b: PreviewValue | undefined): boolean {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

// Rows only in `after` are created, rows only in `before` deleted, rows in
// both with a different field updated (only the fields that differ are
// listed). Entities keep the order they were first captured in.
export function diffPreviewSnapshots(
  before: PreviewSnapshot,
  after: PreviewSnapshot,
): PreviewChange[] {
  const entities = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changes: PreviewChange[] = [];
  for (const entity of entities) {
    const old = before[entity] ?? {};
    const next = after[entity] ?? {};
    for (const [id, row] of Object.entries(next)) {
      const previous = old[id];
      if (!previous) {
        changes.push({ entity, id, action: 'create', values: row });
        continue;
      }
      const fields: Record<string, PreviewFieldChange> = {};
      for (const field of new Set([...Object.keys(previous), ...Object.keys(row)])) {
        if (!sameValue(previous[field], row[field])) {
          fields[field] = { before: previous[field] ?? null, after: row[field] ?? null };
        }
      }
      if (Object.keys(fields).length > 0) changes.push({ entity, id, action: 'update', fields });
    }
    for (const [id, row] of Object.entries(old)) {
      if (!(id in next)) changes.push({ entity, id, action: 'delete', values: row });
    }
  }
  return changes;
}

function replaceIds(value: PreviewValue, placeholders: Map<string, string>): PreviewValue {
  if (typeof value === 'string') return placeholders.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => replaceIds(item, placeholders));
  if (value && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value).map(([key, field]) => [key, replaceIds(field, placeholders)]),
    );
  }
  return value;
}

// A row the dry run created got an id that is rolled back with it, and the
// confirmed write will create a different one. Each such id is replaced by a
// placeholder (new:workout:1), in the row and wherever another row of the
// preview refers to it, so an agent never quotes an id that does not exist.
export function withPlaceholderIds(changes: PreviewChange[]): PreviewChange[] {
  const placeholders = new Map<string, string>();
  const counts = new Map<string, number>();
  for (const change of changes) {
    if (change.action !== 'create') continue;
    const id = change.values.id;
    if (typeof id !== 'string') continue;
    const n = (counts.get(change.entity) ?? 0) + 1;
    counts.set(change.entity, n);
    placeholders.set(id, `${MCP_PREVIEW_NEW_ID_PREFIX}${change.entity}:${n}`);
  }
  if (placeholders.size === 0) return changes;
  return changes.map((change) => {
    // A composite key (equipmentId:exerciseId) may hold a created id too.
    const id = change.id
      .split('|')
      .map((part) => placeholders.get(part) ?? part)
      .join('|');
    if (change.action === 'update') {
      return {
        ...change,
        id,
        fields: replaceIds(
          change.fields as unknown as PreviewValue,
          placeholders,
        ) as unknown as Record<string, PreviewFieldChange>,
      };
    }
    return { ...change, id, values: replaceIds(change.values, placeholders) as PreviewRow };
  });
}

// Hash of what the preview was computed from. The arguments are the tool's
// own (without confirmed, dryRun or previewToken), as parsed by its schema, so
// a preview and its confirmation hash the same object.
export function computeMcpPreviewToken(input: {
  tool: string;
  userId: string;
  args: unknown;
  before: PreviewSnapshot;
}): string {
  return createHash('sha256')
    .update(
      canonicalJson({
        v: PREVIEW_TOKEN_VERSION,
        tool: input.tool,
        userId: input.userId,
        args: input.args ?? {},
        before: input.before,
      }),
    )
    .digest('hex');
}

// The confirming call's before state no longer hashes to its previewToken.
// A 409, so the write audit records it as `conflict`.
export class McpPreviewConflict extends ApiError {
  constructor(tool: string) {
    super(
      409,
      `Preview conflict: the saved data changed since the preview, or the arguments are not the previewed ones, so ${tool} saved nothing. Call ${tool} again with dryRun: true, show the trainee the new changes, and confirm with the new previewToken.`,
    );
    this.name = 'McpPreviewConflict';
  }
}

export interface PreviewableWrite<T> {
  // Reads the state the write can change. Called once before the write (the
  // before image, and the input of the preview token) and, in a dry run, once
  // after it with what the write returned (rows it created are found by id).
  capture: (tx: Prisma.TransactionClient, written?: T) => Promise<PreviewSnapshot>;
  // The write itself, the same function the confirmed call runs.
  run: (tx: Prisma.TransactionClient) => Promise<T>;
}

// Thrown at the end of a dry run to roll its transaction back.
class DryRunRollback extends Error {
  constructor(
    public readonly before: PreviewSnapshot,
    public readonly after: PreviewSnapshot,
  ) {
    super('dry run rollback');
    this.name = 'DryRunRollback';
  }
}

// Runs the write in a transaction that never commits and returns its diff.
// An error of the write itself (not found, invalid input) propagates as it
// would from the real call, so the preview also says when the write would fail.
export async function runMcpDryRun<T>(
  write: PreviewableWrite<T>,
  token: (before: PreviewSnapshot) => string,
  options: { long?: boolean; isolationLevel?: Prisma.TransactionIsolationLevel } = {},
): Promise<WritePreview> {
  try {
    await db.$transaction(
      async (tx) => {
        const before = await write.capture(tx);
        const written = await write.run(tx);
        const after = await write.capture(tx, written);
        throw new DryRunRollback(before, after);
      },
      mcpWriteTransactionOptions(options),
    );
  } catch (err) {
    if (!(err instanceof DryRunRollback)) throw err;
    const changes = withPlaceholderIds(diffPreviewSnapshots(err.before, err.after));
    return {
      previewToken: token(err.before),
      summary: {
        create: changes.filter((change) => change.action === 'create').length,
        update: changes.filter((change) => change.action === 'update').length,
        delete: changes.filter((change) => change.action === 'delete').length,
      },
      changes,
    };
  }
  // Unreachable: the transaction callback always throws.
  throw new Error('Server error.');
}

// The confirming call's REPEATABLE READ transaction could not update or
// delete a row because another transaction changed it after the snapshot
// (Postgres 40001, or a deadlock, 40P01). Prisma reports it as P2034 from a
// model query and as P2010 from a raw one, such as the gym-row rewrite of an
// equipment creation (lib/gym-equipment.ts); lib/tx-conflict.ts reads both.
export function isPreviewWriteConflict(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && isTransactionWriteConflict(err);
}

// Inside the confirming call's transaction, before the write: refuses with a
// conflict when the state the write reads is not the previewed one.
export async function assertPreviewStillValid<T>(
  tx: Prisma.TransactionClient,
  write: PreviewableWrite<T>,
  tool: string,
  previewToken: string,
  token: (before: PreviewSnapshot) => string,
): Promise<void> {
  const before = await write.capture(tx);
  if (token(before) !== previewToken) throw new McpPreviewConflict(tool);
}

// ---------------------------------------------------------------------------
// Captures. Each filters by the owner, so a foreign id captures nothing (the
// write then refuses it as not found) and never reads another user's rows.

const programFields = {
  id: true,
  name: true,
  phase: true,
  description: true,
  isActive: true,
} as const;
const workoutFields = {
  id: true,
  programId: true,
  name: true,
  dayOfWeek: true,
  order: true,
} as const;
const exerciseFields = {
  id: true,
  name: true,
  muscleGroup: true,
  category: true,
  equipmentType: true,
  defaultRestSec: true,
  usesBodyweight: true,
} as const;

// One program row (metadata only).
export async function captureProgramRow(
  tx: Prisma.TransactionClient,
  userId: string,
  programId: string,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const rows = await tx.program.findMany({
    where: { id: programId, userId },
    select: programFields,
  });
  return addPreviewRows(snapshot, 'program', rows);
}

// The isActive flag of every program of the user: activating one program
// deactivates the others.
export async function captureProgramActivation(
  tx: Prisma.TransactionClient,
  userId: string,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const rows = await tx.program.findMany({
    where: { userId },
    orderBy: { id: 'asc' },
    select: { id: true, isActive: true },
  });
  return addPreviewRows(snapshot, 'program', rows);
}

// A whole program: its row, its workouts and their program exercises.
export async function captureProgramTree(
  tx: Prisma.TransactionClient,
  userId: string,
  programId: string | undefined,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  addPreviewRows(snapshot, 'program', []);
  addPreviewRows(snapshot, 'workout', []);
  addPreviewRows(snapshot, 'programExercise', []);
  if (!programId) return snapshot;
  const program = await tx.program.findFirst({
    where: { id: programId, userId },
    select: programFields,
  });
  if (!program) return snapshot;
  const workouts = await tx.workout.findMany({
    where: { programId: program.id },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
    select: workoutFields,
  });
  const programExercises = await tx.programExercise.findMany({
    where: { workout: { programId: program.id } },
    orderBy: [{ workoutId: 'asc' }, { order: 'asc' }, { id: 'asc' }],
  });
  addPreviewRows(snapshot, 'program', [program]);
  addPreviewRows(snapshot, 'workout', workouts);
  return addPreviewRows(snapshot, 'programExercise', programExercises);
}

// The program exercises of one workout.
export async function captureWorkoutExercises(
  tx: Prisma.TransactionClient,
  userId: string,
  workoutId: string,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const rows = await tx.programExercise.findMany({
    where: { workoutId, workout: { program: { userId } } },
    orderBy: [{ order: 'asc' }, { id: 'asc' }],
  });
  return addPreviewRows(snapshot, 'programExercise', rows);
}

// One program exercise.
export async function captureProgramExercise(
  tx: Prisma.TransactionClient,
  userId: string,
  programExerciseId: string,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const rows = await tx.programExercise.findMany({
    where: { id: programExerciseId, workout: { program: { userId } } },
  });
  return addPreviewRows(snapshot, 'programExercise', rows);
}

// Catalog exercises with these exact names: a generated exercise reuses the
// catalog row of its name, or creates one (upsertGeneratedExercise).
export async function captureCatalogByNames(
  tx: Prisma.TransactionClient,
  userId: string,
  names: readonly string[],
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const unique = [...new Set(names)];
  const rows = unique.length
    ? await tx.exercise.findMany({
        where: { userId, name: { in: unique } },
        orderBy: { id: 'asc' },
        select: exerciseFields,
      })
    : [];
  return addPreviewRows(snapshot, 'exercise', rows);
}

// The shared free weights of one gym (the given one, else the active gym).
export async function captureGymFreeWeights(
  tx: Prisma.TransactionClient,
  userId: string,
  gymId: string | undefined,
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  const resolvedId =
    gymId ??
    (await tx.user.findUnique({ where: { id: userId }, select: { activeGymId: true } }))
      ?.activeGymId;
  const rows = resolvedId
    ? await tx.gym.findMany({
        where: { id: resolvedId, userId },
        select: {
          id: true,
          name: true,
          dumbbellWeights: true,
          plateWeights: true,
          barWeights: true,
        },
      })
    : [];
  return addPreviewRows(snapshot, 'gym', rows);
}

// What upsert_gym_equipment can change: the item it targets (by id, else by
// case-insensitive name, as upsertOwnedGymEquipment resolves it) or creates,
// that item's exercise links, and the gym's exercise configs of every exercise
// linked before or after. Also the equipment type of each of those exercises:
// the write reads it to decide whether a config gets the item's weight options
// or has them cleared, so a catalog edit in between changes what it writes.
//
// The after image (a dry run, once the write ran) must read the same set of
// exercises as the before image, or a row only the before image holds shows
// as deleted. A relink drops links, so the item's links after the write no
// longer name every exercise linked before: `written` carries the ids the
// write saw linked before it ran (previousExerciseIds) and the id of the item
// it saved, which may be new.
export async function captureGymEquipmentUpsert(
  tx: Prisma.TransactionClient,
  userId: string,
  gymId: string,
  target: { equipmentId?: string; name: string; exerciseIds?: readonly string[] },
  written?: { equipmentId: string; previousExerciseIds?: readonly string[] },
  snapshot: PreviewSnapshot = {},
): Promise<PreviewSnapshot> {
  addPreviewRows(snapshot, 'gymEquipment', []);
  addPreviewRows(snapshot, 'gymEquipmentExercise', []);
  addPreviewRows(snapshot, 'gymExerciseConfig', []);
  addPreviewRows(snapshot, 'exercise', []);
  const gym = await tx.gym.findFirst({ where: { id: gymId, userId }, select: { id: true } });
  if (!gym) return snapshot;
  const match: Prisma.GymEquipmentWhereInput[] = [
    target.equipmentId
      ? { id: target.equipmentId }
      : { name: { equals: target.name, mode: 'insensitive' } },
  ];
  if (written) match.push({ id: written.equipmentId });
  const items = await tx.gymEquipment.findMany({
    where: { gymId: gym.id, OR: match },
    orderBy: { id: 'asc' },
    select: {
      id: true,
      gymId: true,
      name: true,
      equipmentType: true,
      description: true,
      manufacturer: true,
      modelName: true,
      quantity: true,
      weightOptions: true,
    },
  });
  const links = items.length
    ? await tx.gymEquipmentExercise.findMany({
        where: { equipmentId: { in: items.map((item) => item.id) } },
        orderBy: [{ equipmentId: 'asc' }, { exerciseId: 'asc' }],
      })
    : [];
  const exerciseIds = [
    ...new Set([
      ...links.map((link) => link.exerciseId),
      ...(target.exerciseIds ?? []),
      ...(written?.previousExerciseIds ?? []),
    ]),
  ];
  const configs = exerciseIds.length
    ? await tx.gymExerciseConfig.findMany({
        where: { gymId: gym.id, exerciseId: { in: exerciseIds } },
        orderBy: { id: 'asc' },
        select: { id: true, gymId: true, exerciseId: true, isAvailable: true, weightOptions: true },
      })
    : [];
  // The write itself never changes these rows, so they never show in the
  // diff; they are in the before image only for the preview token.
  const exercises = exerciseIds.length
    ? await tx.exercise.findMany({
        where: { userId, id: { in: exerciseIds } },
        orderBy: { id: 'asc' },
        select: { id: true, equipmentType: true },
      })
    : [];
  addPreviewRows(snapshot, 'gymEquipment', items);
  addPreviewRows(
    snapshot,
    'gymEquipmentExercise',
    links,
    (link) => `${link.equipmentId}|${link.exerciseId}`,
  );
  addPreviewRows(snapshot, 'gymExerciseConfig', configs);
  return addPreviewRows(snapshot, 'exercise', exercises);
}
