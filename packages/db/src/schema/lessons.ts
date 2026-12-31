import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { classes } from './classes';
import { id, instant, tenantId, timestamps } from './columns';
import { tenants } from './tenants';
import { students, tenantUsers } from './users';

export const lessonSource = pgEnum('lesson_source', ['video', 'youtube', 'pdf']);
export const lessonAccess = pgEnum('lesson_access', ['paid', 'free']);
/** Provider state only. "Scheduled" is derived from `release_at` (ADR 0010 §1). */
export const lessonStatus = pgEnum('lesson_status', ['uploading', 'processing', 'ready', 'failed']);

/**
 * LES-01…05 — a lesson of one class and one billing month. Whether a student may open a `paid` one
 * is never stored here: `canAccess` on the fee ledger decides (ADR 0008 §3). Deleting is soft.
 */
export const lessons = pgTable(
  'lessons',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    classId: uuid('class_id').notNull(),
    month: date('month', { mode: 'string' }).notNull(),
    title: text('title').notNull(),
    notes: text('notes'),
    source: lessonSource('source').notNull(),
    access: lessonAccess('access').notNull(),
    status: lessonStatus('status').notNull(),
    releaseAt: instant('release_at').notNull(),
    /** The 11-character id, never a URL: nothing a user typed becomes an iframe address. */
    youtubeId: text('youtube_id'),
    /** Bunny Stream video id (LES-02). */
    videoId: uuid('video_id'),
    durationSec: integer('duration_sec'),
    createdBy: uuid('created_by').notNull(),
    deletedAt: instant('deleted_at'),
    ...timestamps(),
  },
  (t) => [
    unique('lessons_tenant_id_id_key').on(t.tenantId, t.id),
    // Per tenant: a global unique would tell one institute that another holds a video id.
    uniqueIndex('lessons_tenant_video_key').on(t.tenantId, t.videoId),
    index('lessons_tenant_class_month_idx')
      .on(t.tenantId, t.classId, t.month)
      .where(sql`${t.deletedAt} is null`),
    foreignKey({
      name: 'lessons_class_fk',
      columns: [t.tenantId, t.classId],
      foreignColumns: [classes.tenantId, classes.id],
    }),
    foreignKey({
      name: 'lessons_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check('lessons_month_first_day', sql`extract(day from ${t.month}) = 1`),
    check('lessons_title_length', sql`char_length(${t.title}) between 1 and 120`),
    check('lessons_notes_length', sql`char_length(${t.notes}) <= 4000`),
    check('lessons_duration_non_negative', sql`${t.durationSec} >= 0`),
    // YouTube cannot be protected, so selling it as a paid lesson must be impossible (LES-03).
    check(
      'lessons_youtube_is_free',
      sql`case when ${t.source} = 'youtube'
        then ${t.access} = 'free' and ${t.status} = 'ready' and ${t.youtubeId} is not null and ${t.youtubeId} ~ '^[A-Za-z0-9_-]{11}$'
        else ${t.youtubeId} is null end`,
    ),
    check('lessons_video_source', sql`${t.videoId} is null or ${t.source} = 'video'`),
    check(
      'lessons_ready_video_has_id',
      sql`${t.source} <> 'video' or ${t.status} <> 'ready' or ${t.videoId} is not null`,
    ),
  ],
);

/**
 * LES-02 — one row per video we made at the provider: whose it is, how big, and when it was removed
 * there. Separate from `lessons` for two reasons: a deleted lesson never changes again, and the
 * provider's webhook knows only a video id, so `video_tenants()` must be able to look here without
 * a tenant (ADR 0010 §3).
 */
export const lessonVideos = pgTable(
  'lesson_videos',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    videoId: uuid('video_id').notNull(),
    sizeBytes: bigint('size_bytes', { mode: 'number' }),
    /** Set once the provider confirmed that the video is gone. */
    removedAt: instant('removed_at'),
    ...timestamps(),
  },
  (t) => [
    unique('lesson_videos_tenant_id_id_key').on(t.tenantId, t.id),
    // The webhook lookup by video id alone uses this too (index skip scan over the tenants).
    unique('lesson_videos_tenant_video_key').on(t.tenantId, t.videoId),
    foreignKey({
      name: 'lesson_videos_lesson_fk',
      columns: [t.tenantId, t.videoId],
      foreignColumns: [lessons.tenantId, lessons.videoId],
    }),
    check('lesson_videos_size_safe', sql`${t.sizeBytes} between 0 and 9007199254740991`),
  ],
);

export const tuteStatus = pgEnum('tute_status', ['uploading', 'processing', 'ready', 'failed']);
export const tuteFailure = pgEnum('tute_failure', [
  'unreadable',
  'password',
  'too_complex',
  'not_uploaded',
]);

/**
 * LES-04 — the PDF of a lesson: the whole lesson (`source = 'pdf'`) or an extra next to a video.
 * `object_key` is the untouched upload and is never handed out. `clean_key` is the version the
 * worker wrote after checking it. Whoever may open the lesson may open the tute; nothing about
 * access is stored here.
 */
export const lessonTutes = pgTable(
  'lesson_tutes',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    lessonId: uuid('lesson_id').notNull(),
    /** The teacher's file name. For display only. */
    name: text('name').notNull(),
    /** The declared size, which the presigned upload enforces. */
    sizeBytes: integer('size_bytes').notNull(),
    status: tuteStatus('status').notNull().default('uploading'),
    failure: tuteFailure('failure'),
    objectKey: text('object_key').notNull(),
    cleanKey: text('clean_key'),
    submittedAt: instant('submitted_at'),
    createdBy: uuid('created_by').notNull(),
    deletedAt: instant('deleted_at'),
    /** The untouched upload is gone for good (its upload URL has expired too). */
    originalRemovedAt: instant('original_removed_at'),
    /** A deleted tute has no file or student copy left in storage. */
    removedAt: instant('removed_at'),
    ...timestamps(),
  },
  (t) => [
    unique('lesson_tutes_tenant_id_id_key').on(t.tenantId, t.id),
    unique('lesson_tutes_tenant_object_key').on(t.tenantId, t.objectKey),
    uniqueIndex('lesson_tutes_one_per_lesson')
      .on(t.tenantId, t.lessonId)
      .where(sql`${t.deletedAt} is null`),
    // The sweep looks only for rows that still have something to do.
    index('lesson_tutes_open_work_idx')
      .on(t.tenantId, t.createdAt)
      .where(
        sql`${t.originalRemovedAt} is null or (${t.deletedAt} is not null and ${t.removedAt} is null)`,
      ),
    foreignKey({
      name: 'lesson_tutes_lesson_fk',
      columns: [t.tenantId, t.lessonId],
      foreignColumns: [lessons.tenantId, lessons.id],
    }),
    foreignKey({
      name: 'lesson_tutes_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check('lesson_tutes_name_length', sql`char_length(${t.name}) between 1 and 120`),
    check('lesson_tutes_size', sql`${t.sizeBytes} between 1 and 52428800`),
    check(
      'lesson_tutes_object_tenant_prefix',
      sql`${t.objectKey} like ${t.tenantId}::text || '/%'`,
    ),
    check(
      'lesson_tutes_clean_tenant_prefix',
      sql`${t.cleanKey} is null or (${t.cleanKey} like ${t.tenantId}::text || '/%' and ${t.cleanKey} <> ${t.objectKey})`,
    ),
    check('lesson_tutes_ready_state', sql`(${t.status} = 'ready') = (${t.cleanKey} is not null)`),
    check('lesson_tutes_failed_state', sql`(${t.status} = 'failed') = (${t.failure} is not null)`),
    check('lesson_tutes_removed_state', sql`${t.removedAt} is null or ${t.deletedAt} is not null`),
  ],
);

/**
 * LES-10 — one student's watermarked copy of a tute. Made on request and deleted after a day: it
 * carries personal data and can always be made again.
 */
export const tuteCopies = pgTable(
  'tute_copies',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    tuteId: uuid('tute_id').notNull(),
    studentId: uuid('student_id').notNull(),
    objectKey: text('object_key').notNull(),
    requestedAt: instant('requested_at').notNull(),
    /** Null while the worker still has to write it. */
    readyAt: instant('ready_at'),
    ...timestamps(),
  },
  (t) => [
    unique('tute_copies_tenant_id_id_key').on(t.tenantId, t.id),
    unique('tute_copies_one_per_student').on(t.tenantId, t.tuteId, t.studentId),
    unique('tute_copies_tenant_object_key').on(t.tenantId, t.objectKey),
    index('tute_copies_requested_idx').on(t.tenantId, t.requestedAt),
    foreignKey({
      name: 'tute_copies_tute_fk',
      columns: [t.tenantId, t.tuteId],
      foreignColumns: [lessonTutes.tenantId, lessonTutes.id],
    }),
    foreignKey({
      name: 'tute_copies_student_fk',
      columns: [t.tenantId, t.studentId],
      foreignColumns: [students.tenantId, students.userId],
    }),
    check('tute_copies_object_tenant_prefix', sql`${t.objectKey} like ${t.tenantId}::text || '/%'`),
  ],
);

/** Longest position we store: a day. Anything above is a mistake, not a lesson. */
const MAX_POSITION_SEC = 86_400;

/**
 * LES-09 — where one student is in one lesson. The row appears when they start it, so the number of
 * rows is the lesson's view count. The position is what the browser reports: a convenience, never
 * proof of anything (ADR 0010 §5).
 */
export const lessonProgress = pgTable(
  'lesson_progress',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    lessonId: uuid('lesson_id').notNull(),
    studentId: uuid('student_id').notNull(),
    positionSec: integer('position_sec').notNull().default(0),
    furthestSec: integer('furthest_sec').notNull().default(0),
    completedAt: instant('completed_at'),
    ...timestamps(),
  },
  (t) => [
    unique('lesson_progress_tenant_id_id_key').on(t.tenantId, t.id),
    // Lesson first: counting the views of a lesson uses this index too.
    unique('lesson_progress_one_per_student').on(t.tenantId, t.lessonId, t.studentId),
    index('lesson_progress_recent_idx').on(t.tenantId, t.studentId, t.updatedAt),
    foreignKey({
      name: 'lesson_progress_lesson_fk',
      columns: [t.tenantId, t.lessonId],
      foreignColumns: [lessons.tenantId, lessons.id],
    }),
    foreignKey({
      name: 'lesson_progress_student_fk',
      columns: [t.tenantId, t.studentId],
      foreignColumns: [students.tenantId, students.userId],
    }),
    check(
      'lesson_progress_position',
      sql`0 <= ${t.positionSec} and ${t.positionSec} <= ${t.furthestSec} and ${t.furthestSec} <= ${sql.raw(String(MAX_POSITION_SEC))}`,
    ),
  ],
);

/**
 * LES-11 — what one institute used on one day (Asia/Colombo). Null means "not measured", which is
 * not the same as nothing. Later phases add their own columns here.
 */
export const usageDaily = pgTable(
  'usage_daily',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    day: date('day', { mode: 'string' }).notNull(),
    /** Bytes the video provider sent to viewers that day. */
    videoDeliveredBytes: bigint('video_delivered_bytes', { mode: 'number' }),
    /** Bytes of video kept at the provider when the day was counted. */
    videoStoredBytes: bigint('video_stored_bytes', { mode: 'number' }),
    ...timestamps(),
  },
  (t) => [
    unique('usage_daily_tenant_id_id_key').on(t.tenantId, t.id),
    unique('usage_daily_tenant_day_key').on(t.tenantId, t.day),
    check(
      'usage_daily_delivered_safe',
      sql`${t.videoDeliveredBytes} between 0 and 9007199254740991`,
    ),
    check('usage_daily_stored_safe', sql`${t.videoStoredBytes} between 0 and 9007199254740991`),
  ],
);
