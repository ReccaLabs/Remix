// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { MyLiveSession } from '@remix/types/api';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import common from '../../../messages/en/common.json';
import studentLive from '../../../messages/en/studentLive.json';
import { expectNoAxeViolations } from '../../../test/axe';
import { JOIN_TRIES } from './join-class';
import { LiveBoard } from './live-board';
import { LiveRefresh } from './live-refresh';

const { router, navigate } = vi.hoisted(() => ({
  router: { refresh: vi.fn() },
  navigate: vi.fn(),
}));
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/navigate', () => ({ hardNavigate: navigate }));

const MIN = 60_000;
/** Saturday 17 October 2026, 7:02 PM in Colombo. */
const NOW = Date.parse('2026-10-17T13:32:00.000Z');
const SEVEN = Date.parse('2026-10-17T13:30:00.000Z');
const id = (n: number) => `0193f1c2-7b1d-4c3e-9a4f-${String(n).padStart(12, '0')}`;
const SECRET = 'https://meeting.mock/j/1?tk=personal-secret';

function item(over: Partial<MyLiveSession> = {}, n = 1): MyLiveSession {
  const startsAt = over.startsAt ?? new Date(SEVEN).toISOString();
  return {
    id: id(n),
    classId: id(100 + n),
    className: '2027 A/L Revision',
    teacherName: 'Kamal Jayasinghe',
    place: 'online',
    hallName: null,
    durationMinutes: 120,
    joinOpensAt: new Date(Date.parse(startsAt) - 10 * MIN).toISOString(),
    state: 'open',
    inside: null,
    month: '2026-10-01',
    cancelReason: null,
    ...over,
    startsAt,
  };
}

function board(lists: Partial<Record<'today' | 'upcoming' | 'past', MyLiveSession[]>>, now = NOW) {
  return render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ common, studentLive }}>
      <main>
        <h1>Live</h1>
        <LiveBoard
          joinName="Nimali Perera · BR-1042"
          today={lists.today ?? []}
          upcoming={lists.upcoming ?? []}
          past={lists.past ?? []}
          now={now}
        />
      </main>
    </NextIntlClientProvider>,
  );
}

const section = (name: string) => within(screen.getByRole('region', { name }));
const text = (el: HTMLElement) => el.textContent!.replace(/\s+/g, ' ');

type Answer = { status?: number; body?: unknown } | 'offline';
function api(...answers: Answer[]) {
  const calls: string[] = [];
  const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
    calls.push(`${init?.method} ${url}`);
    const answer = answers[Math.min(calls.length, answers.length) - 1]!;
    if (answer === 'offline') throw new TypeError('fetch failed');
    return new Response(JSON.stringify(answer.body), {
      status: answer.status ?? 200,
      headers: { 'content-type': 'application/json' },
    });
  });
  vi.stubGlobal('fetch', fetcher);
  return calls;
}
const ready: Answer = { body: { state: 'ready', joinUrl: SECRET } };
const preparing: Answer = { body: { state: 'preparing', retryAfterSec: 5 } };
const problem = (status: number, code: string): Answer => ({
  status,
  body: { type: 'about:blank', title: 'Secret API wording', status, code, requestId: 'r-1' },
});

const logs: unknown[][] = [];
beforeEach(() => {
  navigate.mockReset();
  router.refresh.mockReset();
  logs.length = 0;
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation((...args) => void logs.push(args));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** The link must be nowhere that outlives handing it to the browser. */
function expectLinkNowhere() {
  expect(document.documentElement.outerHTML).not.toContain('personal-secret');
  expect(window.location.href).not.toContain('personal-secret');
  expect(JSON.stringify([{ ...localStorage }, { ...sessionStorage }])).not.toContain('secret');
  expect(JSON.stringify(logs)).not.toContain('personal-secret');
  expect(document.cookie).not.toContain('personal-secret');
}

const flush = () => act(() => vi.advanceTimersByTimeAsync(0));
const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
const click = async (name: string | RegExp) => {
  fireEvent.click(screen.getByRole('button', { name }));
  await flush();
};
const openSheet = () => click('Join 2027 A/L Revision');

describe('Student Live: the list', () => {
  it('shows the live card for an open class, without asking for any link', async () => {
    const calls = api(ready);
    const { container } = board({ today: [item()] });
    const hero = section('2027 A/L Revision');
    expect(hero.getByText('Live now · 2 min in')).toBeInTheDocument();
    expect(text(screen.getByRole('region', { name: '2027 A/L Revision' }))).toMatch(
      /Kamal Jayasinghe · 7:00 ?– ?9:00 PM/,
    );
    expect(hero.getByRole('button', { name: 'Join 2027 A/L Revision' })).toBeEnabled();
    expect(screen.queryByText(/joined/)).not.toBeInTheDocument();
    // Nothing else today: no "no classes today" under the card.
    expect(screen.queryByRole('region', { name: 'Today' })).not.toBeInTheDocument();
    expect(calls).toEqual([]);
    await expectNoAxeViolations(container);
  });

  it('says only "Live now" in the first minute', () => {
    board({ today: [item()] }, SEVEN + 20_000);
    expect(screen.getByText('Live now')).toBeInTheDocument();
  });

  it('counts down on the card before the start, and says who joined when Zoom tells', () => {
    board({ today: [item({ inside: 186 })] }, SEVEN - 8 * MIN);
    expect(screen.getByText('Starts in 8 min')).toBeInTheDocument();
    expect(screen.getByText(/186 joined/)).toBeInTheDocument();
  });

  it('not open yet: a disabled button with the opening time', async () => {
    const { container } = board({ today: [item({ state: 'upcoming' })] }, SEVEN - 25 * MIN);
    const today = section('Today');
    expect(today.getByText('Starts in 25 min')).toBeInTheDocument();
    expect(today.getByRole('button', { name: /Join opens at 6:50\sPM/ })).toBeDisabled();
    await expectNoAxeViolations(container);
  });

  it('not open yet on a later day: the day, the time and no button', async () => {
    const { container } = board({
      upcoming: [item({ state: 'upcoming', startsAt: '2026-10-24T13:30:00.000Z' })],
    });
    const upcoming = section('Upcoming');
    expect(upcoming.getByText('Scheduled')).toBeInTheDocument();
    expect(upcoming.getByText(/Sat, 24 Oct|Sat 24 Oct|Sat, Oct 24/)).toBeInTheDocument();
    expect(upcoming.getByText(/Join opens at 6:50\sPM/)).toBeInTheDocument();
    expect(upcoming.queryByRole('button')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('not paid: a word, not only colour, and the way to pay the month of that class', async () => {
    const { container } = board({
      upcoming: [
        item({
          state: 'not_paid',
          place: 'hybrid',
          hallName: 'Hall B',
          month: '2026-11-01',
          startsAt: '2026-11-07T13:30:00.000Z',
        }),
      ],
    });
    const upcoming = section('Upcoming');
    expect(upcoming.getByText('Not paid')).toBeInTheDocument();
    expect(upcoming.getByText(/Hall B & Zoom/)).toBeInTheDocument();
    expect(upcoming.getByRole('link', { name: 'Pay November fee to join' })).toHaveAttribute(
      'href',
      '/app/pay',
    );
    expect(screen.queryByRole('button', { name: /Join/ })).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('cancelled with its reason, and ended', async () => {
    const { container } = board({
      today: [
        item({ state: 'cancelled', cancelReason: 'Teacher is ill' }, 1),
        item({ state: 'ended', className: 'Theory' }, 2),
      ],
      past: [
        item({ state: 'cancelled', className: 'Paper', startsAt: '2026-10-10T13:30:00.000Z' }, 3),
      ],
    });
    const today = section('Today');
    expect(today.getByText('Cancelled')).toBeInTheDocument();
    expect(today.getByText('Reason: Teacher is ill')).toBeInTheDocument();
    expect(today.getByText('Ended')).toBeInTheDocument();
    expect(today.queryByRole('button')).not.toBeInTheDocument();
    expect(section('Past classes').getByText('Cancelled')).toBeInTheDocument();
    expect(section('Past classes').queryByText(/Reason/)).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('hall class: nothing to join', async () => {
    const { container } = board({
      today: [item({ state: 'hall', place: 'hall', hallName: 'Hall A' }, 1)],
    });
    const today = section('Today');
    expect(today.getByText('In hall')).toBeInTheDocument();
    expect(today.getByText('No Zoom for this class')).toBeInTheDocument();
    expect(today.getByText(/Hall A only/)).toBeInTheDocument();
    expect(today.queryByRole('button')).not.toBeInTheDocument();
    await expectNoAxeViolations(container);
  });

  it('says so when a list is empty, and when all are', async () => {
    const first = board({ past: [item({ state: 'ended' })] });
    expect(screen.getByText('No live classes today.')).toBeInTheDocument();
    expect(screen.getByText('No upcoming classes yet.')).toBeInTheDocument();
    await expectNoAxeViolations(first.container);
    cleanup();
    const { container } = board({});
    expect(screen.getByText('No live classes yet')).toBeInTheDocument();
    await expectNoAxeViolations(container);
  });
});

describe('Student Live: joining', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('shows the name first, asks on the press only, and hands the link to the browser', async () => {
    const calls = api(ready);
    board({ today: [item()] });
    await openSheet();
    const dialog = screen.getByRole('dialog', { name: 'Join 2027 A/L Revision' });
    expect(text(dialog)).toContain('Nimali Perera · BR-1042');
    expect(within(dialog).getByText('NP')).toBeInTheDocument();
    expect(calls).toEqual([]);
    await click('Open Zoom');
    expect(calls).toEqual([`POST /api/v1/me/live/${id(1)}/join`]);
    expect(navigate).toHaveBeenCalledExactlyOnceWith(SECRET);
    expect(screen.getByRole('status')).toHaveTextContent('Opening Zoom');
    expectLinkNowhere();
  });

  it('"Join in the browser" uses the same request', async () => {
    const calls = api(ready);
    board({ today: [item()] });
    await openSheet();
    await click('Join in the browser');
    expect(calls).toHaveLength(1);
    expect(navigate).toHaveBeenCalledWith(SECRET);
    expectLinkNowhere();
  });

  it('is axe clean with the sheet open', async () => {
    api(ready);
    const { container } = board({ today: [item()] });
    await openSheet();
    vi.useRealTimers();
    await expectNoAxeViolations(container);
  });

  it('preparing: waits the seconds given, asks again, then opens', async () => {
    const calls = api(preparing, ready);
    board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    expect(screen.getByRole('status')).toHaveTextContent('getting your link ready');
    expect(screen.getByRole('button', { name: 'Open Zoom' })).toBeDisabled();
    await pass(4999);
    expect(calls).toHaveLength(1);
    await pass(1);
    expect(calls).toHaveLength(2);
    expect(navigate).toHaveBeenCalledWith(SECRET);
    expectLinkNowhere();
  });

  it('preparing for too long: stops asking and says what to do', async () => {
    const calls = api(preparing);
    board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    for (let n = 0; n < JOIN_TRIES + 3; n++) await pass(5000);
    expect(calls).toHaveLength(JOIN_TRIES);
    expect(screen.getByRole('alert')).toHaveTextContent('not ready yet');
    expect(screen.getByRole('button', { name: 'Open Zoom' })).toBeEnabled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('closing the sheet while preparing asks no more and opens nothing', async () => {
    const calls = api(preparing, ready);
    board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    await click('Close');
    await pass(20_000);
    expect(calls).toHaveLength(1);
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    [403, 'PAYMENT_REQUIRED', 'not paid'],
    [409, 'JOIN_NOT_OPEN', 'not open yet'],
    [409, 'CONFLICT', 'ended or was cancelled'],
    [404, 'NOT_FOUND', 'not available any more'],
  ])('%i %s: says so, and reads the page again on closing', async (status, code, words) => {
    api(problem(status, code));
    board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    expect(screen.queryByText('Secret API wording')).not.toBeInTheDocument();
    expect(screen.queryByRole('link', { name: 'Go to Pay' }) !== null).toBe(status === 403);
    expect(router.refresh).not.toHaveBeenCalled();
    await click('Close');
    expect(router.refresh).toHaveBeenCalledOnce();
    expect(navigate).not.toHaveBeenCalled();
  });

  it.each([
    ['Zoom not available', problem(503, 'MEETING_PROVIDER_UNAVAILABLE'), 'Zoom is not available'],
    ['too many tries', problem(429, 'RATE_LIMITED'), 'too many times'],
    ['no connection', 'offline' as const, "couldn't reach ReMix"],
  ])('%s: says so and lets the student try again', async (_, answer, words) => {
    const calls = api(answer, ready);
    const { container } = board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    expect(screen.getByRole('alert')).toHaveTextContent(words);
    vi.useRealTimers();
    await expectNoAxeViolations(container);
    vi.useFakeTimers();
    await click('Open Zoom');
    expect(calls).toHaveLength(2);
    expect(navigate).toHaveBeenCalledWith(SECRET);
  });

  it('a session that ended goes to the login page', async () => {
    api(problem(401, 'UNAUTHENTICATED'));
    board({ today: [item()] });
    await openSheet();
    await click('Open Zoom');
    expect(navigate).toHaveBeenCalledWith('/login');
  });
});

describe('Student Live: reading the page again', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  it('refreshes when something is due, and when the student comes back', async () => {
    const view = render(<LiveRefresh afterMs={5000} stamp={1} />);
    await pass(4999);
    expect(router.refresh).not.toHaveBeenCalled();
    await pass(1);
    expect(router.refresh).toHaveBeenCalledTimes(1);
    // The same wait again, from a newer page.
    view.rerender(<LiveRefresh afterMs={5000} stamp={2} />);
    await pass(5000);
    expect(router.refresh).toHaveBeenCalledTimes(2);
    fireEvent(document, new Event('visibilitychange'));
    expect(router.refresh).toHaveBeenCalledTimes(3);
  });
});
