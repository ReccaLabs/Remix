import {
  ApiError,
  LIVE_RANGES,
  type LiveRange,
  type LiveSession,
  type ScheduleLiveRequest,
} from '@remix/types/api';
import type { StatusTone } from '@remix/ui';
import { ADMIN_PATHS } from './paths';

/** Pure helpers of the admin Live classes screens (LIV-02/03). Dates are Asia/Colombo. */

export const DURATIONS = [30, 45, 60, 90, 120, 150, 180, 240, 300] as const;
export const DEFAULT_DURATION = 120;
/** "Starts in 40 min" is shown from this long before the start. */
const SOON_MINUTES = 60;

export function parseRange(value: string | string[] | undefined): LiveRange {
  const raw = Array.isArray(value) ? value[0] : value;
  return LIVE_RANGES.find((r) => r === raw) ?? 'this_week';
}

export function parsePage(value: string | string[] | undefined): number {
  const raw = Number(Array.isArray(value) ? value[0] : value);
  return Number.isInteger(raw) && raw >= 1 && raw <= 10_000 ? raw : 1;
}

export function liveHref(range: LiveRange, page = 1): string {
  const search = new URLSearchParams();
  if (range !== 'this_week') search.set('range', range);
  if (page > 1) search.set('page', String(page));
  const query = search.toString();
  return query ? `${ADMIN_PATHS.live}?${query}` : ADMIN_PATHS.live;
}

export const liveSessionHref = (id: string) => `${ADMIN_PATHS.live}/${id}`;

export type LiveStatus =
  | { key: 'live' | 'scheduled' | 'ended' | 'cancelled'; tone: StatusTone }
  | { key: 'soon'; tone: StatusTone; minutes: number }
  | { key: 'attended'; tone: StatusTone; count: number };

/** The status word and colour of one class, as the list shows it. */
export function liveStatus(
  item: Pick<LiveSession, 'state' | 'startsAt' | 'totals'>,
  now: Date,
): LiveStatus {
  if (item.state === 'cancelled') return { key: 'cancelled', tone: 'danger' };
  if (item.state === 'live') return { key: 'live', tone: 'success' };
  if (item.state === 'ended') {
    if (!item.totals) return { key: 'ended', tone: 'neutral' };
    return { key: 'attended', tone: 'neutral', count: item.totals.present };
  }
  const minutes = Math.ceil((new Date(item.startsAt).getTime() - now.getTime()) / 60_000);
  return minutes > 0 && minutes <= SOON_MINUTES
    ? { key: 'soon', tone: 'warning', minutes }
    : { key: 'scheduled', tone: 'info' };
}

export interface ScheduleForm {
  classId: string;
  date: string;
  startTime: string;
  durationMinutes: string;
  repeatWeekly: boolean;
  repeatUntil: string;
}

export function schedulePayload(form: ScheduleForm): ScheduleLiveRequest {
  return {
    classId: form.classId,
    date: form.date,
    startTime: form.startTime,
    durationMinutes: Number(form.durationMinutes),
    repeatWeekly: form.repeatWeekly,
    repeatUntil: form.repeatWeekly && form.repeatUntil ? form.repeatUntil : null,
  };
}

const FIELDS = ['classId', 'date', 'startTime', 'durationMinutes', 'repeatUntil'] as const;
export type LiveField = (typeof FIELDS)[number];

export type LiveError =
  | LiveField
  | 'overlap'
  | 'forbidden'
  | 'notFound'
  | 'rateLimited'
  | 'network'
  | 'zoomDown'
  | 'unexpected';

/** A message key under `live.errors`. The API's own wording is never shown. */
export function liveError(err: unknown): LiveError {
  if (!(err instanceof ApiError)) return 'network';
  switch (err.problem.code) {
    case 'VALIDATION_FAILED': {
      const path = err.problem.errors?.[0]?.path;
      return FIELDS.find((f) => f === path) ?? 'unexpected';
    }
    case 'CONFLICT':
      return 'overlap';
    case 'FORBIDDEN':
    case 'UNAUTHENTICATED':
      return 'forbidden';
    case 'NOT_FOUND':
      return 'notFound';
    case 'RATE_LIMITED':
      return 'rateLimited';
    case 'MEETING_PROVIDER_UNAVAILABLE':
      return 'zoomDown';
    default:
      return 'unexpected';
  }
}

export const isLiveField = (error: LiveError): error is LiveField =>
  (FIELDS as readonly string[]).includes(error);

/** Colombo wall clock of an instant, as a time input wants it. */
export function colomboTime(at: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Colombo',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(at);
}
