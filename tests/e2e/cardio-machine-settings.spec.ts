import { test, expect } from '@playwright/test';

// Machine settings of a cardio exercise (issue #558, slice 3): an optional
// speed, incline and resistance level, prescribed in a program and logged in
// the session. The treadmill of the request is added to a workout through the
// editor with "20 min, 5 km/h, 2%, RPE 5"; the editor and the print sheet read
// "20 min · 5 km/h · 2% incline · RPE 5"; the live logger starts its three
// fields from that target; the set is logged with a corrected incline and the
// history shows what was logged. Setup data is seeded through the
// authenticated API (the browser context shares cookies with page.request).

test('a treadmill exercise is prescribed and logged with its speed and incline', async ({
  page,
}) => {
  // Fresh user; a unique X-Forwarded-For keeps this spec in its own register
  // rate-limit bucket. Registering seeds the default catalog, Running included.
  const registerRes = await page.request.post('/api/auth/register', {
    headers: { 'x-forwarded-for': '10.111.5.63' },
    data: {
      displayName: 'Cardio Machine E2E',
      email: `e2e-cardio-machine-${Date.now()}@test.dev`,
      password: 'supersecret',
    },
  });
  expect(registerRes.ok()).toBeTruthy();

  const programRes = await page.request.post('/api/programs', {
    data: { name: 'Cardio Machine Program', phase: 'Base' },
  });
  expect(programRes.ok()).toBeTruthy();
  const program = await programRes.json();
  const workoutRes = await page.request.post(`/api/programs/${program.id}/workouts`, {
    data: { name: 'Treadmill day' },
  });
  expect(workoutRes.ok()).toBeTruthy();
  const workout = await workoutRes.json();

  await page.goto(`/programs/${program.id}`);

  // Add Running through the editor.
  await page.getByRole('button', { name: 'Add an exercise' }).click();
  const dialog = page.getByRole('dialog');
  // A strength row has no machine field.
  await expect(dialog.getByLabel('Sets')).toBeVisible();
  await expect(dialog.getByLabel('Speed (km/h, optional)')).toHaveCount(0);
  await dialog.locator('#exerciseId').click();
  await page.getByRole('option', { name: 'Running', exact: true }).click();

  const speed = dialog.getByLabel('Speed (km/h, optional)');
  const incline = dialog.getByLabel('Incline (%, optional)');
  const resistance = dialog.getByLabel('Resistance level (optional)');
  await expect(speed).toBeVisible();
  await expect(incline).toBeVisible();
  await expect(resistance).toBeVisible();

  // An incline out of bounds is refused in place.
  await dialog.getByLabel('Duration (min)').fill('20');
  await speed.fill('5');
  await incline.fill('50');
  await dialog.getByLabel('Target RPE (1-10, optional)').fill('5');
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(
    dialog.getByText('Enter an incline from -15 to 40 %, or leave it empty.'),
  ).toBeVisible();

  await incline.fill('2');
  const created = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' &&
      /\/api\/workouts\/[^/]+\/program-exercises$/.test(res.url()),
  );
  await dialog.getByRole('button', { name: 'Add', exact: true }).click();
  expect((await created).status()).toBe(201);
  await expect(dialog).toBeHidden();

  // The editor reads the whole target on one line, as in the request.
  const row = page.locator('li:has(button[aria-label="Exercise actions"])').filter({
    hasText: 'Running',
  });
  const plan = '20 min · 5 km/h · 2% incline · RPE 5';
  await expect(row.locator('[data-prescription]')).toHaveText(plan);

  // It is saved: still there after a reload, and the editor shows it again.
  await page.reload();
  await expect(row.locator('[data-prescription]')).toHaveText(plan);
  await row.getByRole('button', { name: 'Exercise actions' }).click();
  await page.getByRole('menuitem', { name: 'Edit' }).click();
  await expect(speed).toHaveValue('5');
  await expect(incline).toHaveValue('2');
  await expect(resistance).toHaveValue('');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await expect(dialog).toBeHidden();

  // The print sheet carries the same plan; its boxes stay duration and distance.
  await page.goto(`/programs/${program.id}/print`);
  await expect(page.getByText(plan)).toBeVisible();
  await expect(page.locator('[data-print-cell]')).toHaveCount(2);

  // The live session shows the plan, and the logger starts from it.
  const sessionRes = await page.request.post('/api/sessions', { data: { workoutId: workout.id } });
  expect(sessionRes.ok()).toBeTruthy();
  const session = await sessionRes.json();
  await page.goto(`/session/${session.id}`);
  await expect(page.getByText('Target: 20 min · 5 km/h · 2% incline', { exact: true })).toBeVisible();
  await expect(page.locator('#cardio-duration')).toHaveValue('20:00');
  const loggedSpeed = page.getByLabel('Speed (km/h)');
  const loggedIncline = page.getByLabel('Incline (%)');
  await expect(loggedSpeed).toHaveValue('5');
  await expect(loggedIncline).toHaveValue('2');
  await expect(page.getByLabel('Level', { exact: true })).toHaveValue('');

  // A setting out of bounds blocks the log.
  await loggedIncline.fill('99');
  await expect(page.getByRole('button', { name: /log the set/i })).toBeDisabled();

  // The belt ended up a little steeper than planned: log what was done.
  await loggedIncline.fill('2.5');
  const logged = page.waitForResponse(
    (res) =>
      res.request().method() === 'POST' && /\/api\/sessions\/[^/]+\/sets$/.test(res.url()),
  );
  await page.getByRole('button', { name: /log the set/i }).click();
  const loggedRes = await logged;
  expect(loggedRes.status()).toBe(201);
  expect(await loggedRes.json()).toMatchObject({
    durationSec: 1200,
    speedKmh: 5,
    inclinePct: 2.5,
    resistanceLevel: null,
  });
  await expect(page.getByText('20:00 · 5 km/h · 2.5% incline')).toBeVisible();

  // The history shows what was logged, not what was planned.
  const finishRes = await page.request.put(`/api/sessions/${session.id}`, {
    data: { finish: true },
  });
  expect(finishRes.ok()).toBeTruthy();
  await page.goto(`/history/${session.id}`);
  await expect(page.getByRole('columnheader', { name: 'Machine' })).toBeVisible();
  await expect(page.getByTestId('set-machine-settings')).toHaveText('5 km/h · 2.5% incline');
});
