import { describe, expect, it } from 'vitest';
import { AppException } from '../../common/errors/app-exception';
import {
  addDays,
  assertSchedule,
  isoWeekday,
  mondayOf,
  monthOf,
  slotsOverlap,
} from './class-support';

describe('calendar helpers (Asia/Colombo dates as plain YYYY-MM-DD)', () => {
  it('isoWeekday: Monday is 1, Sunday is 7', () => {
    expect(isoWeekday('2026-10-12')).toBe(1);
    expect(isoWeekday('2026-10-15')).toBe(4);
    expect(isoWeekday('2026-10-18')).toBe(7);
  });

  it('mondayOf: the Monday of the same ISO week, also across month and year ends', () => {
    expect(mondayOf('2026-10-12')).toBe('2026-10-12');
    expect(mondayOf('2026-10-18')).toBe('2026-10-12');
    expect(mondayOf('2026-10-01')).toBe('2026-09-28');
    expect(mondayOf('2027-01-01')).toBe('2026-12-28');
  });

  it('addDays: steps over month, year and leap-day boundaries', () => {
    expect(addDays('2026-10-31', 1)).toBe('2026-11-01');
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
    expect(addDays('2028-02-28', 1)).toBe('2028-02-29');
    expect(addDays('2026-03-01', -1)).toBe('2026-02-28');
  });

  it('monthOf: the first day of the month', () => {
    expect(monthOf('2026-10-15')).toBe('2026-10-01');
  });
});

describe('assertSchedule', () => {
  const slot = (weekday: number, startTime: string) => ({
    weekday,
    startTime,
    durationMinutes: 60,
  });

  it('accepts distinct slots, including the same time on different days', () => {
    expect(() => {
      assertSchedule([slot(1, '08:00'), slot(2, '08:00'), slot(1, '09:00')]);
    }).not.toThrow();
    expect(() => {
      assertSchedule([]);
    }).not.toThrow();
  });

  it('rejects the same weekday and start time twice, pointing at the second one', () => {
    try {
      assertSchedule([slot(1, '08:00'), slot(3, '08:00'), slot(1, '08:00')]);
      expect.unreachable();
    } catch (error) {
      expect(error).toBeInstanceOf(AppException);
      expect((error as AppException).errors?.[0]?.path).toBe('schedule.2.startTime');
    }
  });
});

describe('slotsOverlap (one hall, one class at a time)', () => {
  const slot = (weekday: number, startTime: string, durationMinutes = 120) => ({
    weekday,
    startTime,
    durationMinutes,
  });

  it.each([
    ['the same time', slot(6, '08:00'), slot(6, '08:00'), true],
    ['one starting inside the other', slot(6, '08:00', 180), slot(6, '09:00'), true],
    ['one inside the other', slot(6, '08:00', 300), slot(6, '09:00', 60), true],
    ['one starting as the other ends', slot(6, '08:00'), slot(6, '10:00'), false],
    ['another day', slot(6, '08:00'), slot(7, '08:00'), false],
    ['past midnight into the next day', slot(1, '23:00'), slot(2, '00:30'), true],
    ['past midnight from Sunday into Monday', slot(7, '23:00'), slot(1, '00:30'), true],
    ['seconds, as the database gives them', slot(6, '08:00:00'), slot(6, '09:00'), true],
  ])('%s', (_, a, b, expected) => {
    expect(slotsOverlap(a, b)).toBe(expected);
    expect(slotsOverlap(b, a)).toBe(expected);
  });
});
