import { expect, it, vi } from 'vitest';
import { GET as exportBackup, POST as restoreBackup } from '@/app/api/backup/route';
import { POST as createGym } from '@/app/api/gyms/route';
import { PUT as updateGym } from '@/app/api/gyms/[id]/route';
import { getCurrentUserId } from '@/lib/auth';
import { db } from '@/lib/db';

vi.mock('@/lib/auth', () => ({ getCurrentUserId: vi.fn() }));

const request = (body: unknown, method = 'POST') =>
  new Request('http://test.local/gym-barbell-compatibility', {
    method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });

it('restores legacy shared lists and newer split bar-and-plate inventories losslessly', async () => {
  const source = await db.user.create({ data: { email: 'plates-source@test.invalid', passwordHash: 'stub' } });
  const target = await db.user.create({ data: { email: 'plates-target@test.invalid', passwordHash: 'stub' } });
  const legacy = { name: 'Test gym', plateWeights: [2.5, 10], barWeights: [15, 20] };
  vi.mocked(getCurrentUserId).mockResolvedValue(source.id);
  const created = await createGym(request(legacy));
  expect(created.status).toBe(201);
  const { id } = await created.json();
  const params = { params: Promise.resolve({ id }) };
  const oldBackup = await (await exportBackup()).json();
  expect(oldBackup.version).toBe(18);
  expect(oldBackup.gyms[0]).toMatchObject(legacy);
  expect(oldBackup.gyms[0]).not.toHaveProperty('barbellCompatibility');
  vi.mocked(getCurrentUserId).mockResolvedValue(target.id);
  expect((await restoreBackup(request({ payload: oldBackup, confirmReplace: true }))).status).toBe(200);
  expect(await db.gym.findFirstOrThrow({ where: { userId: target.id } }))
    .toMatchObject({ ...legacy, barbellCompatibility: null });

  const barbellCompatibility = {
    large: { barsKg: [20], plates: [{ kg: 10, quantity: 4 }, { kg: 2.5, quantity: 0 }] },
    small: { barsKg: [10, 20], plates: [{ kg: 1.25, quantity: null }] },
  };
  vi.mocked(getCurrentUserId).mockResolvedValue(source.id);
  expect((await updateGym(request({ ...legacy, barbellCompatibility }, 'PUT'), params)).status).toBe(200);
  // A client sending only the previous schema does not wipe the split inventory.
  expect((await updateGym(request(legacy, 'PUT'), params)).status).toBe(200);
  const next = await (await exportBackup()).json();
  expect(next.version).toBe(19);
  expect(next.gyms[0]).toMatchObject({ ...legacy, barbellCompatibility });

  vi.mocked(getCurrentUserId).mockResolvedValue(target.id);
  expect((await restoreBackup(request({ payload: next, confirmReplace: true }))).status).toBe(200);
  expect(await db.gym.findFirstOrThrow({ where: { userId: target.id } }))
    .toMatchObject({ ...legacy, barbellCompatibility });
  expect((await updateGym(request({ ...legacy, barbellCompatibility: null }, 'PUT'), params)).status).toBe(404);

  vi.mocked(getCurrentUserId).mockResolvedValue(source.id);
  expect((await updateGym(request({ ...legacy, barbellCompatibility: null }, 'PUT'), params)).status).toBe(200);
  expect(await db.gym.findFirstOrThrow({ where: { userId: source.id } }))
    .toMatchObject({ ...legacy, barbellCompatibility: null });
});
