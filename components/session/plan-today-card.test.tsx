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

function exercise(name: string, overrides: Record<string, unknown> = {}) {
  return {
    name,
    muscleGroup: 'CHEST',
    category: 'COMPOUND',
    targetSets: 3,
    targetRepsMin: 6,
    targetRepsMax: 10,
    targetRIR: 2,
    restSec: 120,
    ...overrides,
  };
}

const WORKOUT = {
  name: 'Push - 45 min',
  exercises: [
    exercise('Barbell bench press'),
    exercise('Rowing machine', {
      muscleGroup: 'OTHER',
      category: 'CARDIO',
      targetSets: 1,
      targetRepsMin: 1,
      targetRepsMax: 1,
      targetRIR: 0,
      targetDurationMin: 10,
    }),
  ],
};
const DRAFT = { draftId: 'd-1', workout: WORKOUT, adjustments: [] };

const PLAN = { name: 'Plan my session' };
const START = { name: 'Start this session' };
const REGENERATE = { name: 'Regenerate' };

beforeEach(() => {
  router.push.mockReset();
  router.refresh.mockReset();
  vi.stubGlobal('fetch', vi.fn());
});

// Plan today for me (issues #539, #611): the card asks the coach for a draft,
// shows it, and only Start saves and starts it.
describe('PlanTodayCard', () => {
  it('shows the drafted session and starts nothing before Start', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, DRAFT));
    render(<PlanTodayCard gymId="gym1" />);

    expect(screen.getByText('Plan today for me')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', PLAN));

    expect(await screen.findByText('Push - 45 min')).toBeInTheDocument();
    expect(screen.getByText('Barbell bench press')).toBeInTheDocument();
    expect(screen.getByText('3 x 6-10 reps')).toBeInTheDocument();
    // Cardio reads as a duration, not as sets and reps.
    expect(screen.getByText('10 min')).toBeInTheDocument();
    expect(screen.getByText('Nothing is saved until you start this session.')).toBeInTheDocument();
    expect(screen.getByRole('button', START)).toBeEnabled();
    expect(screen.getByRole('button', REGENERATE)).toBeEnabled();
    // No adjustment, no notice.
    expect(screen.queryByRole('status')).not.toBeInTheDocument();

    expect(fetch).toHaveBeenCalledTimes(1);
    expect(vi.mocked(fetch).mock.calls[0]![0]).toBe('/api/coach/today');
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: 'gym1', focus: null });
    expect(router.push).not.toHaveBeenCalled();
  });

  it('starts the draft in one call and opens the session', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(
        respond(201, { sessionId: 's3', programId: 'p1', workoutId: 'w7', replayed: false }),
      );
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', PLAN));
    fireEvent.click(await screen.findByRole('button', START));

    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s3'));
    const calls = vi.mocked(fetch).mock.calls;
    expect(calls.map((call) => call[0])).toEqual(['/api/coach/today', '/api/coach/today/start']);
    expect(sentBody(1)).toEqual({ draftId: 'd-1', minutes: 45, gymId: 'gym1', workout: WORKOUT });
  });

  it('lists the values the repair step adjusted', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(200, {
        ...DRAFT,
        adjustments: [
          { exerciseIndex: 0, field: 'targetSets', received: 25, used: 20 },
          { exerciseIndex: 1, field: 'targetRpe', received: 14, used: null },
        ],
      }),
    );
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));

    const notice = await screen.findByRole('status');
    expect(notice).toHaveTextContent('2 values adjusted to fit the allowed ranges');
    expect(notice).toHaveTextContent('never to a heavier prescription');
    const items = Array.from(notice.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual([
      'Barbell bench press - Sets: 25 → 20',
      // A removed cardio value has nothing in its place.
      expect.stringMatching(/^Rowing machine - .+: 14 → -$/),
    ]);
  });

  it('asks for another draft on Regenerate and starts the new one', async () => {
    const second = { draftId: 'd-2', workout: { ...WORKOUT, name: 'Pull - 45 min' }, adjustments: [] };
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(respond(200, second))
      .mockResolvedValueOnce(respond(201, { sessionId: 's4' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));
    fireEvent.click(await screen.findByRole('button', REGENERATE));
    expect(await screen.findByText('Pull - 45 min')).toBeInTheDocument();
    expect(screen.queryByText('Push - 45 min')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', START));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s4'));
    const calls = vi.mocked(fetch).mock.calls.map((call) => call[0]);
    expect(calls).toEqual(['/api/coach/today', '/api/coach/today', '/api/coach/today/start']);
    expect(sentBody(2)).toMatchObject({ draftId: 'd-2' });
  });

  it('retries a failed Start with the same draft id', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(respond(500, {}))
      .mockResolvedValueOnce(respond(200, { sessionId: 's3', replayed: true }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));
    fireEvent.click(await screen.findByRole('button', START));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not start the session.');
    expect(router.push).not.toHaveBeenCalled();
    // The draft is still shown and Start is usable again.
    expect(screen.getByText('Push - 45 min')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', START));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s3'));
    expect(sentBody(1)).toEqual(sentBody(2));
    expect(sentBody(2)).toMatchObject({ draftId: 'd-1' });
  });

  it('starts the draft on the gym it was planned for', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(respond(201, { sessionId: 's3' }));
    const { rerender } = render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', PLAN));
    await screen.findByRole('button', START);
    rerender(<PlanTodayCard gymId="gym2" />);
    fireEvent.click(screen.getByRole('button', START));
    await waitFor(() => expect(router.push).toHaveBeenCalled());
    expect(sentBody(1)).toMatchObject({ gymId: 'gym1' });
  });

  it('explains a draft the gym can no longer offer', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(respond(422, { error: 'x', code: 'not_in_gym' }));
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', PLAN));
    fireEvent.click(await screen.findByRole('button', START));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /no longer available at this gym\. Regenerate the session\./,
    );
  });

  it('sends no gym when none is selected', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(200, DRAFT));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));
    await screen.findByRole('button', START);
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: null, focus: null });
  });

  it('shows the translated provider failure and starts nothing', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(502, { error: 'English server text', code: 'ai_invalid_output', rule: 'not_in_gym' }),
    );
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', PLAN));

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).not.toBe('');
    expect(alert).not.toHaveTextContent('English server text');
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(router.push).not.toHaveBeenCalled();
    // The button is usable again for a retry.
    expect(screen.getByRole('button', PLAN)).toBeEnabled();
  });

  it('explains a gym that offers none of the catalog', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      respond(422, { error: 'x', code: 'no_available_exercise' }),
    );
    render(<PlanTodayCard gymId="gym1" />);
    fireEvent.click(screen.getByRole('button', PLAN));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      /No exercise of your catalog is available at this gym/,
    );
  });

  it('says so when the rate limit is reached', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(429, { error: 'x' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));
    expect(await screen.findByRole('alert')).toHaveTextContent('Too many requests');
  });

  it('falls back to a generic message on an unknown failure', async () => {
    vi.mocked(fetch).mockResolvedValueOnce(respond(500, { error: 'Server error.' }));
    render(<PlanTodayCard gymId={null} />);
    fireEvent.click(screen.getByRole('button', PLAN));
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not plan a session');
  });
});

describe('WorkoutStartList', () => {
  it('offers the plan card with the gym chosen in the list', async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(respond(200, DRAFT))
      .mockResolvedValueOnce(respond(201, { sessionId: 's3' }));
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
    fireEvent.click(screen.getByRole('button', PLAN));
    fireEvent.click(await screen.findByRole('button', START));
    await waitFor(() => expect(router.push).toHaveBeenCalledWith('/session/s3'));
    expect(sentBody(0)).toEqual({ minutes: 45, gymId: 'g2', focus: null });
    expect(sentBody(1)).toMatchObject({ gymId: 'g2' });
  });
});
