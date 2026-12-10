// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { Exercise, ProgramExercise } from '@/lib/prisma-client';
import { SetInput } from './set-input';
import { ExerciseCard } from './exercise-card';
import { EffortScaleProvider } from '@/components/shared/effort-scale-provider';
import { DistanceUnitProvider } from '@/components/shared/distance-unit-provider';

// sonner injects its stylesheet (97 rules) into the document when the module
// loads, and the exercise card reaches it through its menu and the sets table.
// jsdom matches every rule of every sheet on each getComputedStyle call, which
// Radix, user-event and every role query make many times per test, so that
// sheet was paid for over and over (issue #593, lesson L42). No test here
// renders a <Toaster>, so a toast never showed anything; the mock keeps the
// same calls without the stylesheet.
//
// user-event runs with `delay: null`: its default waits a timer turn between
// pointer actions and keystrokes, and on a loaded machine every turn is a wait
// for the CPU on top of the work itself. The events and their order are the
// same.
vi.mock('sonner', () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() },
}));

it('loads the set input and exercise card without injecting a stylesheet into the test document', () => {
  expect(document.styleSheets).toHaveLength(0);
});

const exo: Exercise = {
  id: 'e1',
  userId: 'u',
  name: 'Squat',
  muscleGroup: 'QUADS',
  category: 'COMPOUND',
  defaultRestSec: 120,
  notes: null,
  usesBodyweight: false,
  equipmentType: 'BARBELL',
  isFavorite: false,
  createdAt: new Date(),
};

const pe: ProgramExercise & { exercise: Exercise } = {
  id: 'pe',
  workoutId: 'w',
  exerciseId: 'e1',
  order: 1,
  targetSets: 3,
  targetRepsMin: 6,
  targetRepsMax: 10,
  targetRIR: 2,
  restSec: 120,
  tempo: null,
  notes: null,
  supersetGroup: null,
  autoregulationMode: 'PRESERVE_RIR',
  fatigueRate: null,
  loadAdjustmentPct: null,
  targetDurationSec: null,
  targetDistanceM: null,
  targetRpe: null,
  targetHrMin: null,
  targetHrMax: null,
  targetSpeedKmh: null,
  targetInclinePct: null,
  targetResistanceLevel: null,
  exercise: exo,
};

function renderSetInput(unit: 'KG' | 'LB' = 'KG') {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <SetInput
      programExercise={pe}
      existingSets={[]}
      lastPerformance={undefined}
      readiness={null}
      deloadActive={false}
      unit={unit}
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit };
}

describe('SetInput first working set', () => {
  const lastPerformance = {
    sessionStartedAt: '2026-06-01T12:00:00.000Z',
    sets: [{ weight: 100, reps: 8, rir: 2 }],
    maxWeight: 100,
    repsAtMaxWeight: 8,
    cardio: null,
  };

  it('keeps the existing upstream first-set progression when no return calibration is active', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <SetInput
        programExercise={pe}
        existingSets={[]}
        lastPerformance={lastPerformance}
        readiness={null}
        deloadActive={false}
        unit="KG"
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 100, reps: 8, rir: 2, isDropSet: false }),
    );
  });

  it('uses the conservative return start and RIR instead of ordinary progression after a long break', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const returnPe = { ...pe, targetSets: 2, targetRIR: 3 };
    render(
      <SetInput
        programExercise={returnPe}
        existingSets={[]}
        lastPerformance={lastPerformance}
        readiness={null}
        deloadActive={false}
        unit="KG"
        returnRecommendation={{
          mode: 'exercise-reintro',
          exerciseGapDays: 60,
          returnGapDays: 60,
          muscleGapDays: 5,
          muscleMaintained: true,
          recentMuscleSets: 12,
          baselineMuscleSetsPer28Days: 12,
          recentVolumeRatio: 1,
          targetSets: 2,
          targetRIR: 3,
          weightCeiling: 90,
          suggestedWeight: 80,
          startFraction: 0.85,
          calibrationRequired: true,
          historySessionCount: 3,
          recentHistorySessionCount: 0,
          longTermHistorySessionCount: 3,
          historyBasis: 'long-term-exact',
          confidence: 'medium',
        }}
        onSubmit={onSubmit}
      />,
    );

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 80, reps: 6, rir: 3, isDropSet: false }),
    );
    expect(screen.getByRole('switch', { name: /drop set/i })).toBeDisabled();
  });
});

describe('SetInput quick entry', () => {
  it('prefills the deterministic next-set recommendation after a completed set', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const previousSet = {
      localId: 'l1',
      sessionId: 's1',
      exerciseId: 'e1',
      setNumber: 1,
      weight: 100,
      reps: 12,
      rir: 2,
      notes: null,
      isWarmup: false,
      isDropSet: false,
      createdAt: Date.now() - 120_000,
      status: 'synced' as const,
      serverId: 'set1',
      syncedAt: Date.now(),
      attempts: 0,
      lastError: null,
    };

    render(
      <SetInput
        programExercise={pe}
        existingSets={[previousSet]}
        lastPerformance={undefined}
        readiness={null}
        deloadActive={false}
        unit="KG"
        recommendation={{
          mode: 'PRESERVE_RIR',
          weight: 100,
          reps: 11,
          rir: 2,
          reason: 'adjust-reps',
          predictedRepsAtSameLoad: 11,
          fatigueLoss: 1,
          confidence: 'medium',
        }}
        onSubmit={onSubmit}
      />,
    );

    expect(screen.getByText(/100 KG × 11 · RIR 2/i)).toBeInTheDocument();
    expect(
      screen.getByText('Keep the load and adjust reps to preserve the target RIR.'),
    ).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 100, reps: 11, rir: 2 }),
    );
  });

  it('fills weight, reps, and RIR from a valid shorthand', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText('Quick entry'), '100x8@9');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 100, reps: 8, rir: 1 }),
    );
  });

  it('keeps the RIR untouched when the shorthand has no RPE', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText('Quick entry'), '62.5x8');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      // targetRIR (2) comes from the default pre-fill and must survive.
      expect.objectContaining({ weight: 62.5, reps: 8, rir: 2 }),
    );
  });

  it('converts the shorthand weight from the display unit (lb) to kg', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderSetInput('LB');

    await user.type(screen.getByLabelText('Quick entry'), '225x5');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    const submitted = onSubmit.mock.calls[0]?.[0] as { weight: number };
    // 225 lb = 102.06 kg.
    expect(submitted.weight).toBeCloseTo(102.06, 1);
  });

  it('shows an inline format hint on invalid non-empty input', async () => {
    const user = userEvent.setup({ delay: null });
    renderSetInput('KG');

    expect(screen.queryByText(/expected format/i)).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Quick entry'), 'squat');
    expect(screen.getByText(/expected format/i)).toBeInTheDocument();
  });

  it('does not touch the form values on an invalid entry', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText('Quick entry'), 'nonsense');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    // Defaults still submit: mid rep range (8), target RIR (2), weight 0.
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ weight: 0, reps: 8, rir: 2 }));
  });
});

// Cardio mode (issue #133): the logger swaps weight/reps for duration and
// optional distance and submits the normalized cardio payload.
const cardioExo: Exercise = {
  ...exo,
  id: 'e2',
  name: 'Running',
  muscleGroup: 'OTHER',
  category: 'CARDIO',
};

const cardioPE: ProgramExercise & { exercise: Exercise } = {
  ...pe,
  id: 'pe2',
  exerciseId: 'e2',
  targetSets: 1,
  exercise: cardioExo,
};

function renderCardioInput() {
  const onSubmit = vi.fn().mockResolvedValue(undefined);
  render(
    <SetInput
      programExercise={cardioPE}
      existingSets={[]}
      lastPerformance={undefined}
      readiness={null}
      deloadActive={false}
      unit="KG"
      onSubmit={onSubmit}
    />,
  );
  return { onSubmit };
}

describe('SetInput cardio mode', () => {
  it('shows duration/distance inputs instead of load/reps', () => {
    renderCardioInput();
    expect(screen.getByLabelText(/duration/i)).toBeInTheDocument();
    expect(screen.getByLabelText(/distance/i)).toBeInTheDocument();
    expect(screen.queryByText(/load \(/i)).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Quick entry')).not.toBeInTheDocument();
    expect(screen.queryByText(/reps in reserve/i)).not.toBeInTheDocument();
  });

  it('submits duration in seconds and distance in meters with weight 0 / reps 1', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderCardioInput();

    await user.type(screen.getByLabelText(/duration/i), '12:30');
    await user.type(screen.getByLabelText(/distance/i), '2.5');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        weight: 0,
        reps: 1,
        rir: null,
        durationSec: 750,
        distanceM: 2500,
        isWarmup: false,
        isDropSet: false,
      }),
    );
  });

  it('keeps the log button disabled until the duration is valid', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderCardioInput();

    const button = screen.getByRole('button', { name: /log the set/i });
    expect(button).toBeDisabled();

    await user.type(screen.getByLabelText(/duration/i), '12:30');
    expect(button).toBeEnabled();
    await user.click(button);
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ durationSec: 750, distanceM: null }),
    );
  });

  it('strength submissions carry null cardio fields (pinned)', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText('Quick entry'), '100x8');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 100, reps: 8, durationSec: null, distanceM: null }),
    );
  });
});

// Opt-in AI free-text parse (issue #210): a deliberate action that fills the
// form from a validated parse, never auto-logs, and degrades gracefully when
// the (untrusted) model output cannot be used.
describe('SetInput AI parse', () => {
  function stubFetch(parsed: unknown, ok = true) {
    const fetchMock = vi.fn().mockResolvedValue({ ok, json: async () => ({ parsed }) });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('fills weight, reps and RIR from a strength parse, then logs on confirm', async () => {
    const user = userEvent.setup({ delay: null });
    const fetchMock = stubFetch({ kind: 'strength', weight: 100, reps: 8, rir: 2 });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText(/describe the set/i), '100 for 8, 2 left');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));

    // The request targets the parse route with the exercise id and text.
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/sets/parse');
    expect(JSON.parse(init.body as string)).toEqual({
      exerciseId: 'e1',
      text: '100 for 8, 2 left',
    });

    // Nothing logged yet - the user must confirm.
    expect(onSubmit).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 100, reps: 8, rir: 2 }),
    );
  });

  it('converts the parsed display-unit weight to kg (lb user)', async () => {
    const user = userEvent.setup({ delay: null });
    stubFetch({ kind: 'strength', weight: 225, reps: 5 });
    const { onSubmit } = renderSetInput('LB');

    await user.type(screen.getByLabelText(/describe the set/i), '225 for 5');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    const submitted = onSubmit.mock.calls[0]?.[0] as { weight: number };
    expect(submitted.weight).toBeCloseTo(102.06, 1); // 225 lb
  });

  it('fills nothing and shows a hint on a null parse (never logs garbage)', async () => {
    const user = userEvent.setup({ delay: null });
    stubFetch(null);
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText(/describe the set/i), 'how do I squat?');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));

    expect(screen.getByText(/could not parse that/i)).toBeInTheDocument();

    // The defaults survive untouched: nothing was filled from the bad parse.
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ weight: 0, reps: 8, rir: 2 }));
  });

  // Issue #571: when the provider call failed, the hint says so (translated
  // from the code) instead of blaming the text.
  it('shows the provider failure message when the parse route answers with a code', async () => {
    const user = userEvent.setup({ delay: null });
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        ok: false,
        status: 503,
        json: async () => ({ error: 'server English text', code: 'ai_quota' }),
      }),
    );
    renderSetInput('KG');

    await user.type(screen.getByLabelText(/describe the set/i), '100 for 8');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));

    expect(screen.getByText(/rate limit reached or credits used up/i)).toBeInTheDocument();
    expect(screen.queryByText(/could not parse that/i)).toBeNull();
    expect(screen.queryByText('server English text')).toBeNull();
  });

  it('keeps the generic hint for a failed request without a code', async () => {
    const user = userEvent.setup({ delay: null });
    stubFetch(null, false);
    renderSetInput('KG');

    await user.type(screen.getByLabelText(/describe the set/i), '100 for 8');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));

    expect(screen.getByText(/could not parse that/i)).toBeInTheDocument();
  });

  it('submits the selected physical gym equipment', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <SetInput
        programExercise={pe}
        existingSets={[]}
        lastPerformance={undefined}
        readiness={null}
        deloadActive={false}
        unit="KG"
        equipmentOptions={[{ id: 'machine-1', name: 'Hammer Strength Squat' }]}
        onSubmit={onSubmit}
      />,
    );

    await user.selectOptions(screen.getByRole('combobox'), 'machine-1');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ gymEquipmentId: 'machine-1' }));
  });

  it('keeps the most recently used physical equipment selected for the next set', () => {
    const previousSet = {
      localId: 'l-equipment',
      sessionId: 's1',
      exerciseId: 'e1',
      gymEquipmentId: 'machine-1',
      setNumber: 1,
      weight: 100,
      reps: 8,
      rir: 2,
      notes: null,
      isWarmup: false,
      isDropSet: false,
      createdAt: Date.now(),
      status: 'synced' as const,
      serverId: 'set-equipment',
      syncedAt: Date.now(),
      attempts: 0,
      lastError: null,
    };

    render(
      <SetInput
        programExercise={pe}
        existingSets={[previousSet]}
        lastPerformance={undefined}
        readiness={null}
        deloadActive={false}
        unit="KG"
        equipmentOptions={[{ id: 'machine-1', name: 'Hammer Strength Squat' }]}
        onSubmit={vi.fn().mockResolvedValue(undefined)}
      />,
    );

    expect(screen.getByRole('combobox')).toHaveValue('machine-1');
  });

  it('re-seeds the form when the same program row is replaced by another exercise', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const perf = (weight: number) => ({
      sessionStartedAt: '2026-06-01T12:00:00.000Z',
      sets: [{ weight, reps: 8, rir: 2 }],
      maxWeight: weight,
      repsAtMaxWeight: 8,
      cardio: null,
    });
    const props = {
      existingSets: [],
      readiness: null,
      deloadActive: false,
      unit: 'KG' as const,
      onSubmit,
    };
    const { rerender } = render(
      <SetInput {...props} programExercise={pe} lastPerformance={perf(100)} />,
    );
    // An in-session replace keeps the row id and swaps the exercise.
    rerender(
      <SetInput
        {...props}
        programExercise={{
          ...pe,
          exerciseId: 'e2',
          exercise: { ...exo, id: 'e2', name: 'Goblet Squat', equipmentType: 'DUMBBELL' },
        }}
        lastPerformance={perf(30)}
      />,
    );

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ weight: 30, reps: 8 }));
  });

  it('clears a selected machine the gym no longer offers (issue #326)', async () => {
    const user = userEvent.setup({ delay: null });
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    const props = {
      programExercise: pe,
      existingSets: [],
      lastPerformance: undefined,
      readiness: null,
      deloadActive: false,
      unit: 'KG' as const,
      onSubmit,
    };
    const { rerender } = render(
      <SetInput
        {...props}
        equipmentOptions={[
          { id: 'machine-1', name: 'Hammer Strength Squat' },
          { id: 'machine-2', name: 'Plate-loaded Squat' },
        ]}
      />,
    );
    await user.selectOptions(screen.getByRole('combobox'), 'machine-1');
    expect(screen.getByRole('combobox')).toHaveValue('machine-1');

    // The runner withdraws the item once the server dropped it from a set.
    rerender(
      <SetInput {...props} equipmentOptions={[{ id: 'machine-2', name: 'Plate-loaded Squat' }]} />,
    );

    expect(screen.getByRole('combobox')).toHaveValue('');
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ gymEquipmentId: null }));
  });

  it('ignores a cardio parse on a strength exercise (wrong shape)', async () => {
    const user = userEvent.setup({ delay: null });
    stubFetch({ kind: 'cardio', durationSec: 1500 });
    const { onSubmit } = renderSetInput('KG');

    await user.type(screen.getByLabelText(/describe the set/i), 'ran 5k');
    await user.click(screen.getByRole('button', { name: /parse with ai/i }));

    expect(screen.getByText(/could not parse that/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ weight: 0, reps: 8 }));
  });
});

describe('SetInput effort scale (issue #390)', () => {
  function renderWithScale(scale: 'RIR' | 'RPE') {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <EffortScaleProvider scale={scale}>
        <SetInput
          programExercise={pe}
          existingSets={[]}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
          onSubmit={onSubmit}
        />
      </EffortScaleProvider>,
    );
    return { onSubmit };
  }

  function chipLabels() {
    return Array.from(screen.getByTestId('effort-chips').querySelectorAll('button')).map(
      (chip) => chip.textContent,
    );
  }

  it('shows RIR chips with a plain-language label by default', () => {
    renderSetInput('KG');
    expect(screen.getByText('RIR (reps in reserve)')).toBeInTheDocument();
    expect(chipLabels()).toEqual(['0', '1', '2', '3']);
    // The pre-fill is the target RIR (2).
    expect(screen.getByTestId('effort-level-label')).toHaveTextContent('RIR 2: 2 reps left');
  });

  it('names each chip for a screen reader with its value and plain-language level', () => {
    // The level used to live only in the hover title, which is not announced.
    renderSetInput('KG');
    const chips = screen.getByTestId('effort-chips');
    expect(
      within(chips)
        .getAllByRole('button')
        .map((chip) => chip.getAttribute('aria-label')),
    ).toEqual([
      'RIR 0: No reps left',
      'RIR 1: 1 rep left',
      'RIR 2: 2 reps left',
      'RIR 3: 3 reps left',
    ]);
    expect(within(chips).getByRole('button', { name: 'RIR 0: No reps left' })).toHaveTextContent(
      '0',
    );
  });

  it('shows RPE chips, and RPE 8 is the pre-selected target RIR 2', () => {
    renderWithScale('RPE');
    expect(screen.getByText('RPE (perceived exertion)')).toBeInTheDocument();
    expect(screen.queryByText('RIR (reps in reserve)')).not.toBeInTheDocument();
    expect(chipLabels()).toEqual(['7', '8', '9', '10']);
    const chips = screen.getByTestId('effort-chips');
    expect(within(chips).getByRole('button', { name: 'RPE 8: 2 reps left' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByTestId('effort-level-label')).toHaveTextContent('RPE 8: 2 reps left');
  });

  it('names the RPE target in the reason for the next set', () => {
    render(
      <EffortScaleProvider scale="RPE">
        <SetInput
          programExercise={pe}
          existingSets={[]}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
          recommendation={{
            mode: 'PRESERVE_RIR',
            weight: 100,
            reps: 11,
            rir: 2,
            reason: 'adjust-reps',
            predictedRepsAtSameLoad: 11,
            fatigueLoss: 1,
            confidence: 'medium',
          }}
          onSubmit={vi.fn()}
        />
      </EffortScaleProvider>,
    );
    expect(
      screen.getByText('Keep the load and adjust reps to preserve the target RPE.'),
    ).toBeInTheDocument();
  });

  it('stores the RIR behind the RPE chip the lifter picks', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderWithScale('RPE');
    const chips = screen.getByTestId('effort-chips');

    await user.click(within(chips).getByRole('button', { name: 'RPE 9: 1 rep left' }));
    expect(screen.getByTestId('effort-level-label')).toHaveTextContent('RPE 9: 1 rep left');
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ rir: 1 }));

    await user.click(within(chips).getByRole('button', { name: 'RPE 10: No reps left' }));
    expect(screen.getByTestId('effort-level-label')).toHaveTextContent('RPE 10: No reps left');
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ rir: 0 }));
  });
});

// Issue #558 (slice 1): the cardio inputs start from the workout row's cardio
// target, the way strength inputs start from their targets.
describe('SetInput cardio target prefill', () => {
  type Existing = Parameters<typeof SetInput>[0]['existingSets'];

  function renderWithTarget(
    target: {
      targetDurationSec: number | null;
      targetDistanceM: number | null;
      targetRpe?: number | null;
      targetHrMin?: number | null;
      targetHrMax?: number | null;
    },
    existingSets: Existing = [],
  ) {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <SetInput
        programExercise={{ ...cardioPE, ...target }}
        existingSets={existingSets}
        lastPerformance={undefined}
        readiness={null}
        deloadActive={false}
        unit="KG"
        onSubmit={onSubmit}
      />,
    );
    return { onSubmit };
  }

  it('starts from the duration and distance target and logs them as they are', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderWithTarget({ targetDurationSec: 1200, targetDistanceM: 5000 });

    expect(screen.getByLabelText(/duration/i)).toHaveValue('20:00');
    expect(screen.getByLabelText(/distance/i)).toHaveValue(5);

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ weight: 0, reps: 1, durationSec: 1200, distanceM: 5000 }),
    );
  });

  it('leaves the distance empty for a duration-only target', () => {
    renderWithTarget({ targetDurationSec: 1200, targetDistanceM: null });
    expect(screen.getByLabelText(/duration/i)).toHaveValue('20:00');
    expect(screen.getByLabelText(/distance/i)).toHaveValue(null);
    // No intensity target, no intensity line.
    expect(screen.queryByTestId('cardio-intensity-target')).not.toBeInTheDocument();
  });

  // Slice 2: the logger has no field for the effort or the heart rate, so
  // the intensity to hold is shown next to its inputs.
  it('shows the intensity target next to the inputs and logs the set unchanged', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderWithTarget({
      targetDurationSec: 1200,
      targetDistanceM: null,
      targetRpe: 6,
      targetHrMin: 140,
      targetHrMax: 150,
    });
    expect(screen.getByTestId('cardio-intensity-target')).toHaveTextContent(
      'Target intensity: RPE 6 · 140-150 bpm',
    );

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        weight: 0,
        reps: 1,
        rir: null,
        durationSec: 1200,
        distanceM: null,
      }),
    );
  });

  it('shows no intensity line on a row whose intensity has no duration', () => {
    renderWithTarget({
      targetDurationSec: null,
      targetDistanceM: null,
      targetRpe: 6,
      targetHrMin: 140,
      targetHrMax: 150,
    });
    expect(screen.queryByTestId('cardio-intensity-target')).not.toBeInTheDocument();
  });

  // The live session renders the exercise card and, under it, this logger
  // (session-runner). The intensity must read once on that screen: in the
  // logger, not also on the card's target line.
  it('is the only place the live session shows the intensity', () => {
    const programExercise = {
      ...cardioPE,
      targetDurationSec: 1200,
      targetDistanceM: 5000,
      targetRpe: 6,
      targetHrMin: 140,
      targetHrMax: 150,
    };
    render(
      <>
        <ExerciseCard
          programExercise={programExercise}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
        />
        <SetInput
          programExercise={programExercise}
          existingSets={[]}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
          onSubmit={vi.fn()}
        />
      </>,
    );
    expect(screen.getByText('Target: 20 min · 5 km')).toBeInTheDocument();
    expect(screen.getAllByText(/RPE 6/)).toHaveLength(1);
    expect(screen.getAllByText(/140-150 bpm/)).toHaveLength(1);
    expect(screen.getByTestId('cardio-intensity-target')).toHaveTextContent(
      'Target intensity: RPE 6 · 140-150 bpm',
    );
  });

  it('stays empty, with the log button disabled, without a target', () => {
    renderWithTarget({ targetDurationSec: null, targetDistanceM: null });
    expect(screen.getByLabelText(/duration/i)).toHaveValue('');
    expect(screen.getByLabelText(/distance/i)).toHaveValue(null);
    expect(screen.getByRole('button', { name: /log the set/i })).toBeDisabled();
  });

  it('prefers the last cardio set of the session over the target', () => {
    const logged = [
      {
        setNumber: 1,
        weight: 0,
        reps: 1,
        rir: null,
        durationSec: 900,
        distanceM: null,
        isWarmup: false,
        isDropSet: false,
      },
    ] as unknown as Existing;
    renderWithTarget({ targetDurationSec: 1200, targetDistanceM: 5000 }, logged);
    expect(screen.getByLabelText(/duration/i)).toHaveValue('15:00');
    // The logged set had no distance: the target's is not put back.
    expect(screen.getByLabelText(/distance/i)).toHaveValue(null);
  });
});

// Distance unit setting (issue #582): the logger types and shows distance in
// the user's unit and stores meters.
describe('SetInput distance unit (issue #582)', () => {
  type Existing = Parameters<typeof SetInput>[0]['existingSets'];

  function renderInMiles(
    target: { targetDurationSec: number | null; targetDistanceM: number | null } = {
      targetDurationSec: null,
      targetDistanceM: null,
    },
    existingSets: Existing = [],
  ) {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DistanceUnitProvider unit="mi">
        <SetInput
          programExercise={{ ...cardioPE, ...target }}
          existingSets={existingSets}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
          onSubmit={onSubmit}
        />
      </DistanceUnitProvider>,
    );
    return { onSubmit };
  }

  it('labels the distance field in kilometers without a provider', () => {
    renderCardioInput();
    expect(screen.getByLabelText('Distance (km, optional)')).toBeInTheDocument();
  });

  it('labels the field in miles and stores the miles typed as meters', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderInMiles();
    const distance = screen.getByLabelText('Distance (mi, optional)');

    await user.type(screen.getByLabelText(/duration/i), '40:00');
    await user.type(distance, '5');
    await user.click(screen.getByRole('button', { name: /log the set/i }));

    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ durationSec: 2400, distanceM: 8047 }),
    );
  });

  it('prefills a kilometer target in miles and logs it without drift', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderInMiles({ targetDurationSec: 1800, targetDistanceM: 5000 });
    // 5000 m reads 3.11 mi; logging it untouched stores 5000 m, not 5005 m.
    expect(screen.getByLabelText(/distance/i)).toHaveValue(3.11);

    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ durationSec: 1800, distanceM: 5000 }),
    );
  });

  it('converts a value typed over the prefill once', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderInMiles({ targetDurationSec: 1800, targetDistanceM: 5000 });
    const distance = screen.getByLabelText(/distance/i);
    await user.clear(distance);
    await user.type(distance, '3');
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ distanceM: 4828 }));
  });

  it('prefills the previous set of the session in miles and repeats its meters', async () => {
    const user = userEvent.setup({ delay: null });
    const logged = [
      {
        setNumber: 1,
        weight: 0,
        reps: 1,
        rir: null,
        durationSec: 900,
        distanceM: 2000,
        isWarmup: false,
        isDropSet: false,
      },
    ] as unknown as Existing;
    const { onSubmit } = renderInMiles({ targetDurationSec: null, targetDistanceM: null }, logged);
    expect(screen.getByLabelText(/distance/i)).toHaveValue(1.24);
    await user.click(screen.getByRole('button', { name: /log the set/i }));
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ durationSec: 900, distanceM: 2000 }),
    );
  });

  it('refuses a distance over the bound, quoted in miles', async () => {
    const user = userEvent.setup({ delay: null });
    renderInMiles();
    await user.type(screen.getByLabelText(/duration/i), '40:00');
    await user.type(screen.getByLabelText(/distance/i), '622');
    expect(screen.getByText('Enter a distance between 0 and 621 mi.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /log the set/i })).toBeDisabled();
  });
});

// Issue #558 (slice 3): the logger offers the machine settings of a cardio
// exercise (speed, incline, resistance level), prefilled from the target.
describe('SetInput machine settings (issue #558, slice 3)', () => {
  type Existing = Parameters<typeof SetInput>[0]['existingSets'];
  const SPEED = 'Speed (km/h)';
  const INCLINE = 'Incline (%)';
  const LEVEL = 'Level';

  function renderMachine(
    target: Partial<ProgramExercise> = {},
    existingSets: Existing = [],
    distanceUnit: 'km' | 'mi' = 'km',
  ) {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      <DistanceUnitProvider unit={distanceUnit}>
        <SetInput
          programExercise={{ ...cardioPE, ...target }}
          existingSets={existingSets}
          lastPerformance={undefined}
          readiness={null}
          deloadActive={false}
          unit="KG"
          onSubmit={onSubmit}
        />
      </DistanceUnitProvider>,
    );
    return { onSubmit };
  }

  const log = () => screen.getByRole('button', { name: /log the set/i });

  it('offers the three fields on a cardio exercise, empty without a target', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine();
    expect(screen.getByLabelText(SPEED)).toHaveValue('');
    expect(screen.getByLabelText(INCLINE)).toHaveValue('');
    expect(screen.getByLabelText(LEVEL)).toHaveValue('');

    await user.type(screen.getByLabelText(/duration/i), '15');
    await user.click(log());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        durationSec: 900,
        speedKmh: null,
        inclinePct: null,
        resistanceLevel: null,
      }),
    );
  });

  it('shows no machine field on a strength exercise', () => {
    renderSetInput();
    expect(screen.queryByLabelText(SPEED)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(INCLINE)).not.toBeInTheDocument();
    expect(screen.queryByLabelText(LEVEL)).not.toBeInTheDocument();
  });

  it('starts from the target of the row and logs the settings with the set', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine({
      targetDurationSec: 1200,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
    });
    expect(screen.getByLabelText(SPEED)).toHaveValue('5');
    expect(screen.getByLabelText(INCLINE)).toHaveValue('2');
    expect(screen.getByLabelText(LEVEL)).toHaveValue('');

    await user.click(log());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({
        weight: 0,
        reps: 1,
        durationSec: 1200,
        speedKmh: 5,
        inclinePct: 2,
        resistanceLevel: null,
      }),
    );
  });

  it('logs what was typed over the target, a decline and a level included', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine({
      targetDurationSec: 900,
      targetSpeedKmh: 5,
      targetInclinePct: 2,
    });
    await user.clear(screen.getByLabelText(SPEED));
    await user.type(screen.getByLabelText(SPEED), '6,5');
    await user.clear(screen.getByLabelText(INCLINE));
    await user.type(screen.getByLabelText(INCLINE), '-1.5');
    await user.type(screen.getByLabelText(LEVEL), '8');
    await user.click(log());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ speedKmh: 6.5, inclinePct: -1.5, resistanceLevel: 8 }),
    );
  });

  it('logs no setting for a field emptied by the user', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine({
      targetDurationSec: 900,
      targetResistanceLevel: 6,
    });
    expect(screen.getByLabelText(LEVEL)).toHaveValue('6');
    await user.clear(screen.getByLabelText(LEVEL));
    await user.click(log());
    expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ resistanceLevel: null }));
  });

  it('repeats the settings of the previous cardio set of the session', async () => {
    const user = userEvent.setup({ delay: null });
    const logged = [
      {
        setNumber: 1,
        weight: 0,
        reps: 1,
        rir: null,
        durationSec: 600,
        distanceM: null,
        speedKmh: 8,
        inclinePct: 1,
        resistanceLevel: null,
        isWarmup: false,
        isDropSet: false,
      },
    ] as unknown as Existing;
    const { onSubmit } = renderMachine(
      { targetDurationSec: 1200, targetSpeedKmh: 5, targetInclinePct: 2 },
      logged,
    );
    expect(screen.getByLabelText(SPEED)).toHaveValue('8');
    expect(screen.getByLabelText(INCLINE)).toHaveValue('1');
    await user.click(log());
    expect(onSubmit).toHaveBeenCalledWith(
      expect.objectContaining({ durationSec: 600, speedKmh: 8, inclinePct: 1 }),
    );
  });

  it('types the speed in mph for a miles user and stores km/h without drift', async () => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine({ targetDurationSec: 1200, targetSpeedKmh: 5 }, [], 'mi');
    // 5 km/h reads 3.11 mph; logging it untouched stores 5, not 5.01.
    const speed = screen.getByLabelText('Speed (mph)');
    expect(speed).toHaveValue('3.11');
    await user.click(log());
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ speedKmh: 5 }));

    await user.clear(speed);
    await user.type(speed, '6');
    await user.click(log());
    expect(onSubmit).toHaveBeenLastCalledWith(expect.objectContaining({ speedKmh: 9.66 }));
  });

  it.each([
    ['a speed over the bound', SPEED, '101'],
    ['a speed of zero', SPEED, '0'],
    ['an incline over the bound', INCLINE, '41'],
    ['a decline under the bound', INCLINE, '-16'],
    ['a level of zero', LEVEL, '0'],
    ['a level that is not whole', LEVEL, '6.5'],
    ['text in a field', SPEED, 'fast'],
  ])('refuses %s and does not log', async (_name, label, value) => {
    const user = userEvent.setup({ delay: null });
    const { onSubmit } = renderMachine({ targetDurationSec: 1200 });
    await user.type(screen.getByLabelText(label), value);
    expect(
      screen.getByText(
        'Speed up to 100 km/h, incline from -15 to 40 %, whole level from 1 to 100. Leave a field empty to skip it.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByLabelText(label)).toHaveAttribute('aria-invalid', 'true');
    expect(log()).toBeDisabled();
    await user.click(log());
    expect(onSubmit).not.toHaveBeenCalled();
  });
});
