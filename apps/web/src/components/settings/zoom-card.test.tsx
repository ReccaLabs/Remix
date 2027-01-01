// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ZoomConnection } from '@remix/types/api';
import { ToastProvider } from '@remix/ui';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';
import settings from '../../../messages/en/settings.json';
import { expectNoAxeViolations } from '../../../test/axe';
import { ZoomCard } from './zoom-card';

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
const navigate = vi.hoisted(() => ({ hardNavigate: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/navigate', () => navigate);
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  navigate.hardNavigate.mockClear();
  window.history.replaceState(null, '', '/');
});

const text = settings.integrations.zoom;
const STATE = 's'.repeat(43);
const CONNECTED: ZoomConnection = {
  state: 'connected',
  email: 'teacher@example.lk',
  capacity: 100,
  connectedAt: '2026-10-03T04:30:00Z',
  upcomingClasses: 0,
};
const NONE: ZoomConnection = { state: 'not_connected', available: true };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string, path?: string) =>
  json(
    {
      type: 'about:blank',
      title: code,
      status,
      code,
      ...(path ? { errors: [{ path, message: 'x' }] } : {}),
    },
    status,
  );

function answers(...list: Response[]) {
  const fetch = vi.fn<(url: string, init: RequestInit) => Promise<Response>>(() =>
    Promise.resolve(list.shift()!),
  );
  vi.stubGlobal('fetch', fetch);
  return fetch;
}

const wrap = (initial: ZoomConnection) =>
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ settings }}>
      <ToastProvider dismissLabel="Dismiss" regionLabel="Notifications">
        <ZoomCard initial={initial} />
      </ToastProvider>
    </NextIntlClientProvider>,
  );

describe('SET-04 Zoom card', () => {
  it('offers to connect and sends the owner to the address the API gives', async () => {
    const fetch = answers(json({ authorizeUrl: 'https://zoom.us/oauth/authorize?x=1' }));
    const { container } = wrap(NONE);
    expect(screen.getByText(text.status.not_connected)).toBeInTheDocument();
    expect(screen.getByText(text.paidPlan)).toBeInTheDocument();
    await expectNoAxeViolations(container);
    await userEvent.click(screen.getByRole('button', { name: text.connect }));
    expect(navigate.hardNavigate).toHaveBeenCalledWith('https://zoom.us/oauth/authorize?x=1');
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('has nothing to press on a server without a Zoom app', () => {
    wrap({ state: 'not_connected', available: false });
    expect(screen.getByText(text.unavailable)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('finishes the connection from the fragment, which leaves the address', async () => {
    window.history.replaceState(null, '', `/admin/settings/integrations#state=${STATE}&code=C1`);
    const fetch = answers(json(CONNECTED));
    const { container } = wrap(NONE);
    expect(await screen.findByText('teacher@example.lk')).toBeInTheDocument();
    expect(window.location.hash).toBe('');
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({
      state: STATE,
      code: 'C1',
    });
    expect(screen.getByText(text.renameBody)).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it.each([
    [problem(400, 'VALIDATION_FAILED', 'state'), 'state'],
    [problem(400, 'VALIDATION_FAILED', 'account'), 'account'],
    [problem(503, 'MEETING_PROVIDER_UNAVAILABLE'), 'unavailable'],
  ] as const)('explains why it did not connect (%#)', async (response, key) => {
    window.history.replaceState(null, '', `/x#state=${STATE}&code=C1`);
    answers(response);
    wrap(NONE);
    expect(await screen.findByText(text.problems[key])).toBeInTheDocument();
  });

  it('tells another institute apart from an existing connection', async () => {
    window.history.replaceState(null, '', `/x#state=${STATE}&code=C1`);
    answers(problem(409, 'CONFLICT'), json(NONE));
    wrap(NONE);
    expect(await screen.findByText(text.problems.elsewhere)).toBeInTheDocument();
  });

  it('says so when the owner cancels at Zoom, without calling the API', async () => {
    window.history.replaceState(null, '', '/x#refused=1');
    const fetch = answers();
    wrap(NONE);
    expect(await screen.findByText(text.problems.refused)).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('asks before disconnecting and sends the number it showed', async () => {
    const fetch = answers(json(NONE));
    wrap({ ...CONNECTED, upcomingClasses: 2 });
    await userEvent.click(screen.getByRole('button', { name: text.disconnect }));
    expect(screen.getByText('2 upcoming classes lose their Zoom meetings.')).toBeInTheDocument();
    expect(fetch).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: text.dialog.confirm }));
    await waitFor(() =>
      expect(screen.getByText(text.status.not_connected)).toBeInTheDocument(),
    );
    expect(JSON.parse(fetch.mock.calls[0]![1].body as string)).toEqual({ upcomingClasses: 2 });
  });

  it('offers to connect again when Zoom stopped accepting us', async () => {
    const { container } = wrap({ ...CONNECTED, state: 'needs_reconnect' });
    expect(screen.getByText(text.status.needs_reconnect)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: text.reconnect })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: text.disconnect })).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});
