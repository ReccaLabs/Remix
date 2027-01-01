import { describe, expect, it } from 'vitest';
import {
  ATTENDANCE_STATUSES,
  attendanceSettingsSchema,
  attended,
  closeRegisterSchema,
  DEFAULT_ATTENDANCE_SETTINGS,
  markAttendanceSchema,
  MAX_MARKS,
  openSessionSchema,
  updateAttendanceSettingsSchema,
} from './attendance';

const ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const ID2 = '0199a1b2-c3d4-7e5f-8a9b-1c1d2e3f4a5b';
const id = (n: number) => `0199a1b2-c3d4-7e5f-8a9b-${String(n).padStart(12, '0')}`;

describe('attended', () => {
  it('counts late and left early as present, and "not marked" as neither', () => {
    expect(ATTENDANCE_STATUSES.filter(attended)).toEqual(['present', 'late', 'left_early']);
    expect(attended(null)).toBe(false);
  });
});

describe('openSessionSchema (ATT-02)', () => {
  const body = { classId: ID, date: '2026-10-03', startTime: '19:00' };

  it('names a timetable slot and nothing else', () => {
    expect(openSessionSchema.parse(body)).toEqual(body);
    for (const bad of [
      { date: '2026-02-30' },
      { date: '0000-01-01' },
      { date: '2100-01-01' },
      { startTime: '24:00' },
      { startTime: '7:00' },
      { classId: 'x' },
      { place: 'online' },
      { tenantId: ID },
      { durationMinutes: 60 },
    ])
      expect(openSessionSchema.safeParse({ ...body, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
  });
});

describe('markAttendanceSchema (ATT-02)', () => {
  it('takes each status, and null to go back to the automatic value', () => {
    for (const status of [...ATTENDANCE_STATUSES, null])
      expect(markAttendanceSchema.safeParse({ marks: [{ studentId: ID, status }] }).success).toBe(
        true,
      );
  });

  it('does not let the client say where a mark came from, who made it or when', () => {
    for (const extra of [
      { source: 'zoom' },
      { automaticStatus: 'present' },
      { joinedAt: '2026-10-03T13:30:00Z' },
      { secondsPresent: 5400 },
      { markedByName: 'Somebody' },
      { absentSms: 'sent' },
    ])
      expect(
        markAttendanceSchema.safeParse({ marks: [{ studentId: ID, status: 'present', ...extra }] })
          .success,
        JSON.stringify(extra),
      ).toBe(false);
  });

  it('refuses an empty list, a student twice, an unknown or a missing status', () => {
    const mark = { studentId: ID, status: 'present' };
    for (const marks of [
      [],
      [mark, { ...mark, status: 'absent' }],
      [{ ...mark, status: 'excused' }],
      [{ studentId: ID }],
    ])
      expect(markAttendanceSchema.safeParse({ marks }).success, JSON.stringify(marks)).toBe(false);
    expect(
      markAttendanceSchema.safeParse({ marks: [mark, { ...mark, studentId: ID2 }] }).success,
    ).toBe(true);
  });

  it(`takes at most ${MAX_MARKS} marks`, () => {
    const marks = Array.from({ length: MAX_MARKS + 1 }, (_, n) => ({
      studentId: id(n),
      status: 'present',
    }));
    expect(markAttendanceSchema.safeParse({ marks }).success).toBe(false);
    expect(markAttendanceSchema.safeParse({ marks: marks.slice(1) }).success).toBe(true);
  });
});

describe('closeRegisterSchema', () => {
  it('needs the number of unmarked students the person saw', () => {
    expect(closeRegisterSchema.safeParse({ expectedUnmarked: 0 }).success).toBe(true);
    for (const bad of [{}, { expectedUnmarked: -1 }, { expectedUnmarked: '3' }, { force: true }])
      expect(closeRegisterSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('attendance settings', () => {
  it('starts with 10 minutes, 75 % and no SMS', () => {
    expect(attendanceSettingsSchema.parse(DEFAULT_ATTENDANCE_SETTINGS)).toEqual({
      lateAfterMinutes: 10,
      minPresentPercent: 75,
      absentSms: false,
    });
  });

  it('bounds the numbers and refuses an empty or unknown change', () => {
    expect(updateAttendanceSettingsSchema.safeParse({ lateAfterMinutes: 0 }).success).toBe(true);
    for (const bad of [
      {},
      { absentSms: undefined },
      { lateAfterMinutes: 61 },
      { lateAfterMinutes: 2.5 },
      { minPresentPercent: 49 },
      { minPresentPercent: 101 },
      { absentSms: 'yes' },
      { smsText: 'x' },
    ])
      expect(updateAttendanceSettingsSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(
        false,
      );
  });
});
