import {
  monthSchema,
  type LessonProgress,
  type MyClassLessonsResponse,
  type MyLessonSummary,
} from '@remix/types/api';
import { PORTAL_PATHS } from './paths';

/** Pure helpers of the student's class page and lesson player (LES-06…09). */

// ---- addresses ------------------------------------------------------------------------------

/** `/app/classes/<id>?month=2026-10`. The API's months are first days (`2026-10-01`). */
export const classHref = (classId: string, month?: string): string =>
  `${PORTAL_PATHS.classes}/${classId}${month ? `?month=${month.slice(0, 7)}` : ''}`;

/**
 * Open this with a plain `<a>`, never `next/link`. The video player's address is in the content
 * security policy of lesson pages only, and moving with `next/link` keeps the policy of the page
 * before.
 */
export const lessonHref = (id: string): string => `${PORTAL_PATHS.lessons}/${id}`;

/** The month in the address, or undefined when it is missing or not a month. */
export function monthParam(raw: string | string[] | undefined): string | undefined {
  const text = Array.isArray(raw) ? raw[0] : raw;
  const month = monthSchema.safeParse(`${text ?? ''}-01`);
  return month.success ? month.data : undefined;
}

/** Built from the stored 11-character id, never from something a person typed. */
export function youtubeEmbedUrl(id: string): string {
  const url = new URL(`https://www.youtube-nocookie.com/embed/${encodeURIComponent(id)}`);
  url.search = new URLSearchParams({ autoplay: '1', playsinline: '1', rel: '0' }).toString();
  return url.toString();
}

/** The signed player address, starting at `from`. The token covers the video, not these options. */
export function playerUrl(signed: string, from: number): string {
  const url = new URL(signed);
  url.searchParams.set('autoplay', 'false');
  url.searchParams.set('playsinline', 'true');
  if (from > 0) url.searchParams.set('t', String(Math.floor(from)));
  return url.toString();
}

/** The API never gives a pass for longer (ADR 0010 §4). */
const PASS_MAX_MS = 2 * 3600 * 1000;

/**
 * How long a pass still works, by this device's clock. Many phones have a wrong clock: a time that
 * cannot be right counts as a full pass, so that a wrong clock never asks for passes in a loop.
 */
export function passLifetimeMs(expiresAt: string, now: number): number {
  const left = new Date(expiresAt).getTime() - now;
  return left > 0 && left <= PASS_MAX_MS ? left : PASS_MAX_MS;
}

// ---- progress -------------------------------------------------------------------------------

const START_SEC = 5;
const END_SEC = 15;

/** Where to start: the last position, or the beginning after finishing or barely starting. */
export function resumeFrom(progress: LessonProgress | null, durationSec: number | null): number {
  if (!progress || progress.completedAt || progress.positionSec < START_SEC) return 0;
  if (durationSec && progress.positionSec > durationSec - END_SEC) return 0;
  return progress.positionSec;
}

export type LessonState = 'locked' | 'new' | 'started' | 'done';

export function lessonState(item: Pick<MyLessonSummary, 'locked' | 'progress'>): LessonState {
  if (item.locked) return 'locked';
  if (!item.progress) return 'new';
  return item.progress.completedAt ? 'done' : 'started';
}

/** Whole minutes, at least 1: a 20-second clip is not "0 min". */
export const minutes = (seconds: number): number => Math.max(1, Math.round(seconds / 60));

/** 0–100 for the progress bar; null when the length is not known. */
export function watchedPercent(positionSec: number, durationSec: number | null): number | null {
  if (!durationSec) return null;
  return Math.min(100, Math.round((positionSec / durationSec) * 100));
}

// ---- class page -----------------------------------------------------------------------------

export interface TuteRow {
  lessonId: string;
  title: string;
  /** Null while the month is locked. */
  file: { name: string; sizeBytes: number } | null;
  /** A lesson that is only a PDF has its own page with the teacher's notes. */
  own: boolean;
}

/** Videos on one list; PDF lessons and the PDFs attached to videos on the other. */
export function splitLessons(items: MyClassLessonsResponse['items']): {
  videos: MyLessonSummary[];
  tutes: TuteRow[];
} {
  const videos = items.filter((item) => item.source !== 'pdf');
  const tutes = items
    .filter((item) => item.source === 'pdf' || item.tute)
    .map((item) => ({
      lessonId: item.id,
      title: item.title,
      file: item.tute,
      own: item.source === 'pdf',
    }));
  return { videos, tutes };
}
