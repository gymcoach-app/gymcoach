// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { ProgramGenerator } from './program-generator';
import { EffortScaleProvider } from '@/components/shared/effort-scale-provider';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
});

const program = {
  name: 'Upper Lower',
  description: 'Four days',
  workouts: [
    {
      name: 'Upper A',
      exercises: [
        {
          name: 'Bench Press',
          muscleGroup: 'CHEST',
          targetSets: 3,
          targetRepsMin: 6,
          targetRepsMax: 10,
          targetRIR: 3,
          restSec: 120,
        },
      ],
    },
  ],
};

async function renderDraft(scale: 'RIR' | 'RPE') {
  const fetchMock = vi.fn(async (url: string) =>
    url === '/api/programs/generate' ? Response.json({ program }) : Response.json({ id: 'p1' }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <EffortScaleProvider scale={scale}>
      <ProgramGenerator />
    </EffortScaleProvider>,
  );
  fireEvent.change(screen.getByRole('textbox'), {
    target: { value: 'Hypertrophy, four sessions a week' },
  });
  fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  await screen.findByText('Review and edit');
  return fetchMock;
}

async function savedRir(fetchMock: ReturnType<typeof vi.fn>): Promise<unknown> {
  fireEvent.click(screen.getByRole('button', { name: 'Create program' }));
  await waitFor(() =>
    expect(fetchMock.mock.calls.some((c) => c[0] === '/api/programs/build')).toBe(true),
  );
  const call = fetchMock.mock.calls.find((c) => c[0] === '/api/programs/build')!;
  const body = JSON.parse(String((call[1] as RequestInit).body)) as typeof program;
  return body.workouts[0]!.exercises[0]!.targetRIR;
}

describe('ProgramGenerator effort target', () => {
  it('shows the draft target as RPE and saves the RIR behind the RPE typed', async () => {
    const fetchMock = await renderDraft('RPE');
    const field = screen.getByLabelText('RPE') as HTMLInputElement;
    expect(field.value).toBe('7');
    fireEvent.change(field, { target: { value: '8' } });
    expect(await savedRir(fetchMock)).toBe(2);
  });

  it('lets an RPE user clear the field and type a new value', async () => {
    const fetchMock = await renderDraft('RPE');
    const field = screen.getByLabelText('RPE') as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '' } });
    // The emptied field is not rewritten (it used to jump to "10").
    expect(field.value).toBe('');
    fireEvent.change(field, { target: { value: '8' } });
    expect(field.value).toBe('8');
    expect(await savedRir(fetchMock)).toBe(2);
  });

  it('keeps the draft target when the field is left empty', async () => {
    const fetchMock = await renderDraft('RPE');
    const field = screen.getByLabelText('RPE') as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '' } });
    fireEvent.blur(field);
    expect(field.value).toBe('7');
    expect(await savedRir(fetchMock)).toBe(3);
  });

  it('does not store an RPE outside the scale', async () => {
    const fetchMock = await renderDraft('RPE');
    const field = screen.getByLabelText('RPE') as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '11' } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    expect(await savedRir(fetchMock)).toBe(3);
  });

  it('saves an untouched draft with its stored RIR on the RPE scale', async () => {
    const fetchMock = await renderDraft('RPE');
    expect(await savedRir(fetchMock)).toBe(3);
  });

  it('keeps the RIR field and value as they were on the RIR scale', async () => {
    const fetchMock = await renderDraft('RIR');
    const field = screen.getByLabelText('RIR') as HTMLInputElement;
    expect(field.value).toBe('3');
    fireEvent.change(field, { target: { value: '1' } });
    expect(await savedRir(fetchMock)).toBe(1);
  });
});

// Issue #571: a provider failure carries a stable code; the message shown is
// its translation, with the environment variable to check.
describe('ProgramGenerator provider failure', () => {
  function generateWith(body: unknown, status: number) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body, { status })),
    );
    render(
      <EffortScaleProvider scale="RIR">
        <ProgramGenerator />
      </EffortScaleProvider>,
    );
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Hypertrophy, four sessions a week' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  }

  it('shows the translated message for the code', async () => {
    generateWith(
      { error: 'server English text', code: 'ai_model', variable: 'OPENROUTER_MODEL' },
      502,
    );
    expect(
      await screen.findByText(
        'The AI provider rejected the request. ' +
          'Check the model name in OPENROUTER_MODEL, or pick another model.',
      ),
    ).toBeTruthy();
    expect(screen.queryByText('server English text')).toBeNull();
  });

  it('adds the provider status of a rejected request (issue #601)', async () => {
    generateWith(
      {
        error: 'server English text',
        code: 'ai_model',
        variable: 'OPENAI_COMPATIBLE_MODEL',
        providerStatus: 400,
      },
      502,
    );
    expect(
      await screen.findByText(
        'The AI provider rejected the request. Check the model name in OPENAI_COMPATIBLE_MODEL, ' +
          'or pick another model. Provider status: HTTP 400.',
      ),
    ).toBeTruthy();
  });

  it('names the field and the rule of a program that failed validation (issue #601)', async () => {
    generateWith(
      {
        error: 'server English text',
        code: 'ai_invalid_output',
        // restSec 0 is now repaired; 0 sets is a value the repair refuses.
        field: 'workouts.0.exercises.1.targetSets',
        rule: 'min:1',
      },
      502,
    );
    expect(
      await screen.findByText(
        'The AI model answered, but the answer could not be used (not valid JSON, or values ' +
          'outside the allowed ranges). Try again, or pick a more capable model. ' +
          'Invalid field: workouts.0.exercises.1.targetSets (rule: min:1).',
      ),
    ).toBeTruthy();
  });

  it('names the timeout variable to raise for a slow model (issue #601)', async () => {
    generateWith(
      { error: 'server English text', code: 'ai_timeout', variable: 'CODEX_LB_TIMEOUT_MS' },
      504,
    );
    expect(
      await screen.findByText(
        'The AI provider did not answer in time. Try again; a slow model may need a longer ' +
          'timeout: raise CODEX_LB_TIMEOUT_MS (milliseconds).',
      ),
    ).toBeTruthy();
  });

  it('still shows the server message of an error without a code', async () => {
    generateWith({ error: 'Describe your goal in a bit more detail.' }, 400);
    expect(await screen.findByText('Describe your goal in a bit more detail.')).toBeTruthy();
  });
});

// Issue #601: values the server moved into range are listed above the draft.
describe('ProgramGenerator generation recovery', () => {
  function generateWith(body: unknown, status = 200) {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => Response.json(body, { status })),
    );
    render(
      <EffortScaleProvider scale="RIR">
        <ProgramGenerator />
      </EffortScaleProvider>,
    );
    fireEvent.change(screen.getByRole('textbox'), {
      target: { value: 'Hypertrophy, four sessions a week' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Generate' }));
  }

  it('lists each adjusted value with its exercise, field and both values', async () => {
    generateWith({
      program,
      adjustments: [
        {
          path: 'workouts.0.exercises.0.restSec',
          workoutIndex: 0,
          exerciseIndex: 0,
          field: 'restSec',
          received: 0,
          used: 15,
        },
        {
          path: 'workouts.0.exercises.0.targetSets',
          workoutIndex: 0,
          exerciseIndex: 0,
          field: 'targetSets',
          received: 25,
          used: 20,
        },
      ],
    });
    const notice = await screen.findByRole('status');
    expect(notice.textContent).toContain('2 values adjusted to fit the allowed ranges');
    const items = Array.from(notice.querySelectorAll('li')).map((li) => li.textContent);
    expect(items).toEqual([
      'Upper A / Bench Press - Rest (s): 0 → 15',
      'Upper A / Bench Press - Sets: 25 → 20',
    ]);
  });

  it('shows no notice when nothing was adjusted', async () => {
    generateWith({ program, adjustments: [] });
    await screen.findByText('Review and edit');
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('caps the goal field at 5000 characters', () => {
    generateWith({ program, adjustments: [] });
    expect(screen.getByRole('textbox').getAttribute('maxLength')).toBe('5000');
  });
});
