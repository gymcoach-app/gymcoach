import { describe, it, expect, vi, beforeEach } from 'vitest';
import { db } from '@/lib/db';
import { getCurrentUserId } from '@/lib/auth';

// Backup export/restore completeness (issue #168): the export must carry every
// user-owned model/field, the restore must be a lossless, ownership-scoped
// round trip, version 1 files must keep importing, and a malformed or
// oversized file must be rejected without partially written data.

// Auth is read through getCurrentUserId (via requireApiUserId in @/lib/api).
vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));
const mockUserId = vi.mocked(getCurrentUserId);
const EQUIPMENT_PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EQUIPMENT_PNG_BASE64 = 'iVBORw0KGgo=';

import { GET as getBackup, POST as postBackup } from '@/app/api/backup/route';

function actAs(userId: string) {
  mockUserId.mockResolvedValue(userId);
}

function jsonReq(body: unknown): Request {
  return new Request('http://test.local/api/backup', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
}

// Order-insensitive deep normalization: sorts every array (the export order of
// sets depends on regenerated cuids) and every object key, so two dumps can be
// compared field-for-field.
function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) {
    return v.map(sortDeep).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
  }
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.entries(v as Record<string, unknown>)
        .map(([k, val]) => [k, sortDeep(val)] as const)
        .sort(([a], [b]) => (a < b ? -1 : 1)),
    );
  }
  return v;
}

// Strips the fields that legitimately differ between two accounts/exports.
function comparable(dump: Record<string, unknown>): unknown {
  const { exportedAt: _exportedAt, user: _user, ...rest } = dump;
  return sortDeep(rest);
}

// Seeds a user with at least one row in every exported model, exercising all
// the fields issue #168 found missing.
async function seedFullUser(email: string) {
  const user = await db.user.create({
    data: {
      email,
      passwordHash: 'x',
      displayName: 'Julien',
      bodyweight: 82.5,
      bodyweightGoalKg: 78,
      sex: 'MALE',
      heightCm: 181,
      goal: 'HYPERTROPHY',
      weeklyFrequency: 4,
      unit: 'LB',
      // An explicit choice that differs from what the weight unit would give.
      distanceUnit: 'KM',
      effortScale: 'RPE',
      deloadUntil: new Date('2026-07-05T00:00:00.000Z'),
    },
  });
  const bench = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Bench Press',
      muscleGroup: 'CHEST',
      category: 'COMPOUND',
      equipmentType: 'BARBELL',
      isFavorite: true,
    },
  });
  const pullup = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Pull-up',
      muscleGroup: 'BACK_WIDTH',
      category: 'COMPOUND',
      usesBodyweight: true,
      equipmentType: 'BODYWEIGHT',
    },
  });
  const running = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Running',
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      equipmentType: 'CARDIO',
    },
  });
  const gym = await db.gym.create({
    data: {
      userId: user.id,
      name: 'Basement',
      dumbbellWeights: [10, 12, 14, 16, 19],
      plateWeights: [1.25, 2.5, 5, 10, 20],
      barWeights: [20],
      exerciseConfigs: {
        create: { exerciseId: running.id, isAvailable: false, weightOptions: [] },
      },
    },
  });
  await db.user.update({ where: { id: user.id }, data: { activeGymId: gym.id } });
  const equipment = await db.gymEquipment.create({
    data: {
      gymId: gym.id,
      name: 'Competition bench station',
      equipmentType: 'BARBELL',
      description: 'Flat bench with uprights and safety arms.',
      manufacturer: 'GymCo',
      modelName: 'Bench Pro',
      quantity: 2,
      weightOptions: [20, 40, 60, 80, 100],
      imageData: EQUIPMENT_PNG,
      imageMimeType: 'image/png',
      exerciseLinks: { create: { exerciseId: bench.id } },
    },
  });
  const program = await db.program.create({
    data: {
      userId: user.id,
      name: 'Block 1',
      phase: 'accumulation',
      isActive: true,
      startDate: new Date('2026-05-01T00:00:00.000Z'),
      workouts: {
        create: [
          {
            name: 'Upper A',
            dayOfWeek: 1,
            order: 1,
            exercises: {
              create: [
                {
                  exerciseId: bench.id,
                  order: 1,
                  targetSets: 3,
                  targetRepsMin: 5,
                  targetRepsMax: 8,
                  targetRIR: 2,
                  restSec: 120,
                  supersetGroup: 1,
                },
                {
                  exerciseId: pullup.id,
                  order: 2,
                  targetSets: 3,
                  targetRepsMin: 6,
                  targetRepsMax: 10,
                  targetRIR: 2,
                  restSec: 120,
                  supersetGroup: 1,
                },
              ],
            },
          },
        ],
      },
    },
    include: { workouts: true },
  });
  await db.session.create({
    data: {
      userId: user.id,
      programId: program.id,
      workoutId: program.workouts[0]?.id ?? null,
      startedAt: new Date('2026-06-01T10:00:00.000Z'),
      finishedAt: new Date('2026-06-01T11:00:00.000Z'),
      notes: 'good session',
      gymId: gym.id,
      sets: {
        create: [
          {
            exerciseId: bench.id,
            gymEquipmentId: equipment.id,
            equipmentNameSnapshot: 'Competition bench station',
            equipmentLoadSnapshot: {
              version: 1,
              equipmentType: 'BARBELL',
              manufacturer: 'GymCo',
              modelName: 'Bench Pro',
              weightOptions: [20, 40, 60, 80, 100],
            },
            setNumber: 1,
            weight: 100,
            reps: 5,
            rir: 2,
            isDropSet: true,
            notes: 'top set',
            completedAt: new Date('2026-06-01T10:10:00.000Z'),
          },
          // Second block of a repeated lift (issue #429, v8).
          {
            exerciseId: bench.id,
            setNumber: 1,
            weight: 60,
            reps: 10,
            block: 1,
            completedAt: new Date('2026-06-01T10:30:00.000Z'),
          },
          {
            exerciseId: running.id,
            setNumber: 1,
            weight: 0,
            reps: 1,
            durationSec: 1800,
            distanceM: 5000,
            avgHr: 152,
            maxHr: 181,
            completedAt: new Date('2026-06-01T10:50:00.000Z'),
          },
        ],
      },
    },
  });
  await db.coachSession.create({
    data: {
      userId: user.id,
      weekStart: new Date('2026-06-01T00:00:00.000Z'),
      weekEnd: new Date('2026-06-07T00:00:00.000Z'),
      prompt: 'week summary',
      response: 'keep going',
      createdAt: new Date('2026-06-07T18:00:00.000Z'),
    },
  });
  await db.exerciseGoal.create({
    data: {
      userId: user.id,
      exerciseId: bench.id,
      targetWeight: 120,
      targetReps: 5,
      createdAt: new Date('2026-05-15T09:00:00.000Z'),
      achievedAt: new Date('2026-06-01T10:10:00.000Z'),
    },
  });
  await db.bodyweightEntry.createMany({
    data: [
      {
        userId: user.id,
        weightKg: 83.1,
        measuredAt: new Date('2026-05-20T07:00:00.000Z'),
        note: 'morning',
      },
      { userId: user.id, weightKg: 82.5, measuredAt: new Date('2026-06-05T07:00:00.000Z') },
    ],
  });
  await db.readinessCheckin.create({
    data: {
      userId: user.id,
      readiness: 4,
      sleepQuality: 3,
      soreness: { QUADS: 4, CHEST: 2 },
      note: 'legs heavy',
      createdAt: new Date('2026-06-01T09:00:00.000Z'),
    },
  });
  await db.conversation.create({
    data: {
      userId: user.id,
      title: 'Plateau on bench',
      createdAt: new Date('2026-06-02T08:00:00.000Z'),
      updatedAt: new Date('2026-06-02T08:05:00.000Z'),
      messages: {
        create: [
          {
            role: 'USER',
            content: 'My bench is stuck.',
            createdAt: new Date('2026-06-02T08:00:00.000Z'),
          },
          {
            role: 'ASSISTANT',
            content: 'Try a back-off set.',
            createdAt: new Date('2026-06-02T08:05:00.000Z'),
          },
        ],
      },
    },
  });
  return user;
}

async function countsFor(userId: string) {
  return {
    exercises: await db.exercise.count({ where: { userId } }),
    programs: await db.program.count({ where: { userId } }),
    sessions: await db.session.count({ where: { userId } }),
    sets: await db.set.count({ where: { session: { userId } } }),
    coachSessions: await db.coachSession.count({ where: { userId } }),
    goals: await db.exerciseGoal.count({ where: { userId } }),
    bodyweightEntries: await db.bodyweightEntry.count({ where: { userId } }),
    readinessCheckins: await db.readinessCheckin.count({ where: { userId } }),
    conversations: await db.conversation.count({ where: { userId } }),
    messages: await db.message.count({ where: { conversation: { userId } } }),
    gyms: await db.gym.count({ where: { userId } }),
    gymConfigs: await db.gymExerciseConfig.count({ where: { gym: { userId } } }),
    gymEquipment: await db.gymEquipment.count({ where: { gym: { userId } } }),
    gymEquipmentLinks: await db.gymEquipmentExercise.count({
      where: { equipment: { gym: { userId } } },
    }),
  };
}

beforeEach(() => {
  mockUserId.mockReset();
});

describe('GET /api/backup - export completeness (issue #168)', () => {
  it('exports version 12 with the effort scale and all earlier backup fields', async () => {
    const user = await seedFullUser('a@test.dev');
    actAs(user.id);

    const res = await getBackup();
    expect(res.status).toBe(200);
    const dump = await res.json();

    expect(dump.version).toBe(18);
    expect(dump.profile).toMatchObject({
      displayName: 'Julien',
      bodyweight: 82.5,
      bodyweightGoalKg: 78,
      sex: 'MALE',
      heightCm: 181,
      goal: 'HYPERTROPHY',
      weeklyFrequency: 4,
      unit: 'LB',
      // v14 (issue #582): the distance unit preference rides along.
      distanceUnit: 'KM',
      // v9 (issue #390): the effort scale preference rides along.
      effortScale: 'RPE',
      deloadUntil: '2026-07-05T00:00:00.000Z',
      activeGymName: 'Basement',
    });

    const pullup = dump.exercises.find((e: { name: string }) => e.name === 'Pull-up');
    expect(pullup.usesBodyweight).toBe(true);
    expect(pullup.equipmentType).toBe('BODYWEIGHT');
    // v7 (issue #404): the favourite flag rides along.
    expect(pullup.isFavorite).toBe(false);
    expect(dump.exercises.find((e: { name: string }) => e.name === 'Bench Press').isFavorite).toBe(
      true,
    );
    expect(dump.gyms).toEqual([
      {
        name: 'Basement',
        dumbbellWeights: [10, 12, 14, 16, 19],
        plateWeights: [1.25, 2.5, 5, 10, 20],
        barWeights: [20],
        equipment: [
          {
            name: 'Competition bench station',
            equipmentType: 'BARBELL',
            description: 'Flat bench with uprights and safety arms.',
            manufacturer: 'GymCo',
            modelName: 'Bench Pro',
            quantity: 2,
            weightOptions: [20, 40, 60, 80, 100],
            imageUrl: null,
            imageMimeType: 'image/png',
            imageBase64: EQUIPMENT_PNG_BASE64,
            exerciseNames: ['Bench Press'],
          },
        ],
        exerciseConfigs: [{ exerciseName: 'Running', isAvailable: false, weightOptions: [] }],
      },
    ]);
    expect(dump.sessions[0].gymName).toBe('Basement');

    const sets = dump.sessions[0].sets as Array<Record<string, unknown>>;
    const benchSet = sets.find((s) => s.exerciseName === 'Bench Press' && s.block == null);
    // v8 (issue #429): the block of a repeated lift rides along.
    expect(sets.find((s) => s.exerciseName === 'Bench Press' && s.block === 1)).toMatchObject({
      weight: 60,
      reps: 10,
    });
    expect(benchSet).toMatchObject({
      gymEquipmentName: 'Competition bench station',
      equipmentNameSnapshot: 'Competition bench station',
      equipmentLoadSnapshot: {
        version: 1,
        equipmentType: 'BARBELL',
        manufacturer: 'GymCo',
        modelName: 'Bench Pro',
        weightOptions: [20, 40, 60, 80, 100],
      },
    });
    const cardio = sets.find((s) => s.exerciseName === 'Running');
    expect(cardio).toMatchObject({ durationSec: 1800, distanceM: 5000, avgHr: 152, maxHr: 181 });

    const peGroups = dump.programs[0].workouts[0].exercises.map(
      (pe: { supersetGroup: number | null }) => pe.supersetGroup,
    );
    expect(peGroups).toEqual([1, 1]);

    expect(dump.exerciseGoals).toEqual([
      {
        exerciseName: 'Bench Press',
        targetWeight: 120,
        targetReps: 5,
        createdAt: '2026-05-15T09:00:00.000Z',
        achievedAt: '2026-06-01T10:10:00.000Z',
      },
    ]);
    expect(dump.bodyweightEntries).toHaveLength(2);
    expect(dump.readinessCheckins).toEqual([
      {
        readiness: 4,
        sleepQuality: 3,
        soreness: { QUADS: 4, CHEST: 2 },
        note: 'legs heavy',
        createdAt: '2026-06-01T09:00:00.000Z',
      },
    ]);
    expect(dump.conversations).toHaveLength(1);
    expect(dump.conversations[0].messages).toHaveLength(2);
  });

  it('rejects image-heavy exports before materializing an unrestorable backup', async () => {
    const user = await db.user.create({
      data: { email: 'export-budget@test.dev', passwordHash: 'x' },
    });
    const gym = await db.gym.create({
      data: { userId: user.id, name: 'Image-heavy gym' },
    });
    const maxImage = new Uint8Array(5 * 1024 * 1024);
    maxImage.set(EQUIPMENT_PNG);
    await db.gymEquipment.createMany({
      data: Array.from({ length: 8 }, (_, index) => ({
        gymId: gym.id,
        name: 'Image station ' + index,
        equipmentType: 'MACHINE' as const,
        imageData: maxImage,
        imageMimeType: 'image/png',
      })),
    });
    actAs(user.id);
    const materializeGyms = vi.spyOn(db.gym, 'findMany');

    const response = await getBackup();

    expect(response.status).toBe(413);
    expect(materializeGyms).not.toHaveBeenCalled();
    materializeGyms.mockRestore();
    expect(await response.json()).toEqual({
      error:
        'This backup is larger than the maximum restorable backup size. Reduce uploaded gym equipment images and try again.',
    });
  });
});

describe('POST /api/backup - restore round trip (issue #168)', () => {
  it('restores an export losslessly into a second user, ownership-scoped', async () => {
    const userA = await seedFullUser('a@test.dev');
    actAs(userA.id);
    const dumpA = await (await getBackup()).json();
    const countsA = await countsFor(userA.id);

    const userB = await db.user.create({
      data: { email: 'b@test.dev', passwordHash: 'x' },
    });
    actAs(userB.id);
    const res = await postBackup(jsonReq({ payload: dumpA, confirmReplace: true }));
    expect(res.status).toBe(200);

    // Field-for-field lossless round trip (ids regenerated, so compare the
    // re-export of user B against user A's export).
    const dumpB = await (await getBackup()).json();
    expect(comparable(dumpB)).toEqual(comparable(dumpA));

    // Ownership-scoped: user A's data is untouched, user B owns a full copy.
    expect(await countsFor(userA.id)).toEqual(countsA);
    expect(await countsFor(userB.id)).toEqual(countsA);

    // JSON null convention is preserved by restore: a set with no equipment
    // snapshot stores JSON null, not SQL NULL, matching the normal set writer.
    const [restoredNullState] = await db.$queryRaw<
      Array<{ isDbNull: boolean; isJsonNull: boolean }>
    >`
      SELECT
        s."equipmentLoadSnapshot" IS NULL AS "isDbNull",
        s."equipmentLoadSnapshot" = 'null'::jsonb AS "isJsonNull"
      FROM "Set" s
      JOIN "Session" sess ON sess."id" = s."sessionId"
      JOIN "Exercise" e ON e."id" = s."exerciseId"
      WHERE sess."userId" = ${userB.id} AND e."name" = 'Running'
      LIMIT 1
    `;
    expect(restoredNullState).toEqual({ isDbNull: false, isJsonNull: true });

    // The goal was re-linked to user B's own copy of the exercise.
    const goalB = await db.exerciseGoal.findFirst({
      where: { userId: userB.id },
      include: { exercise: true },
    });
    expect(goalB?.exercise.userId).toBe(userB.id);
    expect(goalB?.exercise.name).toBe('Bench Press');
    // The favourite flag was restored (v7, issue #404).
    expect(goalB?.exercise.isFavorite).toBe(true);
    const pullupB = await db.exercise.findFirst({ where: { userId: userB.id, name: 'Pull-up' } });
    expect(pullupB?.isFavorite).toBe(false);

    // The profile (including deload state) was restored onto user B.
    const profileB = await db.user.findUnique({ where: { id: userB.id } });
    expect(profileB?.displayName).toBe('Julien');
    expect(profileB?.unit).toBe('LB');
    expect(profileB?.distanceUnit).toBe('KM');
    expect(profileB?.effortScale).toBe('RPE');
    expect(profileB?.bodyweightGoalKg).toBe(78);
    expect(profileB?.deloadUntil?.toISOString()).toBe('2026-07-05T00:00:00.000Z');
    const activeGymB = await db.gym.findFirst({ where: { id: profileB?.activeGymId ?? '' } });
    expect(activeGymB?.name).toBe('Basement');
    expect(profileB?.email).toBe('b@test.dev');
  });

  it('restores a block kept after its back-off row was removed, unchanged (issue #475)', async () => {
    // Reachable state: log a BBB day, then remove the back-off row. The seed's
    // Upper A holds the bench once but keeps its block 1 set. Every reader
    // normalizes at read time, so the restore keeps the stored block exactly.
    const userA = await seedFullUser('blocks-a@test.dev');
    actAs(userA.id);
    const dump = await (await getBackup()).json();

    const userB = await db.user.create({ data: { email: 'blocks-b@test.dev', passwordHash: 'x' } });
    actAs(userB.id);
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const bench = await db.set.findMany({
      where: { session: { userId: userB.id, workout: { name: 'Upper A' } }, exercise: { name: 'Bench Press' } },
      orderBy: { block: 'asc' },
      select: { block: true, weight: true },
    });
    expect(
      await db.programExercise.count({
        where: { workout: { name: 'Upper A', program: { userId: userB.id } }, exercise: { name: 'Bench Press' } },
      }),
    ).toBe(1);
    expect(bench).toEqual([
      { block: 1, weight: 60 },
      { block: null, weight: 100 },
    ]);
  });

  it('still restores a version 1 backup (fields and models added in v2 absent)', async () => {
    const user = await db.user.create({
      data: { email: 'v1@test.dev', passwordHash: 'x', displayName: 'Keep Me' },
    });
    actAs(user.id);

    // Shape produced by the pre-#168 route: no profile, no v2 models, sets
    // and program exercises without the v2 fields.
    const v1Payload = {
      version: 1,
      exportedAt: '2026-01-01T00:00:00.000Z',
      user: { email: 'v1@test.dev', createdAt: '2025-01-01T00:00:00.000Z' },
      exercises: [
        {
          name: 'Squat',
          muscleGroup: 'QUADS',
          category: 'COMPOUND',
          defaultRestSec: 180,
          notes: null,
        },
      ],
      programs: [
        {
          name: 'Old Block',
          description: null,
          phase: 'base',
          isActive: false,
          startDate: '2025-11-01T00:00:00.000Z',
          endDate: null,
          workouts: [
            {
              name: 'Legs',
              dayOfWeek: 2,
              order: 1,
              exercises: [
                {
                  exerciseName: 'Squat',
                  order: 1,
                  targetSets: 4,
                  targetRepsMin: 5,
                  targetRepsMax: 8,
                  targetRIR: 1,
                  restSec: 180,
                  tempo: null,
                  notes: null,
                },
              ],
            },
          ],
        },
      ],
      sessions: [
        {
          programName: 'Old Block',
          workoutName: 'Legs',
          startedAt: '2025-11-03T10:00:00.000Z',
          finishedAt: null,
          notes: null,
          sets: [
            {
              exerciseName: 'Squat',
              setNumber: 1,
              weight: 140,
              reps: 5,
              rir: 1,
              notes: null,
              isWarmup: false,
              isDropSet: false,
              completedAt: '2025-11-03T10:15:00.000Z',
            },
          ],
        },
      ],
      coachSessions: [],
    };

    const res = await postBackup(jsonReq({ payload: v1Payload, confirmReplace: true }));
    expect(res.status).toBe(200);

    const counts = await countsFor(user.id);
    expect(counts.exercises).toBe(1);
    expect(counts.programs).toBe(1);
    expect(counts.sets).toBe(1);
    expect(counts.goals).toBe(0);
    expect(counts.bodyweightEntries).toBe(0);
    expect(counts.readinessCheckins).toBe(0);
    expect(counts.conversations).toBe(0);

    // v2 fields default to their pre-#168 values.
    const squat = await db.exercise.findFirst({ where: { userId: user.id } });
    expect(squat?.usesBodyweight).toBe(false);
    // v7 field: an older backup imports with no favourites.
    expect(squat?.isFavorite).toBe(false);
    const pe = await db.programExercise.findFirst({
      where: { workout: { program: { userId: user.id } } },
    });
    expect(pe?.supersetGroup).toBeNull();
    const set = await db.set.findFirst({ where: { session: { userId: user.id } } });
    expect(set?.durationSec).toBeNull();
    expect(set?.avgHr).toBeNull();
    expect(set?.maxHr).toBeNull();

    // No profile in a v1 file: the account's profile is left alone.
    const profile = await db.user.findUnique({ where: { id: user.id } });
    expect(profile?.displayName).toBe('Keep Me');
  });
});

describe('POST /api/backup - malformed and oversized input (issue #168)', () => {
  it('rejects out-of-bounds values without touching existing data', async () => {
    const user = await seedFullUser('victim@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    dump.sessions[0].sets[0].avgHr = 999; // out of the 40..250 range
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(400);

    // Validation failed before the transaction: nothing was deleted.
    expect(await countsFor(user.id)).toEqual(before);
  });

  it('rejects an out-of-bounds max HR without touching existing data (issue #203)', async () => {
    const user = await seedFullUser('victim-maxhr@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    dump.sessions[0].sets[0].maxHr = 999; // out of the 40..250 range
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(400);
    expect(await countsFor(user.id)).toEqual(before);
  });

  it('rejects an out-of-range date as a clean 400, not a Prisma 500', async () => {
    const user = await seedFullUser('victim-date@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    // Year 275760 parses in JS Date but is far outside PostgreSQL's range;
    // it must be rejected by validation, not 500 deep in Prisma.
    dump.sessions[0].startedAt = '+275760-09-13T00:00:00.000Z';
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(400);
    expect(await countsFor(user.id)).toEqual(before);
  });

  it('keeps the account effort scale when a version 8 backup has none (issue #390)', async () => {
    // seedFullUser sets RPE, so a restore that fell back to the column default
    // (RIR) instead of leaving the account alone would show here.
    const user = await seedFullUser('v8-scale@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();

    dump.version = 8;
    delete dump.profile.effortScale;
    // A value that differs from the seed, to see the profile being restored.
    dump.profile.displayName = 'Restored From V8';
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.effortScale).toBe('RPE');
    // The rest of the profile was still restored from the file.
    expect(after?.displayName).toBe('Restored From V8');
  });

  // Issue #562 (v11): the heart rate of an attached watch recording rides on
  // the session, both ways.
  it('round-trips the session heart rate into another account (issue #562)', async () => {
    const user = await seedFullUser('hr-source@test.dev');
    const hrTrack = [
      { t: 0, hr: 96 },
      { t: 60, hr: 131 },
      { t: 120, hr: 165 },
    ];
    const first = await db.session.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { startedAt: 'asc' },
    });
    await db.session.update({
      where: { id: first.id },
      data: { avgHr: 118, maxHr: 165, hrTrack },
    });
    actAs(user.id);
    const dump = await (await getBackup()).json();
    const exported = dump.sessions.find(
      (s: { startedAt: string }) => s.startedAt === first.startedAt.toISOString(),
    );
    expect(exported).toMatchObject({ avgHr: 118, maxHr: 165, hrTrack });

    const target = await db.user.create({ data: { email: 'hr-target@test.dev', passwordHash: 'x' } });
    actAs(target.id);
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const restored = await db.session.findFirstOrThrow({
      where: { userId: target.id, startedAt: first.startedAt },
    });
    expect(restored.avgHr).toBe(118);
    expect(restored.maxHr).toBe(165);
    expect(restored.hrTrack).toEqual(hrTrack);
    // A session without an attachment stays without one.
    const others = await db.session.findMany({
      where: { userId: target.id, NOT: { id: restored.id } },
    });
    for (const s of others) {
      expect(s.avgHr).toBeNull();
      expect(s.maxHr).toBeNull();
      expect(s.hrTrack).toBeNull();
    }
    expect(comparable(await (await getBackup()).json())).toEqual(comparable(dump));
  });

  // Issue #576 (v13): the heart rate of a set read from the attached watch
  // recording rides on the set, both ways, next to the logged heart rate.
  it('round-trips the per-set watch heart rate into another account (issue #576)', async () => {
    const user = await seedFullUser('set-hr-source@test.dev');
    const set = await db.set.findFirstOrThrow({
      where: { session: { userId: user.id } },
      orderBy: [{ completedAt: 'asc' }, { id: 'asc' }],
    });
    await db.set.update({ where: { id: set.id }, data: { watchAvgHr: 131, watchMaxHr: 152 } });
    actAs(user.id);
    const dump = await (await getBackup()).json();
    expect(dump.version).toBe(18);
    const exportedSets = dump.sessions.flatMap(
      (s: { sets: Array<{ watchAvgHr: number | null; watchMaxHr: number | null }> }) => s.sets,
    );
    expect(
      exportedSets.filter((s: { watchAvgHr: number | null }) => s.watchAvgHr === 131),
    ).toHaveLength(1);

    const target = await db.user.create({
      data: { email: 'set-hr-target@test.dev', passwordHash: 'x' },
    });
    actAs(target.id);
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const restored = await db.set.findMany({ where: { session: { userId: target.id } } });
    expect(restored.length).toBe(exportedSets.length);
    const withWatch = restored.filter((s) => s.watchAvgHr != null || s.watchMaxHr != null);
    expect(withWatch).toHaveLength(1);
    expect(withWatch[0]).toMatchObject({
      watchAvgHr: 131,
      watchMaxHr: 152,
      // The logged heart rate columns are carried separately, unchanged.
      avgHr: set.avgHr,
      maxHr: set.maxHr,
      weight: set.weight,
      reps: set.reps,
    });
    expect(comparable(await (await getBackup()).json())).toEqual(comparable(dump));
  });

  // Issue #632 (v17): the importKey of a session an agent logged through MCP
  // log_session rides along, so a retried import after a restore finds it.
  it('round-trips the MCP importKey, and restoring twice keeps one session per key', async () => {
    const user = await seedFullUser('import-key-source@test.dev');
    const first = await db.session.findFirstOrThrow({
      where: { userId: user.id },
      orderBy: { startedAt: 'asc' },
    });
    await db.session.update({ where: { id: first.id }, data: { importKey: 'sheet-2026-12-01' } });
    actAs(user.id);
    const dump = await (await getBackup()).json();
    expect(dump.version).toBe(18);
    expect(
      dump.sessions.filter((s: { importKey: string | null }) => s.importKey === 'sheet-2026-12-01'),
    ).toHaveLength(1);

    const target = await db.user.create({
      data: { email: 'import-key-target@test.dev', passwordHash: 'x' },
    });
    actAs(target.id);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
      expect(res.status).toBe(200);
    }
    const restored = await db.session.findMany({
      where: { userId: target.id, importKey: 'sheet-2026-12-01' },
    });
    expect(restored).toHaveLength(1);
    expect(restored[0]!.startedAt).toEqual(first.startedAt);
    // The source account keeps its own session: the key is unique per user.
    expect(
      await db.session.count({ where: { userId: user.id, importKey: 'sheet-2026-12-01' } }),
    ).toBe(1);
    expect(comparable(await (await getBackup()).json())).toEqual(comparable(dump));
  });

  it('keeps a repeated importKey on the first session only instead of failing the restore (issue #632)', async () => {
    const user = await seedFullUser('import-key-dup@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();
    const [session] = dump.sessions as Array<{ startedAt: string; importKey: string | null }>;
    session!.importKey = 'sheet-dup';
    dump.sessions.push({
      ...session!,
      startedAt: new Date(new Date(session!.startedAt).getTime() - 86_400_000).toISOString(),
    });
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const keyed = await db.session.findMany({ where: { userId: user.id, importKey: 'sheet-dup' } });
    expect(keyed).toHaveLength(1);
    expect(keyed[0]!.startedAt.toISOString()).toBe(session!.startedAt);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(dump.sessions.length);
  });

  it('rejects an importKey outside the log_session bounds, existing data untouched (issue #632)', async () => {
    const user = await seedFullUser('import-key-bad@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();
    const before = await db.session.count({ where: { userId: user.id } });
    dump.sessions[0].importKey = 'has spaces';
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(400);
    expect(await db.session.count({ where: { userId: user.id } })).toBe(before);
  });

  // Issue #611 (v18): the generated sessions program keeps its marker and
  // its workouts their draft ids, so a restore neither loses the program nor
  // makes the generated workouts permanent.
  async function seedGeneratedSessions(userId: string) {
    return db.program.create({
      data: {
        userId,
        name: 'Generated sessions',
        phase: 'General',
        isActive: false,
        kind: 'GENERATED_SESSIONS',
        workouts: {
          create: [
            { name: 'Today push', order: 1, draftId: '3f2b8c1e-6d4a-4b7e-9f1a-2c3d4e5f6a7b' },
            { name: 'Added by hand', order: 2 },
          ],
        },
      },
      include: { workouts: true },
    });
  }

  it('round-trips the generated sessions program and its draft ids, idempotently (issue #611)', async () => {
    const user = await seedFullUser('generated-source@test.dev');
    await seedGeneratedSessions(user.id);
    actAs(user.id);
    const dump = await (await getBackup()).json();
    expect(dump.version).toBe(18);
    const generated = dump.programs.find((p: { kind: string }) => p.kind === 'GENERATED_SESSIONS');
    expect(generated.workouts.map((w: { draftId: string | null }) => w.draftId)).toEqual([
      '3f2b8c1e-6d4a-4b7e-9f1a-2c3d4e5f6a7b',
      null,
    ]);
    expect(
      dump.programs.filter((p: { kind: string }) => p.kind === 'STANDARD').length,
    ).toBeGreaterThan(0);

    const target = await db.user.create({
      data: { email: 'generated-target@test.dev', passwordHash: 'x' },
    });
    actAs(target.id);
    for (let attempt = 0; attempt < 2; attempt++) {
      const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
      expect(res.status).toBe(200);
    }
    const programs = await db.program.findMany({
      where: { userId: target.id, kind: 'GENERATED_SESSIONS' },
      include: { workouts: { orderBy: { order: 'asc' } } },
    });
    expect(programs).toHaveLength(1);
    expect(programs[0]!.workouts.map((w) => [w.name, w.draftId])).toEqual([
      ['Today push', '3f2b8c1e-6d4a-4b7e-9f1a-2c3d4e5f6a7b'],
      ['Added by hand', null],
    ]);
    expect(comparable(await (await getBackup()).json())).toEqual(comparable(dump));
  });

  it('restores a version 17 backup without kind or draft id as before (issue #611)', async () => {
    const user = await seedFullUser('generated-v17@test.dev');
    await seedGeneratedSessions(user.id);
    actAs(user.id);
    const dump = await (await getBackup()).json();
    dump.version = 17;
    for (const p of dump.programs) {
      delete p.kind;
      for (const w of p.workouts) delete w.draftId;
    }
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const programs = await db.program.findMany({
      where: { userId: user.id },
      include: { workouts: true },
    });
    expect(programs.length).toBe(dump.programs.length);
    for (const p of programs) {
      expect(p.kind).toBe('STANDARD');
      for (const w of p.workouts) expect(w.draftId).toBeNull();
    }
  });

  it('keeps one generated program and drops stray or repeated draft ids instead of failing (issue #611)', async () => {
    const user = await seedFullUser('generated-edited@test.dev');
    await seedGeneratedSessions(user.id);
    actAs(user.id);
    const dump = await (await getBackup()).json();
    const generated = dump.programs.find((p: { kind: string }) => p.kind === 'GENERATED_SESSIONS');
    const draftId = generated.workouts[0].draftId;
    // A repeated draft id inside the generated program.
    generated.workouts.push({ ...generated.workouts[0], name: 'Today push again', order: 3 });
    // A second program marked as generated, listed after the first one.
    dump.programs.push({ ...generated, name: 'Second generated' });
    // A draft id on a standard program.
    const standard = dump.programs.find((p: { kind: string }) => p.kind === 'STANDARD');
    standard.workouts[0].draftId = '0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d';

    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const marked = await db.program.findMany({
      where: { userId: user.id, kind: 'GENERATED_SESSIONS' },
      include: { workouts: { orderBy: { order: 'asc' } } },
    });
    expect(marked).toHaveLength(1);
    expect(marked[0]!.name).toBe('Generated sessions');
    expect(marked[0]!.workouts.map((w) => [w.name, w.draftId])).toEqual([
      ['Today push', draftId],
      ['Added by hand', null],
      ['Today push again', null],
    ]);
    const others = await db.workout.findMany({
      where: { program: { userId: user.id, kind: 'STANDARD' } },
    });
    expect(others.length).toBeGreaterThan(0);
    for (const w of others) expect(w.draftId).toBeNull();
  });

  it('rejects an unknown program kind or a malformed draft id, existing data untouched (issue #611)', async () => {
    const user = await seedFullUser('generated-bad@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();
    const before = await db.program.count({ where: { userId: user.id } });
    for (const mutate of [
      (d: typeof dump) => {
        d.programs[0].kind = 'SECRET';
      },
      (d: typeof dump) => {
        d.programs[0].workouts[0].draftId = 'not-a-uuid';
      },
      (d: typeof dump) => {
        d.programs[0].workouts[0].draftId = 'x'.repeat(10_000);
      },
    ]) {
      const edited = structuredClone(dump);
      mutate(edited);
      const res = await postBackup(jsonReq({ payload: edited, confirmReplace: true }));
      expect(res.status).toBe(400);
      expect(await db.program.count({ where: { userId: user.id } })).toBe(before);
      expect(await db.program.count({ where: { userId: user.id, kind: 'STANDARD' } })).toBe(before);
    }
  });

  it('still imports a version 12 backup without the per-set heart rate (issue #576)', async () => {
    const user = await seedFullUser('set-hr-v12@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();
    dump.version = 12;
    for (const s of dump.sessions) {
      for (const set of s.sets) {
        delete set.watchAvgHr;
        delete set.watchMaxHr;
      }
    }
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const sets = await db.set.findMany({ where: { session: { userId: user.id } } });
    expect(sets.length).toBeGreaterThan(0);
    for (const set of sets) {
      expect(set.watchAvgHr).toBeNull();
      expect(set.watchMaxHr).toBeNull();
    }
  });

  it('rejects an out-of-bounds per-set heart rate, existing data untouched (issue #576)', async () => {
    const user = await seedFullUser('set-hr-victim@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();
    for (const bad of [{ watchAvgHr: 39 }, { watchAvgHr: 120.5 }, { watchMaxHr: 251 }]) {
      const payload = structuredClone(dump);
      const withSets = payload.sessions.find((s: { sets: unknown[] }) => s.sets.length > 0);
      Object.assign(withSets.sets[0], bad);
      const res = await postBackup(jsonReq({ payload, confirmReplace: true }));
      expect(res.status).toBe(400);
      expect(await countsFor(user.id)).toEqual(before);
    }
  });

  it('still imports a version 10 backup without the session heart rate (issue #562)', async () => {
    const user = await seedFullUser('hr-v10@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();
    dump.version = 10;
    for (const s of dump.sessions) {
      delete s.avgHr;
      delete s.maxHr;
      delete s.hrTrack;
    }
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const sessions = await db.session.findMany({ where: { userId: user.id } });
    expect(sessions.length).toBe(dump.sessions.length);
    for (const s of sessions) {
      expect(s.avgHr).toBeNull();
      expect(s.hrTrack).toBeNull();
    }
  });

  it('rejects an out-of-bounds session heart rate without touching existing data (issue #562)', async () => {
    const user = await seedFullUser('hr-victim@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    for (const bad of [
      { avgHr: 300 },
      { maxHr: 12 },
      { hrTrack: [{ t: 0, hr: 999 }] },
      { hrTrack: [{ t: -5, hr: 120 }] },
      { hrTrack: Array.from({ length: 501 }, (_, t) => ({ t, hr: 120 })) },
    ]) {
      const payload = structuredClone(dump);
      Object.assign(payload.sessions[0], bad);
      const res = await postBackup(jsonReq({ payload, confirmReplace: true }));
      expect(res.status).toBe(400);
    }
    expect(await countsFor(user.id)).toEqual(before);
  });

  it('keeps the account distance unit when a version 13 backup has none (issue #582)', async () => {
    // seedFullUser sets KM on a pounds account, so a restore that cleared the
    // column (automatic: miles) instead of leaving it alone would show here.
    const user = await seedFullUser('v13-distance@test.dev');
    actAs(user.id);
    const dump = await (await getBackup()).json();

    dump.version = 13;
    delete dump.profile.distanceUnit;
    dump.profile.displayName = 'Restored From V13';
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.distanceUnit).toBe('KM');
    expect(after?.displayName).toBe('Restored From V13');
  });

  it('restores an automatic distance unit as automatic (issue #582)', async () => {
    const source = await seedFullUser('auto-distance-a@test.dev');
    await db.user.update({ where: { id: source.id }, data: { distanceUnit: null } });
    actAs(source.id);
    const dump = await (await getBackup()).json();
    expect(dump.profile.distanceUnit).toBeNull();

    // The importing account had an explicit unit: the backup's null wins.
    const target = await db.user.create({
      data: { email: 'auto-distance-b@test.dev', passwordHash: 'x', distanceUnit: 'MI' },
    });
    actAs(target.id);
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);
    const after = await db.user.findUnique({ where: { id: target.id } });
    expect(after?.distanceUnit).toBeNull();
    // The source account is untouched by another account's import.
    const sourceAfter = await db.user.findUnique({ where: { id: source.id } });
    expect(sourceAfter?.distanceUnit).toBeNull();
    expect(sourceAfter?.unit).toBe('LB');
  });

  it('rejects an unknown distance unit without touching existing data (issue #582)', async () => {
    const user = await seedFullUser('victim-distance@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    for (const bad of ['mi', 'MILES', 5]) {
      const payload = structuredClone(dump);
      payload.profile.distanceUnit = bad;
      const res = await postBackup(jsonReq({ payload, confirmReplace: true }));
      expect(res.status).toBe(400);
    }

    expect(await countsFor(user.id)).toEqual(before);
    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.distanceUnit).toBe('KM');
  });

  it('rejects an unknown effort scale without touching existing data (issue #390)', async () => {
    const user = await seedFullUser('victim-scale@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();

    dump.profile.effortScale = 'BORG';
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(400);

    expect(await countsFor(user.id)).toEqual(before);
    const after = await db.user.findUnique({ where: { id: user.id } });
    expect(after?.effortScale).toBe('RPE');
  });

  it('rejects a non-JSON body and a missing confirmReplace', async () => {
    const user = await seedFullUser('victim2@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);

    const notJson = await postBackup(
      new Request('http://test.local/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not json {{{',
      }),
    );
    expect(notJson.status).toBe(400);

    const dump = await (await getBackup()).json();
    const noConfirm = await postBackup(jsonReq({ payload: dump, confirmReplace: false }));
    expect(noConfirm.status).toBe(400);

    expect(await countsFor(user.id)).toEqual(before);
  });

  it('rolls back the whole restore when a row fails mid-transaction', async () => {
    const user = await seedFullUser('victim3@test.dev');
    actAs(user.id);
    const before = await countsFor(user.id);
    const dump = await (await getBackup()).json();
    const pristine = JSON.parse(JSON.stringify(dump));

    // Passes Zod but violates the (userId, name) unique constraint during the
    // restore: the transaction must roll back, leaving the user's previous
    // data fully intact (not wiped, not partially replaced).
    dump.exercises.push({ ...dump.exercises[0] });
    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(409);

    expect(await countsFor(user.id)).toEqual(before);
    const dumpAfter = await (await getBackup()).json();
    expect(comparable(dumpAfter)).toEqual(comparable(pristine));
  });

  it('purges the MCP backfill audits of the sets it replaces, and only those', async () => {
    const user = await seedFullUser('audited@test.dev');
    const other = await db.user.create({
      data: { email: 'bystander@test.dev', passwordHash: 'x' },
    });
    const oldSet = await db.set.findFirstOrThrow({ where: { session: { userId: user.id } } });
    const auditData = {
      gymId: 'gym-before-restore',
      exerciseId: oldSet.exerciseId,
      equipmentId: 'equipment-before-restore',
      setIds: [oldSet.id],
      equipmentSnapshot: { gymEquipmentId: 'equipment-before-restore' },
    };
    await db.mcpHistoricalEquipmentBackfillAudit.create({
      data: { ...auditData, userId: user.id },
    });
    await db.mcpHistoricalEquipmentBackfillAudit.create({
      data: { ...auditData, userId: other.id },
    });
    actAs(user.id);
    const dump = await (await getBackup()).json();

    // A restore that fails mid-transaction rolls the purge back with the rest.
    const broken = JSON.parse(JSON.stringify(dump));
    broken.exercises.push({ ...broken.exercises[0] });
    expect((await postBackup(jsonReq({ payload: broken, confirmReplace: true }))).status).toBe(409);
    expect(await db.mcpHistoricalEquipmentBackfillAudit.count({ where: { userId: user.id } })).toBe(
      1,
    );

    const res = await postBackup(jsonReq({ payload: dump, confirmReplace: true }));
    expect(res.status).toBe(200);

    // The audited set id no longer exists, so its audit is gone with it...
    expect(await db.set.findUnique({ where: { id: oldSet.id } })).toBeNull();
    expect(await db.mcpHistoricalEquipmentBackfillAudit.count({ where: { userId: user.id } })).toBe(
      0,
    );
    // ...while another user's audit trail is untouched.
    expect(
      await db.mcpHistoricalEquipmentBackfillAudit.count({ where: { userId: other.id } }),
    ).toBe(1);
  });

  it('rejects an oversized body with 413 while reading it', async () => {
    const user = await db.user.create({
      data: { email: 'big@test.dev', passwordHash: 'x' },
    });
    actAs(user.id);

    // 50 MiB cap: a body just past it must be cut off during the read.
    const oversized = '{"payload": "' + 'x'.repeat(50 * 1024 * 1024) + '"}';
    const res = await postBackup(
      new Request('http://test.local/api/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: oversized,
      }),
    );
    expect(res.status).toBe(413);
  });

  it('rejects an array past its cap (oversized backup shape)', async () => {
    const user = await db.user.create({
      data: { email: 'flood@test.dev', passwordHash: 'x' },
    });
    actAs(user.id);

    const entries = Array.from({ length: 20001 }, (_, i) => ({
      weightKg: 80,
      measuredAt: new Date(1700000000000 + i * 1000).toISOString(),
      note: null,
    }));
    const res = await postBackup(
      jsonReq({
        payload: {
          version: 2,
          exercises: [],
          programs: [],
          sessions: [],
          bodyweightEntries: entries,
        },
        confirmReplace: true,
      }),
    );
    expect(res.status).toBe(400);
    expect(await db.bodyweightEntry.count({ where: { userId: user.id } })).toBe(0);
  });
});

describe('POST /api/backup - gym normalization on import (issue #286)', () => {
  it('normalizes gym weight arrays and skips duplicate gym names instead of failing', async () => {
    const user = await db.user.create({
      data: { email: 'gyms@test.dev', passwordHash: 'x' },
    });
    actAs(user.id);

    // Hand-edited file: unsorted / duplicated / over-precise weights, and the
    // same gym name twice (which the @@unique([userId, name]) constraint would
    // otherwise reject, aborting the whole restore).
    const res = await postBackup(
      jsonReq({
        payload: {
          version: 3,
          profile: { activeGymName: 'Home' },
          exercises: [
            {
              name: 'Bench Press',
              muscleGroup: 'CHEST',
              category: 'COMPOUND',
              defaultRestSec: 120,
            },
          ],
          programs: [],
          sessions: [],
          gyms: [
            {
              name: ' Home ',
              dumbbellWeights: [20, 10, 12.499, 10],
              plateWeights: [],
              barWeights: [20],
              exerciseConfigs: [
                {
                  exerciseName: 'Bench Press',
                  isAvailable: true,
                  weightOptions: [60, 40, 60],
                },
              ],
            },
            {
              name: 'Home',
              dumbbellWeights: [5],
              plateWeights: [],
              barWeights: [],
              exerciseConfigs: [],
            },
          ],
        },
        confirmReplace: true,
      }),
    );
    expect(res.status).toBe(200);

    const gyms = await db.gym.findMany({
      where: { userId: user.id },
      include: { exerciseConfigs: true },
    });
    expect(gyms).toHaveLength(1);
    const gym = gyms[0]!;
    // First occurrence wins, with the same normalization the gym API applies.
    expect(gym.name).toBe('Home');
    expect(gym.dumbbellWeights).toEqual([10, 12.5, 20]);
    expect(gym.barWeights).toEqual([20]);
    expect(gym.exerciseConfigs[0]!.weightOptions).toEqual([40, 60]);

    // The active gym still resolves to the surviving row.
    const profile = await db.user.findUnique({ where: { id: user.id } });
    expect(profile?.activeGymId).toBe(gym.id);
  });
});
