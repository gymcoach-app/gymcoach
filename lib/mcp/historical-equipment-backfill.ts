import { db } from '@/lib/db';
import { inTransaction, type DbClient } from '@/lib/db-transaction';
import { resolveSetEquipmentSnapshot } from '@/lib/set-equipment';
import { Prisma } from '@/prisma/generated/client';

// One apply call takes at most this many sets, so a preview never returns more
// than a single apply can consume.
export const HISTORICAL_EQUIPMENT_BACKFILL_MAX_SETS = 500;
export const HISTORICAL_EQUIPMENT_BACKFILL_AUDIT_LIST_LIMIT = 50;

const ISO_DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

// Converts a validated ISO date or datetime string into a filter bound. A
// date-only upper bound covers that whole UTC day, so "to: 2026-08-31" still
// includes sessions started during the 31st.
export function parseHistoricalDateBound(value: string, bound: 'from' | 'to'): Date {
  const date =
    ISO_DATE_ONLY.test(value) && bound === 'to'
      ? new Date(value + 'T23:59:59.999Z')
      : new Date(value);
  if (Number.isNaN(date.getTime())) {
    throw new Error('Historical equipment backfill dates must be ISO dates or datetimes.');
  }
  return date;
}

export interface HistoricalEquipmentGapQuery {
  gymId?: string;
  exerciseId?: string;
  from?: Date;
  to?: Date;
  limit?: number;
}

export async function previewHistoricalEquipmentBackfill(
  userId: string,
  input: HistoricalEquipmentGapQuery,
) {
  if (input.from && input.to && input.from.getTime() > input.to.getTime()) {
    throw new Error('Historical equipment backfill preview requires from to be before to.');
  }
  const limit = Math.max(
    1,
    Math.min(
      input.limit ?? HISTORICAL_EQUIPMENT_BACKFILL_MAX_SETS,
      HISTORICAL_EQUIPMENT_BACKFILL_MAX_SETS,
    ),
  );
  const dateFilter =
    input.from || input.to
      ? {
          startedAt: {
            ...(input.from ? { gte: input.from } : {}),
            ...(input.to ? { lte: input.to } : {}),
          },
        }
      : {};

  const rows = await db.set.findMany({
    where: {
      gymEquipmentId: null,
      ...(input.exerciseId ? { exerciseId: input.exerciseId } : {}),
      // Historical means finished: a session still in progress is owned by the
      // live runner, which keeps its own local copy of the sets.
      session: {
        userId,
        finishedAt: { not: null },
        ...(input.gymId ? { gymId: input.gymId } : {}),
        ...dateFilter,
      },
    },
    orderBy: [{ completedAt: 'asc' }, { id: 'asc' }],
    take: limit + 1,
    select: {
      id: true,
      setNumber: true,
      weight: true,
      reps: true,
      completedAt: true,
      exercise: { select: { id: true, name: true, equipmentType: true } },
      session: {
        select: {
          id: true,
          gymId: true,
          startedAt: true,
          gym: { select: { id: true, name: true } },
        },
      },
    },
  });

  const truncated = rows.length > limit;
  const gaps = rows.slice(0, limit);
  const gymIds = [
    ...new Set(gaps.flatMap((row) => (row.session.gymId ? [row.session.gymId] : []))),
  ];
  const exerciseIds = [...new Set(gaps.map((row) => row.exercise.id))];

  const [equipment, assignedEvidence] = await Promise.all([
    gymIds.length && exerciseIds.length
      ? db.gymEquipment.findMany({
          where: {
            gymId: { in: gymIds },
            gym: { userId },
            exerciseLinks: { some: { exerciseId: { in: exerciseIds } } },
          },
          orderBy: [{ gymId: 'asc' }, { name: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            gymId: true,
            name: true,
            equipmentType: true,
            exerciseLinks: { select: { exerciseId: true } },
          },
        })
      : Promise.resolve([]),
    gymIds.length && exerciseIds.length
      ? db.set.groupBy({
          by: ['exerciseId', 'gymEquipmentId'],
          where: {
            gymEquipmentId: { not: null },
            exerciseId: { in: exerciseIds },
            // Same rule as the gap query: only finished sessions count as
            // history, so a set being logged right now is not evidence yet.
            session: { userId, gymId: { in: gymIds }, finishedAt: { not: null } },
          },
          _count: { _all: true },
        })
      : Promise.resolve([]),
  ]);

  const groups = new Map<
    string,
    {
      gymId: string | null;
      gymName: string | null;
      exerciseId: string;
      exerciseName: string;
      equipmentType: string;
      missingSetIds: string[];
      examples: Array<Record<string, unknown>>;
    }
  >();

  for (const row of gaps) {
    const key = pairKey(row.session.gymId, row.exercise.id);
    const current = groups.get(key) ?? {
      gymId: row.session.gymId,
      gymName: row.session.gym?.name ?? null,
      exerciseId: row.exercise.id,
      exerciseName: row.exercise.name,
      equipmentType: row.exercise.equipmentType,
      missingSetIds: [],
      examples: [],
    };
    current.missingSetIds.push(row.id);
    if (current.examples.length < 8) {
      current.examples.push({
        setId: row.id,
        sessionId: row.session.id,
        date: row.session.startedAt.toISOString().slice(0, 10),
        setNumber: row.setNumber,
        weightKg: row.weight,
        reps: row.reps,
        completedAt: row.completedAt.toISOString(),
      });
    }
    groups.set(key, current);
  }

  const equipmentById = new Map(equipment.map((item) => [item.id, item]));
  const evidenceCounts = new Map<string, number>();
  for (const row of assignedEvidence) {
    if (!row.gymEquipmentId) continue;
    const assignedEquipment = equipmentById.get(row.gymEquipmentId);
    if (!assignedEquipment) continue;
    const key =
      pairKey(assignedEquipment.gymId, row.exerciseId) + '\u0000' + row.gymEquipmentId;
    evidenceCounts.set(key, (evidenceCounts.get(key) ?? 0) + row._count._all);
  }

  const serializedGroups = [...groups.values()].map((group) => {
    const candidates = equipment
      .filter(
        (item) =>
          item.gymId === group.gymId &&
          item.exerciseLinks.some((link) => link.exerciseId === group.exerciseId),
      )
      .map((item) => ({
        equipmentId: item.id,
        name: item.name,
        equipmentType: item.equipmentType,
        assignedHistoricalSetCount:
          evidenceCounts.get(pairKey(group.gymId, group.exerciseId) + '\u0000' + item.id) ?? 0,
      }));
    const mostUsed =
      [...candidates].sort(
        (left, right) => right.assignedHistoricalSetCount - left.assignedHistoricalSetCount,
      )[0] ?? null;
    const suggestedEquipment =
      candidates.length === 1
        ? { ...candidates[0], reason: 'ONLY_LINKED_EQUIPMENT' as const }
        : mostUsed && mostUsed.assignedHistoricalSetCount > 0
          ? { ...mostUsed, reason: 'MOST_USED_ASSIGNED_HISTORY' as const }
          : null;

    return {
      gym: group.gymId ? { id: group.gymId, name: group.gymName } : null,
      exercise: {
        id: group.exerciseId,
        name: group.exerciseName,
        equipmentType: group.equipmentType,
      },
      missingSetCount: group.missingSetIds.length,
      missingSetIds: group.missingSetIds,
      examples: group.examples,
      candidateEquipment: candidates,
      suggestedEquipment,
      suggestionIsConfirmation: false,
    };
  });

  return {
    ok: true as const,
    returnedMissingSets: gaps.length,
    truncated,
    limit,
    filters: {
      gymId: input.gymId ?? null,
      exerciseId: input.exerciseId ?? null,
      from: input.from?.toISOString() ?? null,
      to: input.to?.toISOString() ?? null,
    },
    groups: serializedGroups,
    guidance:
      'Suggestions are evidence for review, not authorization. Confirm the exact equipment mapping with the trainee before applying any historical backfill.',
  };
}

export interface ApplyHistoricalEquipmentBackfillInput {
  gymId: string;
  exerciseId: string;
  equipmentId: string;
  setIds: string[];
  confirmed: boolean;
}

export async function applyHistoricalEquipmentBackfill(
  userId: string,
  input: ApplyHistoricalEquipmentBackfillInput,
  client: DbClient = db,
) {
  if (input.confirmed !== true) {
    throw new Error('Historical equipment backfill requires explicit confirmation.');
  }

  const setIds = [...new Set(input.setIds)];
  if (setIds.length === 0 || setIds.length > HISTORICAL_EQUIPMENT_BACKFILL_MAX_SETS) {
    throw new Error('Historical equipment backfill requires between 1 and 500 unique set IDs.');
  }

  return inTransaction(client, async (tx) => {
    const equipmentSnapshot = await resolveSetEquipmentSnapshot(tx, {
      userId,
      sessionGymId: input.gymId,
      exerciseId: input.exerciseId,
      gymEquipmentId: input.equipmentId,
    });
    if (equipmentSnapshot.gymEquipmentId !== input.equipmentId) {
      throw new Error(
        'Equipment mapping is not owned, linked to the exercise, and in the target gym.',
      );
    }

    const eligibleSets = await tx.set.findMany({
      where: {
        id: { in: setIds },
        exerciseId: input.exerciseId,
        gymEquipmentId: null,
        session: { userId, gymId: input.gymId, finishedAt: { not: null } },
      },
      select: { id: true },
    });
    if (eligibleSets.length !== setIds.length) {
      throw new Error(
        'Backfill aborted: every requested set must still be owned, belong to a finished session of the exact gym/exercise mapping, and have no equipment assignment.',
      );
    }

    const updated = await tx.set.updateMany({
      where: {
        id: { in: setIds },
        exerciseId: input.exerciseId,
        gymEquipmentId: null,
        session: { userId, gymId: input.gymId, finishedAt: { not: null } },
      },
      data: equipmentSnapshot,
    });
    if (updated.count !== setIds.length) {
      throw new Error(
        'Backfill aborted because the eligible set collection changed during the transaction.',
      );
    }

    const audit = await tx.mcpHistoricalEquipmentBackfillAudit.create({
      data: {
        userId,
        gymId: input.gymId,
        exerciseId: input.exerciseId,
        equipmentId: input.equipmentId,
        setIds,
        equipmentSnapshot: {
          gymEquipmentId: equipmentSnapshot.gymEquipmentId,
          equipmentNameSnapshot: equipmentSnapshot.equipmentNameSnapshot,
          // A non-null gymEquipmentId above proves resolveSetEquipmentSnapshot
          // returned its version-1 JSON object rather than Prisma.JsonNull.
          equipmentLoadSnapshot: equipmentSnapshot.equipmentLoadSnapshot as Prisma.InputJsonValue,
        },
      },
      select: { id: true, createdAt: true },
    });

    return {
      ok: true as const,
      auditId: audit.id,
      createdAt: audit.createdAt,
      appliedSetIds: setIds,
      appliedSetCount: setIds.length,
      equipmentSnapshot,
    };
  });
}

// Read-only listing of the caller's backfill audits, newest first, so an undo
// stays reachable after the conversation that applied the backfill is gone.
// Returns set counts rather than the full set ID arrays.
export async function listHistoricalEquipmentBackfills(userId: string, limit?: number) {
  const take = Math.max(
    1,
    Math.min(
      limit ?? HISTORICAL_EQUIPMENT_BACKFILL_AUDIT_LIST_LIMIT,
      HISTORICAL_EQUIPMENT_BACKFILL_AUDIT_LIST_LIMIT,
    ),
  );
  const audits = await db.mcpHistoricalEquipmentBackfillAudit.findMany({
    where: { userId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    take,
    select: {
      id: true,
      gymId: true,
      exerciseId: true,
      equipmentId: true,
      setIds: true,
      equipmentSnapshot: true,
      createdAt: true,
      undoneAt: true,
    },
  });

  return {
    ok: true as const,
    limit: take,
    backfills: audits.map((audit) => ({
      auditId: audit.id,
      createdAt: audit.createdAt,
      undoneAt: audit.undoneAt,
      gymId: audit.gymId,
      exerciseId: audit.exerciseId,
      equipmentId: audit.equipmentId,
      equipmentName: auditEquipmentName(audit.equipmentSnapshot),
      setCount: audit.setIds.length,
    })),
  };
}

export interface UndoHistoricalEquipmentBackfillInput {
  auditId: string;
  confirmed: boolean;
}

export async function undoHistoricalEquipmentBackfill(
  userId: string,
  input: UndoHistoricalEquipmentBackfillInput,
  client: DbClient = db,
) {
  if (input.confirmed !== true) {
    throw new Error('Historical equipment backfill undo requires explicit confirmation.');
  }

  return inTransaction(client, async (tx) => {
    const audit = await tx.mcpHistoricalEquipmentBackfillAudit.findFirst({
      where: { id: input.auditId, userId },
      select: {
        id: true,
        gymId: true,
        exerciseId: true,
        equipmentId: true,
        setIds: true,
        equipmentSnapshot: true,
        undoneAt: true,
      },
    });
    if (!audit) throw new Error('Historical equipment backfill audit not found.');
    if (audit.undoneAt) throw new Error('Historical equipment backfill was already undone.');

    const snapshot = parseAuditEquipmentSnapshot(audit.equipmentSnapshot);
    if (snapshot.gymEquipmentId !== audit.equipmentId) {
      throw new Error('Historical equipment backfill audit snapshot is inconsistent.');
    }

    const matchingSets = await tx.set.findMany({
      where: {
        id: { in: audit.setIds },
        exerciseId: audit.exerciseId,
        gymEquipmentId: audit.equipmentId,
        equipmentNameSnapshot: snapshot.equipmentNameSnapshot,
        equipmentLoadSnapshot: { equals: snapshot.equipmentLoadSnapshot },
        session: { userId, gymId: audit.gymId },
      },
      select: { id: true },
    });
    if (matchingSets.length !== audit.setIds.length) {
      throw new Error(
        'Undo aborted: every audited set must still exactly match the applied equipment snapshot.',
      );
    }

    const cleared = await tx.set.updateMany({
      where: {
        id: { in: audit.setIds },
        exerciseId: audit.exerciseId,
        gymEquipmentId: audit.equipmentId,
        equipmentNameSnapshot: snapshot.equipmentNameSnapshot,
        equipmentLoadSnapshot: { equals: snapshot.equipmentLoadSnapshot },
        session: { userId, gymId: audit.gymId },
      },
      data: {
        gymEquipmentId: null,
        equipmentNameSnapshot: null,
        equipmentLoadSnapshot: Prisma.DbNull,
      },
    });
    if (cleared.count !== audit.setIds.length) {
      throw new Error(
        'Undo aborted because the audited set collection changed during the transaction.',
      );
    }

    const marked = await tx.mcpHistoricalEquipmentBackfillAudit.updateMany({
      where: { id: audit.id, userId, undoneAt: null },
      data: { undoneAt: new Date() },
    });
    if (marked.count !== 1) {
      throw new Error('Undo aborted because the audit state changed during the transaction.');
    }

    return {
      ok: true as const,
      auditId: audit.id,
      undoneSetIds: audit.setIds,
      undoneSetCount: audit.setIds.length,
    };
  });
}

function parseAuditEquipmentSnapshot(value: Prisma.JsonValue) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Historical equipment backfill audit snapshot is invalid.');
  }

  const snapshot = value as Record<string, Prisma.JsonValue>;
  const gymEquipmentId = snapshot.gymEquipmentId;
  const equipmentNameSnapshot = snapshot.equipmentNameSnapshot;
  const equipmentLoadSnapshot = snapshot.equipmentLoadSnapshot;
  if (
    typeof gymEquipmentId !== 'string' ||
    typeof equipmentNameSnapshot !== 'string' ||
    !equipmentLoadSnapshot ||
    typeof equipmentLoadSnapshot !== 'object' ||
    Array.isArray(equipmentLoadSnapshot)
  ) {
    throw new Error('Historical equipment backfill audit snapshot is invalid.');
  }

  return {
    gymEquipmentId,
    equipmentNameSnapshot,
    equipmentLoadSnapshot: equipmentLoadSnapshot as Prisma.InputJsonValue,
  };
}

function auditEquipmentName(value: Prisma.JsonValue): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const name = value.equipmentNameSnapshot;
  return typeof name === 'string' ? name : null;
}

function pairKey(gymId: string | null, exerciseId: string) {
  return (gymId ?? '<no-gym>') + '\u0000' + exerciseId;
}
