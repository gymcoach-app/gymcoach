// @vitest-environment jsdom
import { forwardRef, type ComponentPropsWithoutRef, type ElementRef } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { EditableSetsTable } from './editable-sets-table';
import type { PendingSet } from '@/lib/indexeddb';
import { loadPreferences, savePreferences } from '@/lib/preferences';

// How often the table and its effort selects render (issue #593). The table
// is the heaviest component of a live session, and its tests were the first
// to cross their time limit on a busy machine: what a render costs there is
// what it costs on a phone, many times over. Counted, not timed, so these
// tests say the same thing on any machine.
//
// - The table renders its value picker exactly once per render of its own,
//   so a stand-in for the picker counts the table's renders.
// - A stand-in around the select trigger counts the renders of each effort
//   select, by its label.
const counts = vi.hoisted(() => ({ table: 0, selects: new Map<string, number>() }));

vi.mock('@/components/session/set-value-picker', () => ({
  SetValuePicker: () => {
    counts.table += 1;
    return null;
  },
}));

vi.mock('@/components/ui/select', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/components/ui/select')>();
  const SelectTrigger = forwardRef<
    ElementRef<typeof actual.SelectTrigger>,
    ComponentPropsWithoutRef<typeof actual.SelectTrigger>
  >((props, ref) => {
    const label = props['aria-label'] ?? '';
    counts.selects.set(label, (counts.selects.get(label) ?? 0) + 1);
    return <actual.SelectTrigger ref={ref} {...props} />;
  });
  SelectTrigger.displayName = 'CountedSelectTrigger';
  return { ...actual, SelectTrigger };
});

const programExercise = {
  id: 'pe-1',
  exerciseId: 'exercise-1',
  targetSets: 3,
  targetRepsMin: 8,
  targetRepsMax: 12,
  targetRIR: 2,
  exercise: { id: 'exercise-1', name: 'Squat', category: 'COMPOUND' },
} as never;

function loggedSet(setNumber: number, extra: Partial<PendingSet> = {}): PendingSet {
  return {
    localId: `local-${setNumber}`,
    sessionId: 'session-1',
    exerciseId: 'exercise-1',
    setNumber,
    weight: 100,
    reps: 8,
    rir: 2,
    notes: null,
    isWarmup: false,
    isDropSet: false,
    status: 'synced',
    serverId: `server-${setNumber}`,
    syncedAt: 1,
    attempts: 0,
    lastError: null,
    createdAt: 1,
    ...extra,
  } as PendingSet;
}

const machines = [
  {
    id: 'machine-1',
    name: 'Hack Squat',
    equipmentType: 'MACHINE',
    weightOptions: [20, 40, 60],
    exerciseLinks: [{ exerciseId: 'exercise-1' }],
  },
] as never;

function table(props: Partial<Parameters<typeof EditableSetsTable>[0]> = {}) {
  return (
    <EditableSetsTable
      programExercise={programExercise}
      sets={[]}
      lastPerformance={undefined}
      readiness={null}
      deloadActive={false}
      unit="KG"
      onSubmit={vi.fn()}
      onDeleteSet={vi.fn()}
      onUpdateSet={vi.fn().mockResolvedValue(undefined)}
      {...props}
    />
  );
}

beforeAll(() => {
  HTMLElement.prototype.hasPointerCapture = () => false;
  HTMLElement.prototype.setPointerCapture = () => undefined;
  HTMLElement.prototype.releasePointerCapture = () => undefined;
  HTMLElement.prototype.scrollIntoView = () => undefined;
});

beforeEach(() => {
  window.localStorage.clear();
  counts.table = 0;
  counts.selects.clear();
});

describe('EditableSetsTable render counts', () => {
  it('renders once on mount when the stored columns are the default ones', () => {
    render(table({ sets: [loggedSet(1)] }));
    expect(screen.getByTestId('set-metric-header-1RM')).toBeInTheDocument();
    expect(counts.table).toBe(1);
  });

  it('starts on the equipment of the last set in that one render', () => {
    render(
      table({
        sets: [loggedSet(1, { gymEquipmentId: 'machine-1' })],
        gymId: 'gym-1',
        equipmentOptions: machines,
      }),
    );
    expect(screen.getByRole('combobox', { name: /equipment/i })).toHaveTextContent('Hack Squat');
    expect(counts.table).toBe(1);
  });

  it('renders a second time on mount only to show other stored columns', () => {
    savePreferences({ ...loadPreferences(), setTableMetrics: ['1RM', 'VOLUME'] });
    render(table({ sets: [loggedSet(1)] }));
    expect(screen.getByTestId('set-metric-header-VOLUME')).toBeInTheDocument();
    expect(counts.table).toBe(2);
  });

  it('seeds the draft again when a set is logged, in one more pass', () => {
    const view = render(table({ sets: [loggedSet(1)] }));
    counts.table = 0;
    view.rerender(table({ sets: [loggedSet(1), loggedSet(2, { weight: 105 })] }));
    expect(screen.getByRole('button', { name: /set 3 weight/i })).toHaveTextContent('105');
    // The render with the new props, then the one that shows the new draft.
    expect(counts.table).toBe(2);
  });

  it('leaves every effort select alone when a value picker opens', () => {
    render(table({ sets: [loggedSet(1), loggedSet(2)] }));
    expect([...counts.selects.keys()].sort()).toEqual([
      'Set 1 reps in reserve',
      'Set 2 reps in reserve',
      'Set 3 reps in reserve',
    ]);
    counts.table = 0;
    counts.selects.clear();

    fireEvent.click(screen.getByRole('button', { name: /set 3 weight/i }));

    // The table rendered again for the picker, the three selects did not.
    expect(counts.table).toBe(1);
    expect([...counts.selects.keys()]).toEqual([]);
  });

  it('renders only the select of the row whose set is being saved', async () => {
    const user = userEvent.setup();
    let saved: () => void = () => undefined;
    const onUpdateSet = vi.fn(() => new Promise<void>((resolve) => (saved = resolve)));
    render(table({ sets: [loggedSet(1), loggedSet(2)], onUpdateSet }));

    await user.click(screen.getByRole('combobox', { name: 'Set 1 reps in reserve' }));
    counts.selects.clear();
    await user.click(screen.getByRole('option', { name: '1' }));
    await waitFor(() => expect(onUpdateSet).toHaveBeenCalledTimes(1));
    expect(screen.getByRole('combobox', { name: 'Set 1 reps in reserve' })).toBeDisabled();
    saved();
    await waitFor(() =>
      expect(screen.getByRole('combobox', { name: 'Set 1 reps in reserve' })).not.toBeDisabled(),
    );

    expect([...counts.selects.keys()]).toEqual(['Set 1 reps in reserve']);
  });

  it('saves an effort change through the handlers of the latest render', async () => {
    const user = userEvent.setup();
    const first = vi.fn().mockResolvedValue(undefined);
    const latest = vi.fn().mockResolvedValue(undefined);
    const sets = [loggedSet(1)];
    const view = render(table({ sets, onUpdateSet: first }));
    counts.selects.clear();
    view.rerender(table({ sets, onUpdateSet: latest }));
    // Nothing a select shows has changed, so none rendered again: the select
    // on screen still holds the handler it was first given.
    expect([...counts.selects.keys()]).toEqual([]);

    await user.click(screen.getByRole('combobox', { name: 'Set 1 reps in reserve' }));
    await user.click(screen.getByRole('option', { name: '0' }));

    await waitFor(() =>
      expect(latest).toHaveBeenCalledWith(sets[0], { weight: 100, reps: 8, rir: 0 }),
    );
    expect(first).not.toHaveBeenCalled();
  });

  it('applies an effort picked for the next set after other changes of the draft', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(
      table({
        onSubmit,
        recommendation: { weight: 60, reps: 9, rir: 3 } as never,
      }),
    );
    fireEvent.click(screen.getByRole('button', { name: /apply.*recommend/i }));

    await user.click(screen.getByRole('combobox', { name: 'Set 1 reps in reserve' }));
    await user.click(screen.getByRole('option', { name: '1' }));
    fireEvent.click(screen.getByRole('button', { name: /confirm set 1/i }));

    await waitFor(() =>
      expect(onSubmit).toHaveBeenCalledWith(
        expect.objectContaining({ weight: 60, reps: 9, rir: 1 }),
      ),
    );
  });
});
