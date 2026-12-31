'use client';

import { ApiError, type LessonPlayback, type LessonProgress } from '@remix/types/api';
import { Button, buttonClass, cn } from '@remix/ui';
import { Maximize, Minimize, RotateCw } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useCallback, useEffect, useRef, useState } from 'react';
import { createBrowserApi } from '@/lib/browser-api';
import { passLifetimeMs, playerUrl, resumeFrom } from '@/lib/learn';
import { PORTAL_PATHS } from '@/lib/paths';
import { listenToPlayer } from '@/lib/player-bridge';
import { useLessonProgress } from './lesson-progress';
import { Watermark } from './watermark';

/** After this long without a word from the player, offer to load it again. */
const SLOW_MS = 20_000;

type Problem = 'network' | 'locked' | 'gone' | 'player';
type State =
  | { kind: 'loading' }
  | { kind: 'ready'; pass: LessonPlayback; src: string; endsAt: number }
  | { kind: 'failed'; problem: Problem };

function problemOf(error: unknown): Problem {
  if (!(error instanceof ApiError)) return 'network';
  if (error.problem.code === 'PAYMENT_REQUIRED') return 'locked';
  return error.status === 404 || error.status === 401 ? 'gone' : 'network';
}

/**
 * LES-06 — the protected video. The page asks for a short pass each time (never in the HTML), and
 * for a new one when it has run out, which checks again that the student may watch.
 *
 * Full screen is ours, not the player's: the player's own button would show the video without the
 * watermark on top, so the iframe gets no permission for it.
 */
export function VideoPlayer({
  lessonId,
  title,
  durationSec,
  progress,
}: {
  lessonId: string;
  title: string;
  durationSec: number | null;
  progress: LessonProgress | null;
}) {
  const t = useTranslations('learn.player');
  const { report, finished } = useLessonProgress();
  const [state, setState] = useState<State>({ kind: 'loading' });
  const [slow, setSlow] = useState(false);
  const frame = useRef<HTMLIFrameElement>(null);
  const position = useRef(resumeFrom(progress, durationSec));
  const loads = useRef(0);

  const askForPass = useCallback(async () => {
    const mine = (loads.current += 1);
    let next: State;
    try {
      const pass = await createBrowserApi().api.call('myLessonPlayback', { params: { id: lessonId } });
      const now = Date.now();
      next = {
        kind: 'ready',
        pass,
        src: playerUrl(pass.url, position.current),
        endsAt: now + passLifetimeMs(pass.expiresAt, now),
      };
    } catch (error) {
      next = { kind: 'failed', problem: problemOf(error) };
    }
    if (mine === loads.current) setState(next);
  }, [lessonId]);

  const load = useCallback(() => {
    setState({ kind: 'loading' });
    setSlow(false);
    void askForPass();
  }, [askForPass]);

  useEffect(() => {
    void askForPass();
    return () => {
      loads.current += 1;
    };
  }, [askForPass]);

  useEffect(() => {
    const element = frame.current;
    if (state.kind !== 'ready' || !element) return;
    let playing = false;
    const expired = () => Date.now() >= state.endsAt;
    const slowTimer = setTimeout(() => setSlow(true), SLOW_MS);
    // Paused when the pass runs out: get the next one now, before the student presses play.
    const renewTimer = setTimeout(
      () => {
        if (!playing) load();
      },
      Math.max(0, state.endsAt - Date.now()),
    );
    const stop = listenToPlayer(element, (event) => {
      clearTimeout(slowTimer);
      setSlow(false);
      if (event.name === 'timeupdate') {
        position.current = event.seconds;
        if (playing) report(event.seconds);
      } else if (event.name === 'play') {
        playing = true;
        report(position.current);
      } else if (event.name === 'pause') {
        playing = false;
        report(position.current, { now: true });
        if (expired()) load();
      } else if (event.name === 'ended') {
        playing = false;
        finished(position.current);
        position.current = 0;
      } else if (event.name === 'error') {
        playing = false;
        if (expired()) load();
        else setState({ kind: 'failed', problem: 'player' });
      }
    });
    return () => {
      clearTimeout(slowTimer);
      clearTimeout(renewTimer);
      stop();
    };
  }, [state, load, report, finished]);

  return (
    <div className="flex flex-col gap-2">
      <Stage>
        {state.kind === 'ready' ? (
          <>
            <iframe
              ref={frame}
              key={state.src}
              src={state.src}
              title={title}
              className="absolute inset-0 size-full border-0"
              allow="autoplay; encrypted-media; picture-in-picture 'none'; fullscreen 'none'"
              referrerPolicy="strict-origin-when-cross-origin"
            />
            <Watermark text={state.pass.watermark} />
          </>
        ) : (
          <div className="absolute inset-0 flex flex-col items-center justify-center gap-3 px-4 text-center">
            {state.kind === 'loading' ? (
              <p role="status" className="text-night-muted m-0 text-sm">
                {t('loading')}
              </p>
            ) : (
              <>
                <p role="alert" className="m-0 text-sm text-white">
                  {t(`problem.${state.problem}`)}
                </p>
                {state.problem === 'locked' ? (
                  <a href={PORTAL_PATHS.pay} className={buttonClass({ size: 'lg' })}>
                    {t('pay')}
                  </a>
                ) : state.problem === 'gone' ? null : (
                  <Button size="lg" onClick={load}>
                    <RotateCw aria-hidden size={18} />
                    {t('retry')}
                  </Button>
                )}
              </>
            )}
          </div>
        )}
      </Stage>
      {slow && state.kind === 'ready' ? (
        <div role="status" className="text-muted flex flex-wrap items-center gap-x-3 text-sm">
          {t('slow')}
          <Button variant="ghost" size="lg" onClick={load}>
            {t('retry')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** The dark 16:9 box, and its full-screen mode: everything inside grows together. */
function Stage({ children }: { children: React.ReactNode }) {
  const t = useTranslations('learn.player');
  const box = useRef<HTMLDivElement>(null);
  const [full, setFull] = useState(false);

  useEffect(() => {
    const changed = () => setFull(document.fullscreenElement === box.current && box.current !== null);
    const escape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setFull(false);
    };
    document.addEventListener('fullscreenchange', changed);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('fullscreenchange', changed);
      document.removeEventListener('keydown', escape);
    };
  }, []);

  async function toggle() {
    if (full) {
      if (document.fullscreenElement) await document.exitFullscreen().catch(() => undefined);
      setFull(false);
      return;
    }
    // iPhones have no full screen for page elements: fill the page instead.
    setFull(true);
    try {
      await box.current?.requestFullscreen?.();
      const { orientation } = window.screen as { orientation?: { lock?: (to: string) => Promise<void> } };
      await orientation?.lock?.('landscape');
    } catch {
      /* The page-filling view stays, or the phone keeps its orientation. */
    }
  }
  const Icon = full ? Minimize : Maximize;
  return (
    <div
      ref={box}
      data-testid="stage"
      className={cn(
        'bg-night overflow-hidden',
        full ? 'fixed inset-0 z-50' : 'relative aspect-video w-full lg:rounded-xl',
      )}
    >
      {children}
      <button
        type="button"
        onClick={() => void toggle()}
        aria-label={full ? t('exitFull') : t('full')}
        className="bg-night/70 hover:bg-night absolute right-2 top-2 z-20 flex size-11 items-center justify-center rounded-md text-white"
      >
        <Icon aria-hidden size={20} />
      </button>
    </div>
  );
}
