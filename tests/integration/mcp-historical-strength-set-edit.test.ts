import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { afterEach, expect, it } from 'vitest';
import { db } from '@/lib/db';
import { createGymCoachMcpServer } from '@/lib/mcp/server';
import { MCP_LEGACY_WRITE_SCOPES, type McpScope } from '@/lib/mcp/scopes';

const tool = 'edit_historical_strength_set';
const clients: Client[] = [];
const servers: ReturnType<typeof createGymCoachMcpServer>[] = [];
let token = 0;
afterEach(async () => {
  await Promise.allSettled(clients.splice(0).map((client) => client.close()));
  await Promise.allSettled(servers.splice(0).map((server) => server.close()));
});
async function connect(userId: string, scopes: readonly McpScope[] = ['sessions:edit']) {
  const name = `synthetic-test-${++token}`;
  const client = new Client({ name, version: '1' });
  const server = createGymCoachMcpServer({
    principal: { userId, tokenId: name, scopes },
    baseUrl: 'https://gymcoach.example',
  });
  const [a, b] = InMemoryTransport.createLinkedPair();
  clients.push(client);
  servers.push(server);
  await server.connect(b);
  await client.connect(a);
  return client;
}
async function seed() {
  const user = await db.user.create({
    data: { email: 'correction@example.test', passwordHash: 'synthetic' },
  });
  const exercise = await db.exercise.create({
    data: {
      userId: user.id,
      name: 'Synthetic press',
      muscleGroup: 'SHOULDERS_FRONT',
      category: 'COMPOUND',
    },
  });
  const session = await db.session.create({
    data: {
      userId: user.id,
      startedAt: new Date('2025-01-01T10:00:00Z'),
      finishedAt: new Date('2025-01-01T11:00:00Z'),
    },
  });
  const set = await db.set.create({
    data: {
      sessionId: session.id,
      exerciseId: exercise.id,
      setNumber: 1,
      weight: 30,
      reps: 6,
      rir: 2,
      notes: 'Synthetic note',
      isDropSet: true,
      completedAt: new Date('2025-01-01T10:30:00Z'),
    },
  });
  return {
    user,
    exercise,
    session,
    set,
    args: { sessionId: session.id, setId: set.id, changes: { reps: 8 } },
    read: () => db.set.findUniqueOrThrow({ where: { id: set.id } }),
  };
}
const call = (client: Client, args: Record<string, unknown>) =>
  client.callTool({ name: tool, arguments: args });
const errorText = (r: unknown) => JSON.stringify((r as { content?: unknown }).content);
async function preview(client: Client, args: Record<string, unknown>) {
  const result = await call(client, { ...args, dryRun: true });
  expect(result.isError, errorText(result)).toBeFalsy();
  const payload = result.structuredContent as { previewToken: string; changes: unknown[] };
  expect(payload.previewToken).toMatch(/^[a-f0-9]{64}$/);
  return payload;
}
it('previews set and goal, requires confirmation, preserves omitted fields and refuses replay', async () => {
  const { user, exercise, set, args, read } = await seed();
  const goal = await db.exerciseGoal.create({
    data: { userId: user.id, exerciseId: exercise.id, targetWeight: 30, targetReps: 8 },
  });
  const c = await connect(user.id);
  const plan = await preview(c, args);
  expect(plan.changes).toMatchObject([
    { entity: 'set', fields: { reps: { before: 6, after: 8 } } },
    {
      entity: 'exerciseGoal',
      fields: { achievedAt: { before: null, after: set.completedAt.toISOString() } },
    },
  ]);
  expect(await read()).toEqual(set);
  expect(await db.mcpWriteAudit.count({ where: { userId: user.id } })).toBe(0);
  expect(errorText(await call(c, { ...args, previewToken: plan.previewToken }))).toContain(
    'confirmed: true',
  );
  expect(errorText(await call(c, { ...args, confirmed: true }))).toContain('previewToken');
  const confirmed = { ...args, confirmed: true, previewToken: plan.previewToken };
  expect((await call(c, confirmed)).structuredContent).toMatchObject({ saved: true });
  expect(await read()).toEqual({ ...set, reps: 8 });
  expect((await db.exerciseGoal.findUnique({ where: { id: goal.id } }))?.achievedAt).toEqual(
    set.completedAt,
  );
  expect(errorText(await call(c, confirmed))).toContain('Preview conflict');
  expect(await db.mcpWriteAudit.count({ where: { userId: user.id, tool, outcome: 'OK' } })).toBe(1);
  const same = await preview(c, args);
  expect(same.changes).toEqual([]);
  expect(
    (await call(c, { ...confirmed, previewToken: same.previewToken })).structuredContent,
  ).toMatchObject({ saved: false });
});
it('refuses old scopes and does not reveal a foreign set', async () => {
  const { user, set, args, read } = await seed();
  for (const scopes of [[], ['sessions:write'] as const, MCP_LEGACY_WRITE_SCOPES]) {
    const c = await connect(user.id, scopes);
    expect(errorText(await call(c, { ...args, dryRun: true }))).toContain('sessions:edit');
    expect(errorText(await call(c, { ...args, confirmed: true }))).toContain('sessions:edit');
  }
  const foreign = await db.user.create({
    data: { email: 'foreign@example.test', passwordHash: 'synthetic' },
  });
  const c = await connect(foreign.id);
  const forbidden = await call(c, { ...args, dryRun: true });
  expect(forbidden.isError).toBe(true);
  expect(errorText(forbidden)).toBe(
    errorText(await call(c, { ...args, setId: 'missing', dryRun: true })),
  );
  expect(await read()).toEqual(set);
});
it('binds previews to arguments, current state and connection; an explicit null clears RIR', async () => {
  const { user, set, args, read } = await seed();
  const c = await connect(user.id);
  const other = await connect(user.id);
  const plan = await preview(c, args);
  const confirm = { ...args, confirmed: true, previewToken: plan.previewToken };
  expect(errorText(await call(other, confirm))).toContain('Preview conflict');
  expect(errorText(await call(c, { ...confirm, changes: { reps: 9 } }))).toContain(
    'Preview conflict',
  );
  await db.set.update({ where: { id: set.id }, data: { weight: 40 } });
  expect(errorText(await call(c, confirm))).toContain('Preview conflict');
  const changes = { ...args, changes: { rir: null } };
  const again = await preview(c, changes);
  expect(
    (await call(c, { ...changes, confirmed: true, previewToken: again.previewToken }))
      .structuredContent,
  ).toMatchObject({ saved: true });
  expect(await read()).toEqual({ ...set, weight: 40, rir: null });
});
it('refuses mismatch, live sessions, cardio and invalid field changes', async () => {
  const { user, set, args, session, exercise, read } = await seed();
  const c = await connect(user.id);
  for (const changes of [{}, { reps: -1 }, { weight: null }, { rir: 8 }, { durationSec: 60 }]) {
    expect((await call(c, { ...args, changes, dryRun: true })).isError).toBe(true);
  }
  expect(errorText(await call(c, { ...args, sessionId: 'wrong', dryRun: true }))).toContain(
    'Set not found',
  );
  await db.session.update({ where: { id: session.id }, data: { finishedAt: null } });
  expect(errorText(await call(c, { ...args, dryRun: true }))).toContain('past finished sessions');
  await db.session.update({ where: { id: session.id }, data: { finishedAt: session.finishedAt } });
  await db.exercise.update({ where: { id: exercise.id }, data: { category: 'CARDIO' } });
  expect(errorText(await call(c, { ...args, dryRun: true }))).toContain('Only strength sets');
  expect(await read()).toEqual(set);
});
