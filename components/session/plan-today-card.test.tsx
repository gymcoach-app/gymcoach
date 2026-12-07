// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PlanTodayCard } from './plan-today-card';
import { WorkoutStartList } from './workout-start-list';

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

function respond(status: number, body: unknown): Response {
  return { ok: status >= 200 && status < 300, status, json: async () => body } as Response;
}

function sentBody(call: number): unknown {
  return JSON.parse(vi.mocked(fetch).mock.calls[call]![1]?.body as string);
}

beforeEach(() => {
  router.push.mockReset();
  router.refresh.mockReset();
  vi.stubGlobal('fetch', vi.fn());
});

// Plan today for me (issue #539): the card asks the coach for one session,
// then starts the saved workout through the normal session start.
describe('PlanTodayCard', () => {
  it('plans a session for the selected gym, starts it and opens it', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, { workoutId: 'w7', programId: 'p1' }))
      .mockResolvedValueOnce(respond(201, { id: 's3' }));
    render(<PlanTodayCard gymId="gym1" />);

    expect(screen.getByText('Plan today for me')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s3'));
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['/api/coach/today', '/api/sessions']);
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: 'gym1', focus: null });
    expect(sentBody(1)).toEqual({ workoutId: 'w7', gymId: 'gym1' });
  });

  it('sends no gym when none is selected', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, { workoutId: 'w7' }))
      .mockResolvedValueOnce(respond(201, { id: 's3' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: null, focus: null });
  });

  it('shows the translated provider failure and starts nothing', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(502, { error: 'English server text', code: 'ai_invalid_output', rule: 'not_in_gym' }),
    );
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toBe('');
    expect(alert).not.toHaveTextContent('English server text');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    // The button is usable again for a retry.
    expect(screen.getByRole('button', { name: 'Plan and start' })).toBeEnabled();
  });

  it('explains a gym that offers none of the catalog', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(422, { error: 'x', code: 'no_available_exercise' }),
    );
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /No exercise of your catalog is available at this gym/,
    );
  });

  it('says so when the rate limit is reached', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(429, { error: 'x' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });

  it('falls back to a generic message on an unknown failure', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { error: 'Server error.' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not plan a session');
  });

  it('reports a session that could not start after the plan was saved', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, { workoutId: 'w7' }))
      .mockResolvedValueOnce(respond(500, {}));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start the session.');
    expect(router.push).not.toHaveBeenCalled();
  });
});

describe('WorkoutStartList', () => {
  it('offers the plan card with the gym chosen in the list', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(201, { workoutId: 'w7' }))
      .mockResolvedValueOnce(respond(201, { id: 's3' }));
    render(
      <WorkoutStartList
        workouts={[]}
        gyms={[
          { id: 'g1', name: 'Home' },
          { id: 'g2', name: 'Hotel' },
        ]}
        activeGymId="g2"
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Plan and start' }));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s3'));
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: 'g2', focus: null });
  });
});
