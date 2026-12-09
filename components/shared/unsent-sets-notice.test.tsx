// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const {
  countRefusedLegacySets,
  discardRefusedLegacySets,
  keepRefusedLegacySets,
  liveQuery,
  toastError,
} = vi.hoisted(
  () => ({
    countRefusedLegacySets: vi.fn(async (_userId: string) => 2),
    discardRefusedLegacySets: vi.fn(async (_userId: string) => 2),
    keepRefusedLegacySets: vi.fn(async (_userId: string) => 2),
    // The query function of the last useLiveQuery call, and the value it shows.
    liveQuery: { fn: null as null | (() => Promise<number>), value: 0 },
    toastError: vi.fn(),
  }),
);

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: { count?: number }) =>
    values?.count === undefined ? key : `${key}:${values.count}`,
}));
vi.mock('sonner', () => ({ toast: { error: toastError } }));
vi.mock('@/lib/sync', () => ({
  countRefusedLegacySets,
  discardRefusedLegacySets,
  keepRefusedLegacySets,
}));
vi.mock('dexie-react-hooks', () => ({
  useLiveQuery: (fn: () => Promise<number>) => {
    liveQuery.fn = fn;
    return liveQuery.value;
  },
}));

import { UnsentSetsNotice } from './unsent-sets-notice';

async function mount(userId: string | null) {
  await act(async () => {
    render(<UnsentSetsNotice userId={userId} />);
  });
}

describe('UnsentSetsNotice (#496)', () => {
  beforeEach(() => {
    countRefusedLegacySets.mockClear();
    discardRefusedLegacySets.mockClear();
    keepRefusedLegacySets.mockClear();
    toastError.mockClear();
    liveQuery.fn = null;
    liveQuery.value = 0;
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('shows nothing when no set waits for a decision', async () => {
    await mount('user-a');

    expect(screen.queryByRole('button')).toBeNull();
    expect(await liveQuery.fn?.()).toBe(2);
    expect(countRefusedLegacySets).toHaveBeenCalledWith('user-a');
  });

  it('counts nothing and shows nothing without a signed-in account', async () => {
    liveQuery.value = 2;
    await mount(null);

    expect(screen.queryByRole('button')).toBeNull();
    expect(await liveQuery.fn?.()).toBe(0);
    expect(countRefusedLegacySets).not.toHaveBeenCalled();
  });

  it('counts nothing when IndexedDB is unavailable', async () => {
    countRefusedLegacySets.mockRejectedValueOnce(new Error('blocked'));
    await mount('user-a');

    expect(await liveQuery.fn?.()).toBe(0);
  });

  it('explains the sets and deletes nothing when the user keeps them', async () => {
    liveQuery.value = 2;
    await mount('user-a');

    await userEvent.click(screen.getByRole('button', { name: 'unsentTitle' }));
    expect(screen.getByText('unsentDescription:2')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: 'unsentKeep' }));

    expect(discardRefusedLegacySets).not.toHaveBeenCalled();
    // Keep quiets the warning for a while rather than leaving it for good.
    expect(keepRefusedLegacySets).toHaveBeenCalledTimes(1);
    expect(keepRefusedLegacySets).toHaveBeenCalledWith('user-a');
  });

  it('decides nothing when the dialog is closed without an answer', async () => {
    liveQuery.value = 2;
    await mount('user-a');

    await userEvent.click(screen.getByRole('button', { name: 'unsentTitle' }));
    expect(screen.getByText('unsentDescription:2')).toBeTruthy();
    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByText('unsentDescription:2')).toBeNull());
    expect(keepRefusedLegacySets).not.toHaveBeenCalled();
    expect(discardRefusedLegacySets).not.toHaveBeenCalled();
  });

  it('keeps quiet when keeping fails: the warning simply stays', async () => {
    liveQuery.value = 2;
    keepRefusedLegacySets.mockRejectedValueOnce(new Error('blocked'));
    await mount('user-a');

    await userEvent.click(screen.getByRole('button', { name: 'unsentTitle' }));
    await userEvent.click(screen.getByRole('button', { name: 'unsentKeep' }));

    await waitFor(() => expect(keepRefusedLegacySets).toHaveBeenCalledTimes(1));
    expect(toastError).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'unsentTitle' })).toBeTruthy();
  });

  it("discards this account's refused sets only once the user confirms", async () => {
    liveQuery.value = 2;
    await mount('user-a');

    await userEvent.click(screen.getByRole('button', { name: 'unsentTitle' }));
    expect(discardRefusedLegacySets).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: 'unsentDiscard' }));

    expect(discardRefusedLegacySets).toHaveBeenCalledTimes(1);
    expect(discardRefusedLegacySets).toHaveBeenCalledWith('user-a');
    expect(keepRefusedLegacySets).not.toHaveBeenCalled();
    expect(toastError).not.toHaveBeenCalled();
  });

  it('says so when the discard fails', async () => {
    liveQuery.value = 1;
    discardRefusedLegacySets.mockRejectedValueOnce(new Error('blocked'));
    await mount('user-a');

    await userEvent.click(screen.getByRole('button', { name: 'unsentTitle' }));
    await userEvent.click(screen.getByRole('button', { name: 'unsentDiscard' }));

    await waitFor(() => expect(toastError).toHaveBeenCalledWith('unsentDiscardError'));
  });
});
