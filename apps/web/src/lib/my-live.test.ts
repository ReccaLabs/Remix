import { ApiError, type MyLiveSession } from '@remix/types/api';
import { describe, expect, it } from 'vitest';
import { isStale, joinError, minutesIn, nextRefreshMs, startsInMinutes } from './my-live';

const MIN = 60_000;
const START = Date.parse('2026-10-15T13:30:00.000Z');
const item = (over: Partial<MyLiveSession> = {}): MyLiveSession => ({
  id: '0193f1c2-7b1d-4c3e-9a4f-000000000001',
  classId: '0193f1c2-7b1d-4c3e-9a4f-000000000002',
  className: 'Physics',
  teacherName: null,
  place: 'online',
  hallName: null,
  startsAt: new Date(START).toISOString(),
  durationMinutes: 120,
  joinOpensAt: new Date(START - 10 * MIN).toISOString(),
  state: 'upcoming',
  inside: null,
  month: '2026-10-01',
  cancelReason: null,
  ...over,
});

describe('my live', () => {
  it('counts down only within the hour, and up after the start', () => {
    expect(startsInMinutes(item(), START - 61 * MIN)).toBeNull();
    expect(startsInMinutes(item(), START - 25 * MIN)).toBe(25);
    expect(startsInMinutes(item(), START)).toBeNull();
    expect(minutesIn(item(), START - 1)).toBeNull();
    expect(minutesIn(item(), START + 2 * MIN + 5000)).toBe(2);
  });

  it('waits for the next thing that changes, a second late', () => {
    // Three hours before: the "in N min" word appears at one hour.
    expect(nextRefreshMs([item()], START - 180 * MIN)).toBe(120 * MIN + 1000);
    // Counting down: every minute, or sooner when joining opens.
    expect(nextRefreshMs([item()], START - 30 * MIN)).toBe(MIN);
    expect(nextRefreshMs([item()], START - 10 * MIN - 5000)).toBe(6000);
    expect(nextRefreshMs([item({ state: 'open' })], START + MIN)).toBe(MIN);
    expect(
      nextRefreshMs([item({ state: 'ended' }), item({ state: 'cancelled' })], START),
    ).toBeNull();
    expect(nextRefreshMs([], START)).toBeNull();
  });

  it('turns every refusal of the API into its own message', () => {
    const problem = (code: string, status: number) =>
      new ApiError({ type: 'about:blank', title: code, status, code, requestId: 'r' } as never);
    expect(joinError(problem('PAYMENT_REQUIRED', 403))).toBe('notPaid');
    expect(joinError(problem('JOIN_NOT_OPEN', 409))).toBe('notOpen');
    expect(joinError(problem('CONFLICT', 409))).toBe('over');
    expect(joinError(problem('NOT_FOUND', 404))).toBe('gone');
    expect(joinError(problem('MEETING_PROVIDER_UNAVAILABLE', 503))).toBe('zoomDown');
    expect(joinError(problem('RATE_LIMITED', 429))).toBe('tooMany');
    expect(joinError(problem('INTERNAL', 500))).toBe('unexpected');
    expect(joinError(new TypeError('fetch failed'))).toBe('network');
    expect(isStale('notPaid')).toBe(true);
    expect(isStale('zoomDown')).toBe(false);
  });
});
