import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  smallint,
  time,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import {
  ATTENDANCE_SOURCES,
  ATTENDANCE_STATUSES,
  DEFAULT_ATTENDANCE_SETTINGS,
  SESSION_STATUSES,
} from '@remix/types';
import { classes } from './classes';
import { id, instant, tenantId, timestamps } from './columns';
import { classPlace } from './enums';
import { tenants } from './tenants';
import { students, tenantUsers } from './users';

/**
 * LIV-03 — "every Saturday": a repeat in ReMix, not at Zoom (ADR 0011 §5). Each date becomes its own
 * `class_sessions` row, up to eight weeks ahead. `until` ends it.
 */
export const sessionSeries = pgTable(
  'session_series',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').notNull(),
    /** ISO weekday, 1 = Monday. */
    weekday: smallint('weekday').notNull(),
    /** Asia/Colombo wall clock. */
    startTime: time('start_time').notNull(),
    durationMinutes: smallint('duration_minutes').notNull(),
    startsOn: date('starts_on').notNull(),
    /** Last date that may get a session; null = until cancelled. Before `starts_on` = none. */
    until: date('until'),
    createdBy: uuid('created_by').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('session_series_tenant_id_id_key').on(t.tenantId, t.id),
    index('session_series_tenant_class_idx').on(t.tenantId, t.classId),
    foreignKey({
      name: 'session_series_class_fk',
      columns: [t.tenantId, t.classId],
      foreignColumns: [classes.tenantId, classes.id],
    }),
    foreignKey({
      name: 'session_series_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check('session_series_weekday_range', sql`${t.weekday} between 1 and 7`),
    check('session_series_duration_range', sql`${t.durationMinutes} between 15 and 600`),
  ],
);

export const sessionStatus = pgEnum('session_status', SESSION_STATUSES);
export const attendanceStatus = pgEnum('attendance_status', ATTENDANCE_STATUSES);
export const attendanceSource = pgEnum('attendance_source', ATTENDANCE_SOURCES);

/**
 * ATT-01 — one date of a class (ADR 0011 §5). `class_schedules` is the weekly plan; this row is the
 * class that really takes place, so attendance stays when the plan changes later.
 */
export const classSessions = pgTable(
  'class_sessions',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').notNull(),
    startsAt: instant('starts_at').notNull(),
    durationMinutes: smallint('duration_minutes').notNull(),
    /** Copied from the class: it decides who was expected, also after the class moves online. */
    place: classPlace('place').notNull(),
    status: sessionStatus('status').notNull().default('scheduled'),
    registerClosedAt: instant('register_closed_at'),
    registerClosedBy: uuid('register_closed_by'),
    /** The weekly repeat that made this date, if one did (LIV-03). */
    seriesId: uuid('series_id'),
    /**
     * The time this date was first planned for, once it was moved. That slot stays taken: neither
     * the timetable nor the repeat makes a second session for it.
     */
    movedFrom: instant('moved_from'),
    ...timestamps(),
  },
  (t) => [
    unique('class_sessions_tenant_id_id_key').on(t.tenantId, t.id),
    // Two requests at once get one session. A cancelled one does not block a replacement.
    uniqueIndex('class_sessions_tenant_class_start_key')
      .on(t.tenantId, t.classId, t.startsAt)
      .where(sql`${t.status} <> 'cancelled'`),
    index('class_sessions_tenant_class_start_idx').on(t.tenantId, t.classId, t.startsAt),
    index('class_sessions_tenant_class_moved_idx')
      .on(t.tenantId, t.classId, t.movedFrom)
      .where(sql`${t.movedFrom} is not null`),
    // One session per date of a repeat, moved and cancelled ones included.
    uniqueIndex('class_sessions_tenant_series_slot_key')
      .on(t.tenantId, t.seriesId, sql`coalesce(moved_from, starts_at)`)
      .where(sql`${t.seriesId} is not null`),
    foreignKey({
      name: 'class_sessions_series_fk',
      columns: [t.tenantId, t.seriesId],
      foreignColumns: [sessionSeries.tenantId, sessionSeries.id],
    }),
    foreignKey({
      name: 'class_sessions_class_fk',
      columns: [t.tenantId, t.classId],
      foreignColumns: [classes.tenantId, classes.id],
    }),
    foreignKey({
      name: 'class_sessions_closed_by_fk',
      columns: [t.tenantId, t.registerClosedBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check('class_sessions_duration_range', sql`${t.durationMinutes} between 15 and 600`),
    check(
      'class_sessions_closed_together',
      sql`(${t.registerClosedAt} is null) = (${t.registerClosedBy} is null)`,
    ),
  ],
);

/**
 * ATT-01/02 — one row per session and student. Automatic and manual values are kept apart and the
 * effective `status` is the manual one if there is one (ADR 0011 §11).
 */
export const attendance = pgTable(
  'attendance',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').notNull(),
    studentId: uuid('student_id').notNull(),
    /** Written by Zoom (5-E), later by gate and QR. */
    autoStatus: attendanceStatus('auto_status'),
    autoSource: attendanceSource('auto_source'),
    manualStatus: attendanceStatus('manual_status'),
    manualBy: uuid('manual_by'),
    manualAt: instant('manual_at'),
    status: attendanceStatus('status').generatedAlwaysAs(sql`coalesce(manual_status, auto_status)`),
    joinedAt: instant('joined_at'),
    secondsPresent: integer('seconds_present'),
    /** LIV-07 (5-E): when the absent SMS was queued. */
    absentSmsAt: instant('absent_sms_at'),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('attendance_tenant_session_student_key').on(t.tenantId, t.sessionId, t.studentId),
    index('attendance_tenant_student_idx').on(t.tenantId, t.studentId),
    foreignKey({
      name: 'attendance_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [classSessions.tenantId, classSessions.id],
    }),
    foreignKey({
      name: 'attendance_student_fk',
      columns: [t.tenantId, t.studentId],
      foreignColumns: [students.tenantId, students.userId],
    }),
    foreignKey({
      name: 'attendance_manual_by_fk',
      columns: [t.tenantId, t.manualBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check(
      'attendance_auto_together',
      sql`(${t.autoStatus} is null) = (${t.autoSource} is null) and ${t.autoSource} is distinct from 'manual'`,
    ),
    check(
      'attendance_manual_together',
      sql`(${t.manualStatus} is null) = (${t.manualBy} is null) and (${t.manualStatus} is null) = (${t.manualAt} is null)`,
    ),
    check('attendance_seconds_non_negative', sql`${t.secondsPresent} >= 0`),
  ],
);

/** LIV-06/07 — one row per institute, only once the owner changed something. */
export const attendanceSettings = pgTable(
  'attendance_settings',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    lateAfterMinutes: smallint('late_after_minutes')
      .notNull()
      .default(DEFAULT_ATTENDANCE_SETTINGS.lateAfterMinutes),
    minPresentPercent: smallint('min_present_percent')
      .notNull()
      .default(DEFAULT_ATTENDANCE_SETTINGS.minPresentPercent),
    absentSms: boolean('absent_sms').notNull().default(DEFAULT_ATTENDANCE_SETTINGS.absentSms),
    ...timestamps(),
  },
  (t) => [
    unique('attendance_settings_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('attendance_settings_tenant_key').on(t.tenantId),
    check('attendance_settings_late_range', sql`${t.lateAfterMinutes} between 0 and 60`),
    check('attendance_settings_percent_range', sql`${t.minPresentPercent} between 50 and 100`),
  ],
);
