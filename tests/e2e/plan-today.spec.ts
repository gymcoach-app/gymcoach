import { test, expect } from '@playwright/test';

// Plan today for me (issues #539, #611): from the session start page, a lifter
// in a gym with dumbbells and no barbell asks for a session, sees the draft
// (nothing saved yet), starts it, lands in the normal session runner, and
// finds the workout saved in the generated sessions program with nothing the
// gym cannot offer. The E2E server runs LLM_PROVIDER=demo, whose draft is
// built from the context the route sends.

test('plan today: generate a session for the selected gym and start it', async ({ page }) => {
  const registerRes = await page.request.post('/api/auth/register', {
    headers: { 'x-forwarded-for': '10.111.6.39' },
    data: {
      displayName: 'Plan Today E2E',
      email: `e2e-plan-today-${Date.now()}@test.dev`,
      password: 'supersecret',
    },
  });
  expect(registerRes.ok()).toBeTruthy();

  const gymRes = await page.request.post('/api/gyms', {
    data: { name: 'E2E Hotel gym', dumbbellWeights: [5, 10, 15, 20], makeActive: true },
  });
  expect(gymRes.ok()).toBeTruthy();
  const programsBefore = await (await page.request.get('/api/programs')).json();
  expect(programsBefore).toHaveLength(0);

  // No active program: the start page still offers the generated session.
  await page.goto('/session/new');
  await expect(page.getByText('Plan today for me')).toBeVisible();
  const planned = page.waitForResponse(
    (res) => res.url().endsWith('/api/coach/today') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Plan my session' }).click();
  const planRes = await planned;
  expect(planRes.status()).toBe(200);
  const draft = (await planRes.json()) as { draftId: string; workout: { name: string } };

  // The draft is shown first, and nothing is saved before Start.
  await expect(page.getByRole('heading', { name: draft.workout.name })).toBeVisible();
  await expect(page.getByText('Nothing is saved until you start this session.')).toBeVisible();
  expect(await (await page.request.get('/api/programs')).json()).toHaveLength(0);

  const started = page.waitForResponse(
    (res) => res.url().endsWith('/api/coach/today/start') && res.request().method() === 'POST',
  );
  await page.getByRole('button', { name: 'Start this session' }).click();
  const startRes = await started;
  expect(startRes.status()).toBe(201);
  const plan = (await startRes.json()) as {
    sessionId: string;
    workoutId: string;
    programId: string;
  };

  // It starts like any workout: the session runner opens on its first exercise.
  await page.waitForURL((url) => url.pathname === `/session/${plan.sessionId}`);
  await expect(page.getByText(/Exercise 1\/\d+ · /)).toBeVisible();

  // Saved in the marked, inactive generated sessions program, holding the one
  // workout.
  const programs = (await (await page.request.get('/api/programs')).json()) as Array<{
    id: string;
    name: string;
    kind: string;
    isActive: boolean;
  }>;
  expect(programs).toHaveLength(1);
  expect(programs[0]).toMatchObject({
    id: plan.programId,
    name: 'Generated sessions',
    kind: 'GENERATED_SESSIONS',
    isActive: false,
  });
  const program = (await (await page.request.get(`/api/programs/${plan.programId}`)).json()) as {
    workouts: Array<{ id: string; exercises: Array<{ exercise: { equipmentType: string } }> }>;
  };
  expect(program.workouts.map((w) => w.id)).toEqual([plan.workoutId]);
  const types = program.workouts[0]!.exercises.map((row) => row.exercise.equipmentType);
  expect(types.length).toBeGreaterThanOrEqual(3);
  // The gym has dumbbells and no bar or plates: no barbell exercise.
  expect(types).not.toContain('BARBELL');
});
