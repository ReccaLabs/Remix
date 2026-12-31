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
import { tenantUsers } from './users';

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
    index('lessons_tenant_class_month_idx').on(t.tenantId, t.classId, t.month).where(sql`${t.deletedAt} is null`),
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
