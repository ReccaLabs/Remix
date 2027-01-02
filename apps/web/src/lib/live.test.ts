import { describe, expect, it } from 'vitest';
import { ApiError, type Problem } from '@remix/types/api';
import { liveError, liveHref, liveStatus, parsePage, parseRange, schedulePayload } from './live';

const problem = (code: string, status: number, path?: string) =>
  new ApiError({
    type: 'about:blank',
    title: code,
    status,
    code,
    requestId: 'r',
    ...(path ? { errors: [{ path, message: 'server words' }] } : {}),
  } as Problem);

describe('live class helpers', () => {
  it('reads the range and page from the address, and ignores nonsense', () => {
    expect(parseRange('past')).toBe('past');
    expect(parseRange(['next_week', 'past'])).toBe('next_week');
    expect(parseRange('everything')).toBe('this_week');
    expect(parsePage('3')).toBe(3);
    expect(parsePage('-1')).toBe(1);
    expect(liveHref('this_week')).toBe('/admin/live');
    expect(liveHref('past', 2)).toBe('/admin/live?range=past&page=2');
  });

  it('says when a class is about to start', () => {
    const now = new Date('2026-10-15T04:30:00Z');
    const item = { state: 'scheduled' as const, totals: null };
    expect(liveStatus({ ...item, startsAt: '2026-10-15T05:10:00Z' }, now)).toMatchObject({
      key: 'soon',
      minutes: 40,
    });
    expect(liveStatus({ ...item, startsAt: '2026-10-15T07:00:00Z' }, now).key).toBe('scheduled');
    expect(
      liveStatus({ state: 'cancelled', totals: null, startsAt: '2026-10-15T05:00:00Z' }, now).tone,
    ).toBe('danger');
  });

  it('sends an end date only for a weekly class', () => {
    const form = {
      classId: 'c',
      date: '2026-10-17',
      startTime: '08:00',
      durationMinutes: '120',
      repeatWeekly: false,
      repeatUntil: '2026-11-01',
    };
    expect(schedulePayload(form)).toMatchObject({ durationMinutes: 120, repeatUntil: null });
    expect(schedulePayload({ ...form, repeatWeekly: true }).repeatUntil).toBe('2026-11-01');
    expect(
      schedulePayload({ ...form, repeatWeekly: true, repeatUntil: '' }).repeatUntil,
    ).toBeNull();
  });

  it('turns API refusals into our own message keys', () => {
    expect(liveError(problem('VALIDATION_FAILED', 400, 'startTime'))).toBe('startTime');
    expect(liveError(problem('CONFLICT', 409))).toBe('overlap');
    expect(liveError(problem('MEETING_PROVIDER_UNAVAILABLE', 503))).toBe('zoomDown');
    expect(liveError(new TypeError('fetch failed'))).toBe('network');
  });
});
