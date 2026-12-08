// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { CoachAdjustments } from './coach-adjustments';
import { EffortScaleProvider } from '@/components/shared/effort-scale-provider';
import { DistanceUnitProvider } from '@/components/shared/distance-unit-provider';

afterEach(() => {
  vi.unstubAllGlobals();
});

function renderAdjustments(scale: 'RIR' | 'RPE') {
  const fetchMock = vi.fn(async () =>
    Response.json({ appliedAt: '2026-11-10T10:00:00.000Z', applied: [], skipped: [] }),
  );
  vi.stubGlobal('fetch', fetchMock);
  render(
    <EffortScaleProvider scale={scale}>
      <CoachAdjustments
        debriefId="debrief-1"
        initialAdjustments={[
          { exerciseName: 'Bench Press', summary: 'Push a little harder', suggestedRIR: 3 },
        ]}
        programDefaults={{}}
        alreadyApplied={false}
        onApplied={vi.fn()}
      />
    </EffortScaleProvider>,
  );
  return fetchMock;
}

async function appliedRir(fetchMock: ReturnType<typeof vi.fn>): Promise<unknown> {
  fireEvent.click(screen.getByRole('button', { name: 'Apply 1 adjustment' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  const init = fetchMock.mock.calls[0]![1] as RequestInit;
  const body = JSON.parse(String(init.body)) as { adjustments: { suggestedRIR: unknown }[] };
  return body.adjustments[0]!.suggestedRIR;
}

describe('CoachAdjustments effort target', () => {
  it('shows the suggestion as RPE and applies the RIR behind the RPE typed', async () => {
    const fetchMock = renderAdjustments('RPE');
    const field = screen.getByLabelText('RPE') as HTMLInputElement;
    expect(field.value).toBe('7');
    fireEvent.change(field, { target: { value: '8' } });
    expect(await appliedRir(fetchMock)).toBe(2);
  });

  it('applies the untouched suggestion as its stored RIR on the RPE scale', async () => {
    const fetchMock = renderAdjustments('RPE');
    expect(await appliedRir(fetchMock)).toBe(3);
  });

  it('does not send a fractional RIR the apply route would refuse', async () => {
    const fetchMock = renderAdjustments('RIR');
    const field = screen.getByLabelText('RIR') as HTMLInputElement;
    fireEvent.focus(field);
    fireEvent.change(field, { target: { value: '2.5' } });
    expect(field).toHaveAttribute('aria-invalid', 'true');
    // Nothing fractional leaves the field: the suggestion keeps its whole RIR.
    expect(await appliedRir(fetchMock)).toBe(3);
  });

  it('clears the suggested effort when the field is emptied', async () => {
    const fetchMock = renderAdjustments('RPE');
    fireEvent.change(screen.getByLabelText('RPE'), { target: { value: '' } });
    expect(await appliedRir(fetchMock)).toBeNull();
  });

  it('keeps the RIR field and value as they were on the RIR scale', async () => {
    const fetchMock = renderAdjustments('RIR');
    const field = screen.getByLabelText('RIR') as HTMLInputElement;
    expect(field.value).toBe('3');
    fireEvent.change(field, { target: { value: '1' } });
    expect(await appliedRir(fetchMock)).toBe(1);
  });
});

// Issue #558, slice 4: an adjustment to a cardio exercise is shown, edited
// and applied in cardio terms.
describe('CoachAdjustments cardio targets', () => {
  const placeholders = { targetSets: 1, targetRepsMin: 1, targetRepsMax: 1, targetRIR: 0, restSec: 60 };

  function renderCardio(
    adjustment: Record<string, unknown>,
    unit: 'km' | 'mi' = 'km',
    current: Record<string, number> = { durationMin: 20, speedKmh: 9 },
  ) {
    const fetchMock = vi.fn(async () =>
      Response.json({ appliedAt: '2026-12-08T10:00:00.000Z', applied: [], skipped: [] }),
    );
    vi.stubGlobal('fetch', fetchMock);
    render(
      <EffortScaleProvider scale="RIR">
        <DistanceUnitProvider unit={unit}>
          <CoachAdjustments
            debriefId="debrief-1"
            initialAdjustments={[
              { exerciseName: 'Treadmill', summary: 'A little longer', ...adjustment },
              { exerciseName: 'Bench Press', summary: 'One more set', suggestedSets: 5 },
            ]}
            programDefaults={{
              Treadmill: { ...placeholders, cardio: current },
              'Bench Press': {
                targetSets: 4,
                targetRepsMin: 6,
                targetRepsMax: 10,
                targetRIR: 2,
                restSec: 120,
                cardio: null,
              },
            }}
            alreadyApplied={false}
            onApplied={vi.fn()}
          />
        </DistanceUnitProvider>
      </EffortScaleProvider>,
    );
    return fetchMock;
  }

  async function applied(fetchMock: ReturnType<typeof vi.fn>) {
    fireEvent.click(screen.getByRole('button', { name: 'Apply 2 adjustments' }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    const init = fetchMock.mock.calls[0]![1] as RequestInit;
    const body = JSON.parse(String(init.body)) as { adjustments: Record<string, unknown>[] };
    return body.adjustments;
  }

  const input = (label: RegExp) => screen.getByLabelText(label) as HTMLInputElement;

  it('shows the cardio fields for a cardio exercise and the strength ones for the other', () => {
    renderCardio({ suggestedDurationMin: 25 });
    // The proposed duration over the current target.
    expect(input(/^Duration \(min\)/).value).toBe('25');
    expect(input(/^Speed \(km\/h/).value).toBe('9');
    expect(input(/^Incline/).value).toBe('');
    expect(input(/^Target RPE/).value).toBe('');
    // One row of strength fields only: the bench press.
    expect(screen.getAllByText('Reps min')).toHaveLength(1);
    expect(screen.getAllByText('Sets')).toHaveLength(1);
  });

  it('applies only the values that differ from the current target', async () => {
    const fetchMock = renderCardio({ suggestedDurationMin: 25 });
    const [cardio, strength] = await applied(fetchMock);
    expect(cardio).toEqual({
      exerciseName: 'Treadmill',
      summary: 'A little longer',
      suggestedDurationMin: 25,
    });
    // The strength row still sends its pre-filled program values.
    expect(strength).toMatchObject({ suggestedSets: 5, suggestedRepsMin: 6, suggestedRestSec: 120 });
  });

  it('applies a value the user typed, and drops a proposal they emptied', async () => {
    const fetchMock = renderCardio({ suggestedDurationMin: 25, suggestedRpe: 6 });
    fireEvent.change(input(/^Speed \(km\/h/), { target: { value: '10.5' } });
    fireEvent.change(input(/^Incline/), { target: { value: '1.5' } });
    // The row has no RPE: emptying the proposed one leaves nothing to clear,
    // so nothing is sent for it (absent = unchanged).
    fireEvent.change(input(/^Target RPE/), { target: { value: '' } });
    const [cardio] = await applied(fetchMock);
    expect(cardio).toEqual({
      exerciseName: 'Treadmill',
      summary: 'A little longer',
      suggestedDurationMin: 25,
      suggestedSpeedKmh: 10.5,
      suggestedInclinePct: 1.5,
    });
  });

  it('clears a value the row has when its field is emptied: null is sent for it', async () => {
    const fetchMock = renderCardio({ suggestedDurationMin: 25 });
    // The row has a speed of 9 km/h; the user removes it.
    expect(input(/^Speed \(km\/h/).value).toBe('9');
    fireEvent.change(input(/^Speed \(km\/h/), { target: { value: '' } });
    const [cardio] = await applied(fetchMock);
    expect(cardio).toEqual({
      exerciseName: 'Treadmill',
      summary: 'A little longer',
      suggestedDurationMin: 25,
      suggestedSpeedKmh: null,
    });
  });

  it('sends nothing for a field emptied and typed back to its current value', async () => {
    const fetchMock = renderCardio({ suggestedDurationMin: 25 });
    fireEvent.change(input(/^Speed \(km\/h/), { target: { value: '' } });
    fireEvent.change(input(/^Speed \(km\/h/), { target: { value: '9' } });
    const [cardio] = await applied(fetchMock);
    expect(cardio).not.toHaveProperty('suggestedSpeedKmh');
  });

  it('shows and takes the distance and the speed in miles for a miles user', async () => {
    const fetchMock = renderCardio({ suggestedDistanceKm: 5 }, 'mi', {
      durationMin: 30,
      speedKmh: 9.66,
    });
    expect(input(/^Distance \(mi/).value).toBe('3.11');
    expect(input(/^Speed \(mph/).value).toBe('6');
    fireEvent.change(input(/^Speed \(mph/), { target: { value: '6.5' } });
    const [cardio] = await applied(fetchMock);
    // The untouched distance stays the 5 km proposed; the speed is km/h.
    expect(cardio).toMatchObject({ suggestedDistanceKm: 5, suggestedSpeedKmh: 10.46 });
    expect(cardio).not.toHaveProperty('suggestedDurationMin');
  });

  it('reads the row as cardio from the adjustment when the program no longer has it', () => {
    vi.stubGlobal('fetch', vi.fn());
    render(
      <EffortScaleProvider scale="RIR">
        <CoachAdjustments
          debriefId="debrief-1"
          initialAdjustments={[
            { exerciseName: 'Rower', summary: 'Longer', suggestedDurationMin: 12 },
          ]}
          programDefaults={{}}
          alreadyApplied={false}
          onApplied={vi.fn()}
        />
      </EffortScaleProvider>,
    );
    expect(input(/^Duration \(min\)/).value).toBe('12');
    expect(screen.queryByText('Reps min')).toBeNull();
  });
});
