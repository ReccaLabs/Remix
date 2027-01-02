import { ApiError, type MyLiveSession } from '@remix/types/api';

/**
 * Pure helpers of the student's Live tab (LIV-04/05). The API says what a student may do
 * (`state`); nothing here decides access. Times are only for words and for when to ask again.
 */

/** "Starts in 40 min" is shown from this long before the start. */
export const SOON_MINUTES = 60;

const MINUTE = 60_000;

export const startMs = (item: Pick<MyLiveSession, 'startsAt'>): number =>
  new Date(item.startsAt).getTime();

export const endMs = (item: Pick<MyLiveSession, 'startsAt' | 'durationMinutes'>): number =>
  startMs(item) + item.durationMinutes * MINUTE;

/** Whole minutes until the start, or null when it is not within the hour. */
export function startsInMinutes(item: Pick<MyLiveSession, 'startsAt'>, now: number): number | null {
  const minutes = Math.ceil((startMs(item) - now) / MINUTE);
  return minutes > 0 && minutes <= SOON_MINUTES ? minutes : null;
}

/** Minutes since the start by the clock, or null before it. */
export function minutesIn(item: Pick<MyLiveSession, 'startsAt'>, now: number): number | null {
  const gone = now - startMs(item);
  return gone >= 0 ? Math.floor(gone / MINUTE) : null;
}

/**
 * How long until the page of today's classes would say something else, by the server's clock:
 * joining opens, the class starts or ends, or a "in N min" word moves. Null: nothing to wait for.
 */
export function nextRefreshMs(today: readonly MyLiveSession[], now: number): number | null {
  const waits: number[] = [];
  for (const item of today) {
    if (item.state === 'cancelled' || item.state === 'ended') continue;
    const start = startMs(item);
    const marks = [
      new Date(item.joinOpensAt).getTime(),
      start - SOON_MINUTES * MINUTE,
      start,
      endMs(item),
    ];
    // A second late, so that the server's clock has passed the mark too.
    for (const mark of marks) if (mark > now) waits.push(mark - now + 1000);
    const counting = startsInMinutes(item, now) !== null || (item.state === 'open' && start <= now);
    if (counting) waits.push(MINUTE);
  }
  return waits.length > 0 ? Math.min(...waits) : null;
}

/** A message key under `studentLive.errors`. The API's own wording is never shown. */
export type JoinError =
  | 'stillPreparing'
  | 'notPaid'
  | 'notOpen'
  | 'over'
  | 'gone'
  | 'zoomDown'
  | 'tooMany'
  | 'network'
  | 'unexpected';

export function joinError(err: unknown): JoinError {
  if (!(err instanceof ApiError)) return 'network';
  switch (err.problem.code) {
    case 'PAYMENT_REQUIRED':
      return 'notPaid';
    case 'JOIN_NOT_OPEN':
      return 'notOpen';
    case 'CONFLICT':
      return 'over';
    case 'NOT_FOUND':
      return 'gone';
    case 'MEETING_PROVIDER_UNAVAILABLE':
      return 'zoomDown';
    case 'RATE_LIMITED':
      return 'tooMany';
    default:
      return 'unexpected';
  }
}

/** The page behind the dialog is out of date after these. */
export const isStale = (error: JoinError): boolean =>
  error === 'notPaid' || error === 'notOpen' || error === 'over' || error === 'gone';
