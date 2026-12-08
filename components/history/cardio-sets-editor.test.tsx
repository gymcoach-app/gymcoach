// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CardioSetsEditor, type CardioEditorSet } from './cardio-sets-editor';
import { DistanceUnitProvider } from '@/components/shared/distance-unit-provider';
import type { DistanceUnit } from '@/lib/cardio';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('sonner', () => ({ toast }));

const run: CardioEditorSet = {
  id: 'run-1',
  setNumber: 1,
  durationSec: 1500,
  distanceM: 5000,
  avgHr: 150,
  maxHr: null,
  speedKmh: null,
  inclinePct: null,
  resistanceLevel: null,
};

// A treadmill set logged with its machine settings (issue #558, slice 3).
const treadmill: CardioEditorSet = {
  id: 'run-2',
  setNumber: 1,
  durationSec: 1200,
  distanceM: null,
  avgHr: null,
  maxHr: null,
  speedKmh: 5,
  inclinePct: 2,
  resistanceLevel: null,
};

afterEach(() => {
  vi.clearAllMocks();
});

function renderEditor(
  sets: CardioEditorSet[] = [run],
  unit: DistanceUnit = 'km',
  disabled = false,
) {
  const handlers = {
    onAdd: vi.fn().mockResolvedValue(true),
    onSave: vi.fn().mockResolvedValue(true),
    onDelete: vi.fn().mockResolvedValue(true),
  };
  render(
    <DistanceUnitProvider unit={unit}>
      <CardioSetsEditor sets={sets} disabled={disabled} {...handlers} />
    </DistanceUnitProvider>,
  );
  return handlers;
}

describe('CardioSetsEditor (issue #389)', () => {
  it('shows the stored cardio fields of a set', () => {
    renderEditor();
    expect(screen.getByLabelText('Set 1 duration (mm:ss)')).toHaveValue('25:00');
    expect(screen.getByLabelText('Set 1 distance (km)')).toHaveValue('5');
    expect(screen.getByLabelText('Set 1 average heart rate')).toHaveValue('150');
    expect(screen.getByLabelText('Set 1 peak heart rate')).toHaveValue('');
    // Nothing to save until a field changes.
    expect(screen.getByRole('button', { name: 'Save set 1' })).toBeDisabled();
  });

  it('saves an edited set with seconds, meters and heart rates', async () => {
    const { onSave } = renderEditor();
    fireEvent.change(screen.getByLabelText('Set 1 duration (mm:ss)'), {
      target: { value: '27:30' },
    });
    fireEvent.change(screen.getByLabelText('Set 1 distance (km)'), { target: { value: '5,2' } });
    fireEvent.change(screen.getByLabelText('Set 1 peak heart rate'), { target: { value: '171' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(run, {
        durationSec: 1650,
        distanceM: 5200,
        avgHr: 150,
        maxHr: 171,
      }),
    );
  });

  it('keeps the stored meters when a miles user saves without touching the distance', async () => {
    const { onSave } = renderEditor([run], 'mi');
    // 5000 m reads 3.11 mi; converting that back would store 5005 m.
    expect(screen.getByLabelText('Set 1 distance (mi)')).toHaveValue('3.11');
    fireEvent.change(screen.getByLabelText('Set 1 duration (mm:ss)'), {
      target: { value: '26:00' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));

    await waitFor(() =>
      expect(onSave).toHaveBeenCalledWith(run, expect.objectContaining({ distanceM: 5000 })),
    );
  });

  it('refuses invalid values with a message and sends nothing', () => {
    const { onSave, onAdd } = renderEditor();
    fireEvent.change(screen.getByLabelText('Set 1 average heart rate'), { target: { value: '20' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
    fireEvent.change(screen.getByLabelText('Set 2 duration (mm:ss)'), { target: { value: 'abc' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add set 2' }));

    expect(onSave).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledTimes(2);
    expect(toast.error).toHaveBeenCalledWith('Enter a valid duration, for example 25:00.');
  });

  it('adds a set after the last one and clears the row once it is stored', async () => {
    const { onAdd } = renderEditor();
    const add = screen.getByRole('button', { name: 'Add set 2' });
    expect(add).toBeDisabled();
    fireEvent.change(screen.getByLabelText('Set 2 duration (mm:ss)'), { target: { value: '12' } });
    fireEvent.click(add);

    await waitFor(() =>
      expect(onAdd).toHaveBeenCalledWith({
        durationSec: 720,
        distanceM: null,
        avgHr: null,
        maxHr: null,
      }),
    );
    await waitFor(() => expect(screen.getByLabelText('Set 2 duration (mm:ss)')).toHaveValue(''));
  });

  describe('machine settings (issue #558, slice 3)', () => {
    it('shows the logged speed, incline and level and saves an edit of them', async () => {
      const { onSave } = renderEditor([treadmill]);
      expect(screen.getByLabelText('Set 1 speed (km/h)')).toHaveValue('5');
      expect(screen.getByLabelText('Set 1 incline (%)')).toHaveValue('2');
      expect(screen.getByLabelText('Set 1 resistance level')).toHaveValue('');

      fireEvent.change(screen.getByLabelText('Set 1 speed (km/h)'), { target: { value: '6,5' } });
      fireEvent.change(screen.getByLabelText('Set 1 incline (%)'), { target: { value: '-1.5' } });
      fireEvent.change(screen.getByLabelText('Set 1 resistance level'), { target: { value: '8' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));

      await waitFor(() =>
        expect(onSave).toHaveBeenCalledWith(
          treadmill,
          expect.objectContaining({ speedKmh: 6.5, inclinePct: -1.5, resistanceLevel: 8 }),
        ),
      );
    });

    it('clears an emptied setting and leaves the untouched ones out of the save', async () => {
      const { onSave } = renderEditor([treadmill]);
      fireEvent.change(screen.getByLabelText('Set 1 incline (%)'), { target: { value: '' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));

      await waitFor(() =>
        expect(onSave).toHaveBeenCalledWith(treadmill, {
          durationSec: 1200,
          distanceM: null,
          avgHr: null,
          maxHr: null,
          inclinePct: null,
        }),
      );
    });

    // Review of #612: a row stored with more decimals than the field shows
    // (written before every input rounded to one decimal) reads "2.3". Saving
    // it for another reason must not rewrite the incline.
    it('does not rewrite an incline stored with more decimals than it shows', async () => {
      const legacy = { ...treadmill, inclinePct: 2.25 };
      const { onSave } = renderEditor([legacy]);
      expect(screen.getByLabelText('Set 1 incline (%)')).toHaveValue('2.3');
      fireEvent.change(screen.getByLabelText('Set 1 duration (mm:ss)'), {
        target: { value: '21:00' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0]![1]).toEqual({
        durationSec: 1260,
        distanceM: null,
        avgHr: null,
        maxHr: null,
      });

      // A real change of the incline is still sent.
      fireEvent.change(screen.getByLabelText('Set 1 incline (%)'), { target: { value: '2.5' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
      await waitFor(() =>
        expect(onSave).toHaveBeenLastCalledWith(
          legacy,
          expect.objectContaining({ inclinePct: 2.5 }),
        ),
      );
    });

    it('adds a set with the settings typed in its row', async () => {
      const { onAdd } = renderEditor([treadmill]);
      fireEvent.change(screen.getByLabelText('Set 2 duration (mm:ss)'), { target: { value: '15' } });
      fireEvent.change(screen.getByLabelText('Set 2 resistance level'), { target: { value: '6' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add set 2' }));

      await waitFor(() =>
        expect(onAdd).toHaveBeenCalledWith({
          durationSec: 900,
          distanceM: null,
          avgHr: null,
          maxHr: null,
          resistanceLevel: 6,
        }),
      );
    });

    it('types the speed in mph for a miles user and keeps the stored km/h when untouched', async () => {
      const { onSave } = renderEditor([treadmill], 'mi');
      // 5 km/h reads 3.11 mph; converting that back would store 5.01 km/h.
      expect(screen.getByLabelText('Set 1 speed (mph)')).toHaveValue('3.11');
      fireEvent.change(screen.getByLabelText('Set 1 duration (mm:ss)'), {
        target: { value: '21:00' },
      });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
      // The untouched speed is not sent at all, so the stored 5 km/h stays.
      await waitFor(() => expect(onSave).toHaveBeenCalledTimes(1));
      expect(onSave.mock.calls[0]![1]).not.toHaveProperty('speedKmh');

      fireEvent.change(screen.getByLabelText('Set 1 speed (mph)'), { target: { value: '6' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
      await waitFor(() =>
        expect(onSave).toHaveBeenLastCalledWith(
          treadmill,
          expect.objectContaining({ speedKmh: 9.66 }),
        ),
      );
    });

    it('refuses a setting out of bounds with its own message and sends nothing', () => {
      const { onSave, onAdd } = renderEditor([treadmill]);
      fireEvent.change(screen.getByLabelText('Set 1 incline (%)'), { target: { value: '41' } });
      fireEvent.click(screen.getByRole('button', { name: 'Save set 1' }));
      fireEvent.change(screen.getByLabelText('Set 2 duration (mm:ss)'), { target: { value: '10' } });
      fireEvent.change(screen.getByLabelText('Set 2 resistance level'), { target: { value: '0' } });
      fireEvent.click(screen.getByRole('button', { name: 'Add set 2' }));

      expect(onSave).not.toHaveBeenCalled();
      expect(onAdd).not.toHaveBeenCalled();
      expect(toast.error).toHaveBeenCalledTimes(2);
      expect(toast.error).toHaveBeenCalledWith(
        'Check the machine settings: speed up to 100 km/h, incline from -15 to 40 %, whole level from 1 to 100.',
      );
    });
  });

  it('keeps what was typed when the server refuses the new set', async () => {
    const { onAdd } = renderEditor([]);
    onAdd.mockResolvedValue(false);
    fireEvent.change(screen.getByLabelText('Set 1 duration (mm:ss)'), { target: { value: '30:00' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add set 1' }));

    await waitFor(() => expect(onAdd).toHaveBeenCalled());
    await waitFor(() => expect(screen.getByRole('button', { name: 'Add set 1' })).toBeEnabled());
    expect(screen.getByLabelText('Set 1 duration (mm:ss)')).toHaveValue('30:00');
  });

  it('changes nothing while the caller has it disabled', () => {
    const { onAdd, onDelete } = renderEditor([run], 'km', true);
    expect(screen.getByLabelText('Set 1 duration (mm:ss)')).toBeDisabled();
    expect(screen.getByLabelText('Set 2 duration (mm:ss)')).toBeDisabled();
    const remove = screen.getByRole('button', { name: 'Delete set 1' });
    expect(remove).toBeDisabled();
    fireEvent.click(remove);
    expect(screen.getByRole('button', { name: 'Add set 2' })).toBeDisabled();
    expect(onDelete).not.toHaveBeenCalled();
    expect(onAdd).not.toHaveBeenCalled();
  });

  it('deletes a set', async () => {
    const { onDelete } = renderEditor();
    fireEvent.click(screen.getByRole('button', { name: 'Delete set 1' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalledWith(run));
  });
});
