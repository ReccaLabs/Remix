'use client';

import type { LessonProgress, SaveProgressRequest } from '@remix/types/api';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createBrowserApi } from '@/lib/browser-api';

/** Seconds of video between two reports. A closed tab loses at most this much. */
const EVERY_SEC = 15;

interface Reporter {
  done: boolean;
  /** "Mark as done" and its undo. Throws when it could not be saved. */
  markDone: (done: boolean) => Promise<void>;
  /** The player's position. Reports quietly: a failed one is repaired by the next. */
  report: (positionSec: number, opts?: { now?: boolean }) => void;
  finished: (positionSec: number) => void;
}
const Context = createContext<Reporter | null>(null);

export function useLessonProgress(): Reporter {
  const value = useContext(Context);
  if (!value) throw new Error('useLessonProgress needs <LessonProgressProvider>');
  return value;
}

/** LES-09 — one place that saves how far the student is, shared by the player and "Mark as done". */
export function LessonProgressProvider({
  lessonId,
  progress,
  children,
}: {
  lessonId: string;
  progress: LessonProgress | null;
  children: ReactNode;
}) {
  const [done, setDone] = useState(Boolean(progress?.completedAt));
  const position = useRef(0);
  const sent = useRef<number | null>(null);
  const busy = useRef<Promise<void> | null>(null);
  const waiting = useRef<SaveProgressRequest | null>(null);

  const save = useCallback(
    (body: SaveProgressRequest) =>
      // keepalive: the last report must survive the page that sends it.
      createBrowserApi((input, init) => fetch(input, { ...init, keepalive: true })).api.call(
        'saveLessonProgress',
        body,
        { params: { id: lessonId } },
      ),
    [lessonId],
  );

  /** One request at a time, so an older position never arrives after a newer one. */
  const quietly = useCallback(
    (body: SaveProgressRequest) => {
      if (body.positionSec !== undefined) sent.current = body.positionSec;
      if (busy.current) {
        waiting.current = { ...waiting.current, ...body };
        return;
      }
      const run = async () => {
        let next: SaveProgressRequest | null = body;
        while (next) {
          await save(next).catch(() => undefined);
          next = waiting.current;
          waiting.current = null;
        }
        busy.current = null;
      };
      busy.current = run();
    },
    [save],
  );

  const report = useCallback(
    (positionSec: number, { now = false } = {}) => {
      const at = Math.floor(positionSec);
      position.current = at;
      const last = sent.current;
      if (last === null || (now ? at !== last : Math.abs(at - last) >= EVERY_SEC))
        quietly({ positionSec: at });
    },
    [quietly],
  );

  const finished = useCallback(
    (positionSec: number) => {
      position.current = Math.floor(positionSec);
      setDone(true);
      quietly({ positionSec: position.current, done: true });
    },
    [quietly],
  );

  const markDone = useCallback(
    async (next: boolean) => {
      setDone(next);
      try {
        // After the reports on their way: a finished video must not undo the student's undo.
        await busy.current;
        await save({ done: next });
      } catch (error) {
        setDone(!next);
        throw error;
      }
    },
    [save],
  );

  useEffect(() => {
    // The only event phones send reliably when a tab or the browser is closed.
    const hidden = () => {
      if (document.visibilityState !== 'hidden') return;
      if (sent.current === null || sent.current === position.current) return;
      sent.current = position.current;
      void save({ positionSec: position.current }).catch(() => undefined);
    };
    document.addEventListener('visibilitychange', hidden);
    return () => document.removeEventListener('visibilitychange', hidden);
  }, [save]);

  const value = useMemo(
    () => ({ done, markDone, report, finished }),
    [done, markDone, report, finished],
  );
  return <Context value={value}>{children}</Context>;
}
