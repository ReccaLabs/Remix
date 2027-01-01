import { z } from 'zod';
import { CLASS_PLACES } from './classes';
import { isoDateTime, monthSchema as anyMonth } from './common';

/**
 * Phase 5 — class sessions and attendance (ATT-01…03). Rules: ADR 0011 §9–11. Clients never send a
 * source, a time or a person's name: the API knows who marks and works out the rest.
 */

/** Effective status. First match wins: absent, late, left early, present (ADR 0011 §9). */
export const ATTENDANCE_STATUSES = ['present', 'late', 'left_early', 'absent'] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

/** Where the status comes from. `gate` (Phase 10) and `qr` (ATT-04) are not written by anything yet. */
export const ATTENDANCE_SOURCES = ['zoom', 'gate', 'manual', 'qr'] as const;
export type AttendanceSource = (typeof ATTENDANCE_SOURCES)[number];

/** Came to the class at all: late and left early count as present in every total. */
export const attended = (status: AttendanceStatus | null): boolean =>
  status !== null && status !== 'absent';

/** Dates a session can really have; the format alone would let the year 0000 through. */
const sensible = (v: string) => v >= '2000' && v < '2100';
export const sessionDateSchema = z.iso
  .date()
  .refine(sensible, 'Choose a date between 2000 and 2099');
/** Asia/Colombo wall clock. */
export const sessionTimeSchema = z
  .string()
  .regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/, 'Use a time like 19:00');

// ----- Sessions ------------------------------------------------------------------------------

/** Stored. "Live", "ended" and so on are worked out from the clock. */
export const SESSION_STATUSES = ['scheduled', 'cancelled'] as const;
export type SessionStatus = (typeof SESSION_STATUSES)[number];

/** One date of a class. */
export const classSessionSchema = z.object({
  id: z.uuid(),
  classId: z.uuid(),
  className: z.string(),
  place: z.enum(CLASS_PLACES),
  hallName: z.string().nullable(),
  startsAt: isoDateTime,
  durationMinutes: z.number().int().positive(),
  status: z.enum(SESSION_STATUSES),
  /** Set when staff closed the register, or when Zoom's final list did (online classes). */
  registerClosedAt: isoDateTime.nullable(),
});
export type ClassSession = z.infer<typeof classSessionSchema>;

/**
 * ATT-02 — open the register of one timetable slot. Finds the session or creates it from the
 * weekly schedule; a date and time the class does not meet is refused. Extra classes are not a part
 * of it.
 */
export const openSessionSchema = z.strictObject({
  classId: z.uuid(),
  date: sessionDateSchema,
  startTime: sessionTimeSchema,
});
export type OpenSessionRequest = z.input<typeof openSessionSchema>;

const totals = {
  /** Who should come: invited students (online) or everybody enrolled that month (hall, hybrid). */
  expected: z.number().int().nonnegative(),
  /** Present, late and left early together. */
  present: z.number().int().nonnegative(),
  absent: z.number().int().nonnegative(),
  unmarked: z.number().int().nonnegative(),
};
export const attendanceTotalsSchema = z.object(totals);
export type AttendanceTotals = z.infer<typeof attendanceTotalsSchema>;

export const classSessionsQuerySchema = z.strictObject({
  /** Defaults to the current month in Asia/Colombo. */
  month: anyMonth.refine(sensible, 'Choose a month between 2000 and 2099').optional(),
});

/** Class detail → Attendance, newest first. A month is a bounded list. */
export const classSessionsResponseSchema = z.object({
  items: z.array(classSessionSchema.extend({ totals: attendanceTotalsSchema })),
});
export type ClassSessionsResponse = z.infer<typeof classSessionsResponseSchema>;

// ----- Register ------------------------------------------------------------------------------

export const ABSENT_SMS_STATES = [
  /** Switched off, or not absent. */
  'none',
  'waiting',
  /** People in the Zoom list were not recognised: staff check first (ADR 0011 §10). */
  'held',
  'sent',
  'no_phone',
  'no_balance',
  'failed',
] as const;
export type AbsentSmsState = (typeof ABSENT_SMS_STATES)[number];

export const attendanceRowSchema = z.object({
  studentId: z.uuid(),
  studentNo: z.string(),
  displayName: z.string(),
  /** False = month not paid, so not invited to the online class. Never counted as absent for it. */
  paid: z.boolean(),
  /** Null = not marked yet. */
  status: z.enum(ATTENDANCE_STATUSES).nullable(),
  source: z.enum(ATTENDANCE_SOURCES).nullable(),
  /** What Zoom says, also while a manual mark is in force. Null = nothing known. */
  automaticStatus: z.enum(ATTENDANCE_STATUSES).nullable(),
  joinedAt: isoDateTime.nullable(),
  secondsPresent: z.number().int().nonnegative().nullable(),
  markedByName: z.string().nullable(),
  markedAt: isoDateTime.nullable(),
  absentSms: z.enum(ABSENT_SMS_STATES),
});
export type AttendanceRow = z.infer<typeof attendanceRowSchema>;

/**
 * Where the automatic values stand. `waiting`: the class is over and Zoom has not sent the final
 * list; `unavailable`: it never will, so staff mark by hand. Neither ever means "all absent".
 */
export const ATTENDANCE_IMPORTS = ['none', 'live', 'waiting', 'done', 'unavailable'] as const;
export type AttendanceImport = (typeof ATTENDANCE_IMPORTS)[number];

export const registerResponseSchema = z.object({
  session: classSessionSchema,
  totals: attendanceTotalsSchema,
  import: z.object({
    state: z.enum(ATTENDANCE_IMPORTS),
    /** "Synced 9:04 PM". */
    syncedAt: isoDateTime.nullable(),
    /** People in the meeting who match no registration. */
    unrecognised: z.number().int().nonnegative(),
  }),
  /** By name. */
  rows: z.array(attendanceRowSchema),
});
export type RegisterResponse = z.infer<typeof registerResponseSchema>;

/** One tap sends one mark; a weak network may collect some. */
export const MAX_MARKS = 500;

/**
 * ATT-02 — manual marks. They win over Zoom (ADR 0011 §11). `null` removes the manual mark, so the
 * automatic value counts again. Only the named students change.
 */
export const markAttendanceSchema = z.strictObject({
  marks: z
    .array(
      z.strictObject({
        studentId: z.uuid(),
        status: z.enum(ATTENDANCE_STATUSES).nullable(),
      }),
    )
    .min(1)
    .max(MAX_MARKS)
    .refine(
      (marks) => new Set(marks.map((m) => m.studentId)).size === marks.length,
      'A student is in the list twice',
    ),
});
export type MarkAttendanceRequest = z.input<typeof markAttendanceSchema>;

/**
 * "Mark the rest absent and finish". `expectedUnmarked` is the number the person saw; if it has
 * changed the API answers 409 instead of marking people nobody looked at. Also releases held SMS.
 */
export const closeRegisterSchema = z.strictObject({
  expectedUnmarked: z.number().int().min(0).max(100_000),
});
export type CloseRegisterRequest = z.input<typeof closeRegisterSchema>;

// ----- Absent list and "Present today" (ATT-03) ----------------------------------------------

export const absentQuerySchema = z.strictObject({
  /** Defaults to today in Asia/Colombo. */
  date: sessionDateSchema.optional(),
  classId: z.uuid().optional(),
});
export type AbsentQuery = z.input<typeof absentQuerySchema>;

export const absentResponseSchema = z.object({
  date: z.iso.date(),
  sessions: z.array(
    z.object({
      session: classSessionSchema,
      totals: attendanceTotalsSchema,
      /** False = the register is still open, so an empty list does not mean that everybody came. */
      final: z.boolean(),
      absent: z.array(
        z.object({
          studentId: z.uuid(),
          studentNo: z.string(),
          displayName: z.string(),
          guardianName: z.string().nullable(),
          guardianPhone: z.string().nullable(),
          absentSms: z.enum(ABSENT_SMS_STATES),
        }),
      ),
    }),
  ),
});
export type AbsentResponse = z.infer<typeof absentResponseSchema>;

/** Dashboard: "Present today 412 of 468" and the columns of today's classes. */
export const attendanceTodaySchema = z.object({
  /** Of the classes that started already. */
  expected: z.number().int().nonnegative(),
  present: z.number().int().nonnegative(),
  classes: z.array(
    z.object({
      classId: z.uuid(),
      startTime: sessionTimeSchema,
      expected: z.number().int().nonnegative(),
      /** Null = nobody was counted yet. */
      present: z.number().int().nonnegative().nullable(),
    }),
  ),
});
export type AttendanceToday = z.infer<typeof attendanceTodaySchema>;

// ----- Settings ------------------------------------------------------------------------------

export const attendanceSettingsSchema = z.object({
  /** Late = joined more than this many minutes after the start. */
  lateAfterMinutes: z.number().int().min(0).max(60),
  /** Left early = in class for less than this share of it. */
  minPresentPercent: z.number().int().min(50).max(100),
  /** LIV-07 — costs one SMS per guardian, so it starts switched off. */
  absentSms: z.boolean(),
});
export type AttendanceSettings = z.infer<typeof attendanceSettingsSchema>;

export const DEFAULT_ATTENDANCE_SETTINGS: AttendanceSettings = {
  lateAfterMinutes: 10,
  minPresentPercent: 75,
  absentSms: false,
};

export const updateAttendanceSettingsSchema = z
  .strictObject({
    lateAfterMinutes: attendanceSettingsSchema.shape.lateAfterMinutes.optional(),
    minPresentPercent: attendanceSettingsSchema.shape.minPresentPercent.optional(),
    absentSms: z.boolean().optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export type UpdateAttendanceSettingsRequest = z.input<typeof updateAttendanceSettingsSchema>;
