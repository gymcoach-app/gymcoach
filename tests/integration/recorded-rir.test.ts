import { expect, it, vi } from 'vitest';
import { GET as exportBackup, POST as restoreBackup } from '@/app/api/backup/route';
import { GET as exportCsv } from '@/app/api/history/csv/route';
import { POST as importCsv } from '@/app/api/import/gymcoach/route';
import { GET as openSession } from '@/app/api/sessions/[id]/route';
import { POST as recordSet } from '@/app/api/sessions/[id]/sets/route';
import { PATCH as editSet } from '@/app/api/sets/[id]/route';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));

const url = 'http://test.local/recorded-rir';
const request = (body: unknown, method = 'POST') =>
  new Request(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });

it('keeps unrecorded, zero, half and whole RIR across reopen, retry, edit, CSV and backup', async () => {
  const source = await db.user.create({ data: { email: 'rir-source@test.invalid', passwordHash: 'stub' } });
  const backupTarget = await db.user.create({ data: { email: 'rir-backup@test.invalid', passwordHash: 'stub' } });
  const csvTarget = await db.user.create({ data: { email: 'rir-csv@test.invalid', passwordHash: 'stub' } });
  vi.mocked(getCurrentUserId).mockResolvedValue(source.id);
  const exercise = await db.exercise.create({
    data: { userId: source.id, name: 'Test squat', muscleGroup: 'QUADS', category: 'COMPOUND' },
  });
  const session = await db.session.create({
    data: { userId: source.id, startedAt: new Date('2026-01-03T10:00:00Z') },
  });
  const values = [undefined, 0, 0.5, 1];
  const payloads = values.map((rir, i) => ({
    exerciseId: exercise.id,
    setNumber: i + 1,
    weight: 70,
    reps: 8,
    notes: 'Set ' + (i + 1),
    clientKey: 'fixture-rir-' + i,
    ...(rir === undefined ? {} : { rir }),
  }));
  const savedIds: string[] = [];
  for (const payload of payloads) {
    const response = await recordSet(request(payload), params(session.id));
    expect(response.status).toBe(201);
    savedIds.push((await response.json()).id);
  }
  expect((await recordSet(request({ ...payloads[0], rir: 0.25 }), params(session.id))).status).toBe(400);
  const reopen = async () => {
    const response = await openSession(new Request(url), params(session.id));
    expect(response.status).toBe(200);
    const data = await response.json() as { sets: Array<{ id: string; setNumber: number; notes: string; reps: number; rir: number | null }> };
    return data.sets.sort((a, b) => a.setNumber - b.setNumber);
  };
  expect((await reopen()).map((row) => row.rir)).toEqual([null, 0, 0.5, 1]);

  await db.session.update({ where: { id: session.id }, data: { finishedAt: new Date('2026-01-03T11:00:00Z') } });
  for (const [i, payload] of payloads.entries()) {
    // A client that lost the original response retries the same key and values.
    const response = await recordSet(request(payload), params(session.id));
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ id: savedIds[i], rir: values[i] ?? null });
  }
  for (const [i, id] of savedIds.entries()) {
    const response = await editSet(request({ amend: true, weight: 70, reps: 9, rir: values[i] ?? null }, 'PATCH'), params(id));
    expect(response.status).toBe(200);
  }
  const expected = values.map((rir, i) => ({ notes: 'Set ' + (i + 1), reps: 9, rir: rir ?? null }));
  expect((await reopen()).map(({ notes, reps, rir }) => ({ notes, reps, rir }))).toEqual(expected);
  const backup = await exportBackup();
  const csv = await exportCsv(new Request(url));
  expect(backup.status).toBe(200);
  expect(csv.status).toBe(200);

  vi.mocked(getCurrentUserId).mockResolvedValue(backupTarget.id);
  expect((await restoreBackup(request({ payload: await backup.json(), confirmReplace: true }))).status).toBe(200);
  vi.mocked(getCurrentUserId).mockResolvedValue(csvTarget.id);
  const csvPayload = await csv.text();
  const imports = await importCsv(request({ mode: 'confirm', csv: csvPayload }));
  expect(imports.status).toBe(200);
  expect((await imports.json()).errorCount).toBe(0);
  for (const userId of [backupTarget.id, csvTarget.id]) {
    const restored = await db.set.findMany({
      where: { session: { userId } }, orderBy: { setNumber: 'asc' }, select: { notes: true, reps: true, rir: true },
    });
    expect(restored).toEqual(expected);
  }
  expect(await db.set.count({ where: { id: { in: savedIds } } })).toBe(4);
});
