// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as nextIntl from 'next-intl';
import { GymProfilesSection } from './gym-profiles-section';

vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function stubSave() {
  const fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body));
    return new Response(JSON.stringify({ id: 'g1', exerciseConfigs: [], ...body }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function savedBody(fetchMock: ReturnType<typeof stubSave>) {
  const init = fetchMock.mock.calls[0]?.[1];
  return JSON.parse(String(init?.body));
}

describe('GymProfilesSection weight lists', () => {
  it('saves typed plates as an ascending list in English', async () => {
    const user = userEvent.setup();
    const fetchMock = stubSave();
    render(<GymProfilesSection initialGyms={[]} activeGymId={null} exercises={[]} />);

    await user.type(screen.getByLabelText('Gym name'), 'Home');
    const plates = screen.getByLabelText('Plate denominations (kg, per side)');
    expect(plates).toHaveAttribute('placeholder', '1.25, 2.5, 5, 10, 15, 20');
    await user.type(plates, '20, 2.5, 10');
    await user.tab();
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() => expect(fetchMock).toHaveBeenCalled());
    expect(savedBody(fetchMock).plateWeights).toEqual([2.5, 10, 20]);
  });

  describe('in a comma-decimal locale (issue #514)', () => {
    it('saves "2,5" as one 2.5 kg plate, never 2 and 5', async () => {
      vi.spyOn(nextIntl, 'useLocale').mockReturnValue('fr');
      const user = userEvent.setup();
      const fetchMock = stubSave();
      render(<GymProfilesSection initialGyms={[]} activeGymId={null} exercises={[]} />);

      await user.type(screen.getByLabelText('Gym name'), 'Home');
      const plates = screen.getByLabelText('Plate denominations (kg, per side)');
      expect(plates).toHaveAttribute('placeholder', '1,25, 2,5, 5, 10, 15, 20');
      await user.type(plates, '20, 2,5, 1,25');
      await user.tab();
      expect(screen.getByLabelText('Plate denominations (kg, per side)')).toHaveValue(
        '1,25, 2,5, 20',
      );
      await user.click(screen.getByRole('button', { name: 'Save' }));

      await waitFor(() => expect(fetchMock).toHaveBeenCalled());
      expect(savedBody(fetchMock).plateWeights).toEqual([1.25, 2.5, 20]);
    });
  });
});

it('enters separate bar and plate counts without editing the shared list', async () => {
  const user = userEvent.setup();
  const fetchMock = stubSave();
  render(<GymProfilesSection initialGyms={[]} activeGymId={null} exercises={[]} />);
  await user.type(screen.getByLabelText('Gym name'), 'Home');
  await user.type(screen.getByLabelText('Plate denominations (kg, per side)'), '10');
  await user.click(screen.getByRole('switch', { name: 'Separate plate inventories' }));
  const large = screen.getByRole('group', { name: 'Large collar' });
  const small = screen.getByRole('group', { name: 'Small collar' });
  for (const [group, bar, plate, count] of [[large, '20', '5', '4'], [small, '10', '2.5', '0']] as const) {
    await user.type(within(group).getByLabelText('Bar weights (kg)'), bar);
    await user.click(within(group).getByRole('button', { name: 'Add plate' }));
    await user.type(within(group).getByLabelText('Plate weight (kg)'), plate);
    await user.type(within(group).getByLabelText('Total plates'), count);
  }
  await user.click(screen.getByRole('button', { name: 'Save' }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));
  expect(savedBody(fetchMock)).toMatchObject({
    plateWeights: [10],
    barbellCompatibility: {
      large: { barsKg: [20], plates: [{ kg: 5, quantity: 4 }] },
      small: { barsKg: [10], plates: [{ kg: 2.5, quantity: 0 }] },
    },
  });
});
