// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { LessonProgress } from '@remix/types/api';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import learn from '../../../messages/en/learn.json';
import { expectNoAxeViolations } from '../../../test/axe';
import { DoneButton } from './done-button';
import { LessonProgressProvider } from './lesson-progress';
import { MonthTabs } from './month-tabs';
import { TuteDownload } from './tute-download';
import { VideoPlayer } from './video-player';
import { YoutubePlayer } from './youtube-player';

const ID = '0193f1c2-7b1d-7c3e-9a4f-000000000001';
const ORIGIN = 'https://player.test';
const MARK = 'BR-1042 · 077 xxx 4521';
const HOUR = 3_600_000;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': status >= 400 ? 'application/problem+json' : 'application/json' },
  });
const problem = (status: number, code: string) =>
  json({ type: 'about:blank', title: 'No', status, code, requestId: 'r' }, status);
const pass = (expiresAt = new Date(Date.now() + HOUR).toISOString()) =>
  json({ url: `${ORIGIN}/embed/1/v?token=secret&expires=9`, expiresAt, watermark: MARK });

type Answer = (body: Record<string, unknown>) => Response | Promise<Response>;
let answers: { playback: Answer; progress: Answer; tute: Answer };
let saved: Record<string, unknown>[];
let asked: number;

beforeEach(() => {
  saved = [];
  asked = 0;
  answers = {
    playback: () => pass(),
    progress: () => json({ positionSec: 0, furthestSec: 0, completedAt: null }),
    tute: () => json({ state: 'ready', url: 'https://files.test/copy.pdf' }),
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      const body = init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : {};
      if (url.endsWith('/playback')) {
        asked += 1;
        return answers.playback(body);
      }
      if (url.endsWith('/progress')) {
        saved.push(body);
        return answers.progress(body);
      }
      return answers.tute(body);
    }),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const wrap = (ui: ReactNode, progress: LessonProgress | null = null) =>
  render(
    <NextIntlClientProvider locale="en" timeZone="Asia/Colombo" messages={{ learn }}>
      <LessonProgressProvider lessonId={ID} progress={progress}>
        {ui}
        <DoneButton />
      </LessonProgressProvider>
    </NextIntlClientProvider>,
  );
const at = (positionSec: number): LessonProgress => ({ positionSec, furthestSec: positionSec, completedAt: null });
const video = (progress: LessonProgress | null = null) =>
  wrap(<VideoPlayer lessonId={ID} title="Waves" durationSec={3130} progress={progress} />, progress);

async function frame() {
  return screen.findByTitle<HTMLIFrameElement>('Waves');
}
async function say(event: string, value?: unknown) {
  const { contentWindow } = await frame();
  act(() => {
    window.dispatchEvent(
      new MessageEvent('message', {
        data: JSON.stringify({ context: 'player.js', event, value }),
        origin: ORIGIN,
        source: contentWindow,
      }),
    );
  });
}

describe('protected video (LES-06)', () => {
  it('asks for a pass, resumes, shows the watermark and gives the iframe no full screen; axe clean', async () => {
    const { container } = video(at(1084));
    expect(screen.getByRole('status')).toHaveTextContent('Loading the video');
    const player = await frame();
    const src = new URL(player.src);
    expect(src.origin).toBe(ORIGIN);
    expect(src.searchParams.get('token')).toBe('secret');
    expect(src.searchParams.get('t')).toBe('1084');
    expect(screen.getByTestId('watermark')).toHaveTextContent(MARK);
    expect(screen.getByTestId('watermark')).toHaveClass('pointer-events-none', 'video-watermark');
    expect(player).not.toHaveAttribute('allowfullscreen');
    expect(player.getAttribute('allow')).toContain("fullscreen 'none'");
    expect(player.getAttribute('allow')).toContain("picture-in-picture 'none'");
    // axe cannot look inside a frame that never loads here.
    player.remove();
    await expectNoAxeViolations(container);
  });

  it('full screen takes the watermark along, also without a full screen API (iPhone)', async () => {
    video();
    await frame();
    const stage = screen.getByTestId('stage');
    await userEvent.click(screen.getByRole('button', { name: 'Full screen' }));
    expect(stage).toHaveClass('fixed', 'inset-0');
    expect(stage).toContainElement(screen.getByTestId('watermark'));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(stage).not.toHaveClass('fixed');
  });

  it('moves the watermark', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    video();
    await frame();
    const mark = screen.getByTestId('watermark');
    const before = mark.style.left;
    act(() => void vi.advanceTimersByTime(5000));
    expect(mark.style.left).not.toBe(before);
  });

  it('a locked month offers Pay, a missing lesson offers nothing, a lost connection offers again', async () => {
    answers.playback = () => problem(403, 'PAYMENT_REQUIRED');
    video();
    expect(await screen.findByRole('alert')).toHaveTextContent('not paid any more');
    expect(screen.getByRole('link', { name: 'Go to Pay' })).toHaveAttribute('href', '/app/pay');
    expect(screen.queryByTitle('Waves')).toBeNull();
    cleanup();

    answers.playback = () => problem(404, 'NOT_FOUND');
    video();
    expect(await screen.findByRole('alert')).toHaveTextContent('not available');
    expect(screen.queryByRole('button', { name: 'Load again' })).toBeNull();
    cleanup();

    answers.playback = () => Promise.reject(new TypeError('offline'));
    video();
    await screen.findByRole('alert');
    answers.playback = () => pass();
    await userEvent.click(screen.getByRole('button', { name: 'Load again' }));
    expect(await frame()).toBeInTheDocument();
  });

  it('a phone with a wrong clock does not ask for passes in a loop', async () => {
    answers.playback = () => pass(new Date(Date.now() - 5 * HOUR).toISOString());
    video();
    await frame();
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(asked).toBe(1);
  });

  it('renews a pass that ran out while paused, and goes on at the same place', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    video();
    await say('play');
    await say('timeupdate', { seconds: 700 });
    await say('pause');
    act(() => void vi.advanceTimersByTime(HOUR + 1000));
    await waitFor(() => expect(asked).toBe(2));
    expect(new URL((await frame()).src).searchParams.get('t')).toBe('700');
  });

  it('lets a playing video finish its pass, then renews on pause', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    video();
    await say('play');
    act(() => void vi.advanceTimersByTime(HOUR + 1000));
    expect(asked).toBe(1);
    await say('pause');
    await waitFor(() => expect(asked).toBe(2));
  });
});

describe('progress (LES-09)', () => {
  it('saves at play, every 15 seconds and at pause, not at every tick', async () => {
    video(at(100));
    await say('timeupdate', { seconds: 100 });
    expect(saved).toEqual([]); // not playing yet: opening the page is not watching
    await say('play');
    for (const seconds of [101, 105, 114.9]) await say('timeupdate', { seconds });
    await waitFor(() => expect(saved).toEqual([{ positionSec: 100 }]));
    await say('timeupdate', { seconds: 115.2 });
    await waitFor(() => expect(saved.at(-1)).toEqual({ positionSec: 115 }));
    await say('timeupdate', { seconds: 118 });
    await say('pause');
    await waitFor(() => expect(saved.at(-1)).toEqual({ positionSec: 118 }));
    expect(saved).toHaveLength(3);
  });

  it('marks as done at the end', async () => {
    video();
    await say('play');
    await say('timeupdate', { seconds: 3130 });
    await say('ended');
    expect(screen.getByRole('button', { name: 'Done' })).toHaveAttribute('aria-pressed', 'true');
    await waitFor(() => expect(saved.at(-1)).toEqual({ positionSec: 3130, done: true }));
  });

  it("an undo right after the end is the last word, however slow the network is", async () => {
    const held: (() => void)[] = [];
    answers.progress = () =>
      new Promise((resolve) => {
        held.push(() => resolve(json({ positionSec: 0, furthestSec: 0, completedAt: null })));
      });
    video();
    await say('play');
    await say('timeupdate', { seconds: 3130 });
    await say('ended');
    fireEvent.click(screen.getByRole('button', { name: 'Done' }));
    for (let i = 0; i < 3; i++) {
      await waitFor(() => expect(held.length).toBeGreaterThan(i));
      held[i]!();
    }
    await waitFor(() => expect(saved).toHaveLength(3));
    expect(saved[1]).toMatchObject({ done: true });
    expect(saved[2]).toEqual({ done: false });
  });

  it('"Mark as done" and its undo are saved; a failure says so and goes back', async () => {
    wrap(null);
    await userEvent.click(screen.getByRole('button', { name: 'Mark as done' }));
    expect(saved).toEqual([{ done: true }]);
    await userEvent.click(await screen.findByRole('button', { name: 'Done' }));
    expect(saved.at(-1)).toEqual({ done: false });
    answers.progress = () => problem(500, 'INTERNAL');
    await userEvent.click(await screen.findByRole('button', { name: 'Mark as done' }));
    expect(await screen.findByRole('alert')).toHaveTextContent("couldn't save");
    expect(screen.getByRole('button', { name: 'Mark as done' })).toHaveAttribute('aria-pressed', 'false');
  });
});

describe('YouTube preview (LES-07)', () => {
  it('loads nothing from YouTube before play; then counts a view', async () => {
    const { container } = wrap(<YoutubePlayer videoId="dQw4w9WgXcQ" title="Intro" />);
    expect(container.innerHTML).not.toMatch(/youtube-nocookie|ytimg|youtube\.com/);
    expect(container.querySelector('iframe')).toBeNull();
    await expectNoAxeViolations(container);
    await userEvent.click(screen.getByRole('button', { name: /Play video/ }));
    expect(screen.getByTitle<HTMLIFrameElement>('Intro').src).toMatch(
      /^https:\/\/www\.youtube-nocookie\.com\/embed\/dQw4w9WgXcQ\?/,
    );
    await waitFor(() => expect(saved).toEqual([{ positionSec: 0 }]));
  });
});

describe('tute download (LES-04/10)', () => {
  const tute = <TuteDownload lessonId={ID} name="Tute 07.pdf" size="PDF · 2.4 MB" />;
  it('waits while the copy is made, then asks again', async () => {
    let n = 0;
    answers.tute = () => (n++ === 0 ? json({ state: 'preparing', retryAfterSec: 1 }) : problem(404, 'NOT_FOUND'));
    const { container } = wrap(tute);
    await userEvent.click(screen.getByRole('button', { name: /Tute 07/ }));
    expect(screen.getByRole('button', { name: /Tute 07/ })).toHaveAttribute('aria-busy', 'true');
    await expectNoAxeViolations(container);
    expect(await screen.findByRole('alert', undefined, { timeout: 4000 })).toHaveTextContent('not available any more');
    expect(n).toBe(2);
  });
  it('says when the month is locked', async () => {
    answers.tute = () => problem(403, 'PAYMENT_REQUIRED');
    wrap(tute);
    await userEvent.click(screen.getByRole('button', { name: /Tute 07/ }));
    expect(await screen.findByRole('link', { name: 'Go to Pay' })).toHaveAttribute('href', '/app/pay');
  });
});

it('month tabs are links that say which month is open and which is not paid', async () => {
  const { container } = render(
    <MonthTabs
      label="Months"
      tabs={[
        { href: '/a', label: 'Sep 2026', lockedLabel: null, current: true },
        { href: '/b', label: 'Oct 2026', lockedLabel: 'Oct 2026, not paid', current: false },
      ]}
    />,
  );
  expect(screen.getByRole('link', { name: 'Sep 2026' })).toHaveAttribute('aria-current', 'page');
  expect(screen.getByRole('link', { name: 'Oct 2026, not paid' })).toHaveAttribute('href', '/b');
  await expectNoAxeViolations(container);
});
