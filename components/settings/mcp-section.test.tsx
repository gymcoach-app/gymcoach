// @vitest-environment jsdom
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { McpScope } from '@/lib/mcp/scopes';
import { McpSection, type McpTokenSummary } from './mcp-section';

// What the settings page passes today: every scope that enables a tool.
const GRANTABLE: McpScope[] = [
  'programs:write',
  'equipment:write',
  'profile:write',
  'sessions:write',
  'sessions:edit',
];

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function token(overrides: Partial<McpTokenSummary>): McpTokenSummary {
  return {
    id: 'token-1',
    name: 'ChatGPT',
    tokenPrefix: 'gmc_test',
    scopes: [],
    createdAt: '2026-01-01T00:00:00.000Z',
    lastUsedAt: null,
    ...overrides,
  };
}

describe('McpSection', () => {
  it('formats the last-used date through the app formatter', () => {
    const browserDateFormatter = vi
      .spyOn(Date.prototype, 'toLocaleDateString')
      .mockImplementation(() => {
        throw new Error('Browser-default date formatting must not run during hydration.');
      });

    render(
      <McpSection
        grantableScopes={GRANTABLE}
        initialTokens={[
          token({
            scopes: ['programs:write', 'equipment:write', 'profile:write'],
            lastUsedAt: '2026-01-02T23:30:00.000Z',
          }),
        ]}
      />,
    );

    expect(screen.getByText(/used 01\/02\/2026/u)).toBeInTheDocument();
    expect(browserDateFormatter).not.toHaveBeenCalled();
  });

  it('lists the scopes of each connection, or read only when it has none', () => {
    render(
      <McpSection
        grantableScopes={GRANTABLE}
        initialTokens={[
          token({ id: 'a', name: 'Planner', scopes: ['programs:write', 'equipment:write'] }),
          token({ id: 'b', name: 'Analyst', scopes: [] }),
          token({ id: 'c', name: 'Importer', scopes: ['sessions:write'] }),
        ]}
      />,
    );

    const planner = screen.getByText('Planner').parentElement!;
    expect(within(planner).getByText('Can change: Programs, Gym equipment')).toBeInTheDocument();
    const analyst = screen.getByText('Analyst').parentElement!;
    expect(within(analyst).getByText('Read only')).toBeInTheDocument();
    const importer = screen.getByText('Importer').parentElement!;
    expect(within(importer).getByText('Can change: Workout history')).toBeInTheDocument();
  });

  it('offers one switch per grantable scope, all off, and sends only the chosen scopes', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
      Response.json(
        {
          token: token({ id: 'new', name: 'ChatGPT', scopes: ['equipment:write'] }),
          connectorUrl: 'https://gymcoach.example/mcp?token=placeholder',
        },
        { status: 201 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(<McpSection grantableScopes={GRANTABLE} initialTokens={[]} />);

    const switches = screen.getAllByRole('switch');
    expect(switches.map((item) => item.getAttribute('aria-label'))).toEqual([
      'Programs',
      'Gym equipment',
      'Profile',
      'Workout history',
      'Past strength set corrections',
    ]);
    // Least privilege: nothing is granted until the user turns it on.
    for (const item of switches) expect(item).not.toBeChecked();

    // Turn two on, then one back off: only what is still on is sent.
    await user.click(screen.getByRole('switch', { name: 'Gym equipment' }));
    await user.click(screen.getByRole('switch', { name: 'Programs' }));
    await user.click(screen.getByRole('switch', { name: 'Programs' }));
    await user.click(screen.getByRole('button', { name: 'Create connection' }));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/mcp-tokens');
    expect(JSON.parse(String(init?.body))).toEqual({
      name: 'ChatGPT',
      scopes: ['equipment:write'],
    });

    expect(await screen.findByText('Can change: Gym equipment')).toBeInTheDocument();
  });

  it('loads the recent write calls of one connection on demand', async () => {
    const fetchMock = vi.fn(async (_url: RequestInfo | URL) =>
      Response.json({
        entries: [
          {
            id: 'e2',
            createdAt: '2026-01-03T10:00:00.000Z',
            tool: 'activate_program',
            outcome: 'refused',
            errorCode: 'missing_scope',
          },
          {
            id: 'e1',
            createdAt: '2026-01-02T10:00:00.000Z',
            tool: 'update_program_metadata',
            outcome: 'ok',
            errorCode: null,
          },
        ],
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(
      <McpSection
        grantableScopes={GRANTABLE}
        initialTokens={[token({ id: 'tok-1', name: 'Planner', scopes: ['programs:write'] })]}
      />,
    );

    // Nothing is read until the user asks.
    expect(fetchMock).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Recent calls' }));

    expect(fetchMock).toHaveBeenCalledWith('/api/mcp-tokens/tok-1/audit');
    const region = await screen.findByRole('region', {
      name: 'Recent write calls of this connection',
    });
    expect(await within(region).findByText('activate_program')).toBeInTheDocument();
    expect(within(region).getByText('Refused')).toBeInTheDocument();
    expect(within(region).getByText('missing_scope')).toBeInTheDocument();
    expect(within(region).getByText('update_program_metadata')).toBeInTheDocument();
    expect(within(region).getByText('Done')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Hide recent calls' }));
    expect(screen.queryByRole('region')).not.toBeInTheDocument();
  });

  it('says so when a connection has no write calls, or when they cannot be loaded', async () => {
    const fetchMock = vi
      .fn(async (_url: RequestInfo | URL) => Response.json({ entries: [] }))
      .mockResolvedValueOnce(Response.json({ entries: [] }))
      .mockResolvedValueOnce(new Response('nope', { status: 500 }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(
      <McpSection
        grantableScopes={GRANTABLE}
        initialTokens={[token({ id: 'a', name: 'Quiet' }), token({ id: 'b', name: 'Broken' })]}
      />,
    );

    const [first, second] = screen.getAllByRole('button', { name: 'Recent calls' });
    await user.click(first!);
    expect(await screen.findByText('No write calls yet.')).toBeInTheDocument();
    await user.click(second!);
    expect(await screen.findByText('Could not load the recent calls.')).toBeInTheDocument();
  });

  // Issue #623: hiding and showing again while a load is pending starts a
  // second load; the first one, answering last, must not replace it.
  it('shows the latest load when an earlier one answers after it', async () => {
    const entry = (id: string, tool: string) => ({
      id,
      createdAt: '2026-01-02T10:00:00.000Z',
      tool,
      outcome: 'ok',
      errorCode: null,
    });
    let answerFirst: (response: Response) => void = () => {};
    const fetchMock = vi
      .fn(async (_url: RequestInfo | URL) => Response.json({ entries: [] }))
      .mockImplementationOnce(
        () =>
          new Promise<Response>((resolve) => {
            answerFirst = resolve;
          }),
      )
      .mockResolvedValueOnce(Response.json({ entries: [entry('new', 'update_program_metadata')] }));
    vi.stubGlobal('fetch', fetchMock);
    const user = userEvent.setup();
    render(
      <McpSection
        grantableScopes={GRANTABLE}
        initialTokens={[token({ id: 'tok-1', name: 'A' })]}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Recent calls' }));
    await user.click(screen.getByRole('button', { name: 'Hide recent calls' }));
    await user.click(screen.getByRole('button', { name: 'Recent calls' }));
    const region = await screen.findByRole('region', {
      name: 'Recent write calls of this connection',
    });
    expect(await within(region).findByText('update_program_metadata')).toBeInTheDocument();

    // The stale answer arrives and runs through its handlers.
    await act(async () => {
      answerFirst(Response.json({ entries: [entry('old', 'activate_program')] }));
      await new Promise((resolve) => setTimeout(resolve, 0));
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(within(region).getByText('update_program_metadata')).toBeInTheDocument();
    expect(within(region).queryByText('activate_program')).not.toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
