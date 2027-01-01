import { z } from 'zod';
import { isoDateTime as anyDateTime, monthSchema as anyMonth } from './common';

/**
 * Phase 4 — lessons. Rules: ADR 0010 (video, access) and ADR 0008 (`canAccess` is the only unlock
 * rule). Clients never send a status or an "unlocked" flag; both are derived by the API.
 */

export const LESSON_SOURCES = ['video', 'youtube', 'pdf'] as const;
export type LessonSource = (typeof LESSON_SOURCES)[number];

/** `paid` = students who paid that class and month; `free` = every signed-in student. */
export const LESSON_ACCESS = ['paid', 'free'] as const;
export type LessonAccess = (typeof LESSON_ACCESS)[number];

/** What the admin list shows. `scheduled` is derived: ready, but `releaseAt` is in the future. */
export const LESSON_STATUSES = ['uploading', 'processing', 'scheduled', 'ready', 'failed'] as const;
export type LessonStatus = (typeof LESSON_STATUSES)[number];

const YOUTUBE_ID = /^[A-Za-z0-9_-]{11}$/;
const YOUTUBE_HOSTS = new Set([
  'youtube.com',
  'www.youtube.com',
  'm.youtube.com',
  'youtube-nocookie.com',
  'www.youtube-nocookie.com',
]);

/**
 * The video id in a YouTube link, or `null`. Only the id is stored and the embed URL is built from
 * it, so nothing a user typed ever becomes an iframe address.
 */
export function youtubeVideoId(link: string): string | null {
  let url: URL;
  try {
    url = new URL(link.trim());
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const host = url.hostname.toLowerCase();
  const [first, second] = url.pathname.split('/').filter(Boolean);
  let id: string | null | undefined;
  if (host === 'youtu.be') id = first;
  else if (YOUTUBE_HOSTS.has(host)) {
    if (first === 'watch') id = url.searchParams.get('v');
    else if (first === 'embed' || first === 'shorts' || first === 'live') id = second;
  }
  return id && YOUTUBE_ID.test(id) ? id : null;
}

/** Dates a lesson can really have; the format alone would let the year 0000 through. */
const sensible = (v: string) => v >= '2000' && v < '2100';
const monthSchema = anyMonth.refine(sensible, 'Choose a month between 2000 and 2099');
const isoDateTime = anyDateTime.refine(sensible, 'Choose a date between 2000 and 2099');

/** Postgres refuses NUL in text, which would be a 500 instead of a field error. */
const plain = (value: string) => !value.includes('\u0000');
const title = z.string().trim().min(1).max(120).refine(plain, 'Use plain text');
const notes = z.string().trim().max(4000).refine(plain, 'Use plain text');

// ----- Tutes: a PDF on a lesson (LES-04/10) ---------------------------------------------------

export const TUTE_CONTENT_TYPE = 'application/pdf';
export const TUTE_MAX_BYTES = 50 * 1024 * 1024;

/** `uploading` until the browser says it is done, then checked by the worker. */
export const TUTE_STATUSES = ['uploading', 'processing', 'ready', 'failed'] as const;
export type TuteStatus = (typeof TUTE_STATUSES)[number];

/**
 * Why a file was refused: not a PDF or damaged, locked with a password (it could not be
 * watermarked), too heavy to process, or never uploaded.
 */
export const TUTE_FAILURES = ['unreadable', 'password', 'too_complex', 'not_uploaded'] as const;
export type TuteFailure = (typeof TUTE_FAILURES)[number];

/** The file as the teacher names it: shown to students, never used as a storage key. */
export const tuteFileSchema = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    // eslint-disable-next-line no-control-regex -- control characters are what this refuses
    .regex(/^[^\u0000-\u001f\u007f/\\]+$/, 'Use a plain file name')
    .regex(/\.pdf$/i, 'Choose a PDF file'),
  sizeBytes: z.number().int().min(1).max(TUTE_MAX_BYTES, 'The PDF must be 50 MB or smaller'),
});
export type TuteFile = z.input<typeof tuteFileSchema>;

export const lessonTuteSchema = z.object({
  name: z.string(),
  sizeBytes: z.number().int().positive(),
  status: z.enum(TUTE_STATUSES),
  /** Set only when `status` is `failed`. */
  failure: z.enum(TUTE_FAILURES).nullable(),
});
export type LessonTute = z.infer<typeof lessonTuteSchema>;

/** What a student sees of a ready tute. */
const myTuteSchema = z.object({ name: z.string(), sizeBytes: z.number().int().positive() });

/** Presigned PUT (≤ 10 min). Send the file with exactly these headers, then call submit. */
export const tuteUploadSchema = z.object({
  url: z.url(),
  headers: z.record(z.string(), z.string()),
  expiresAt: isoDateTime,
});
export type TuteUpload = z.infer<typeof tuteUploadSchema>;

/**
 * LES-10 — the student's own copy, watermarked with their name and number. It is made on request:
 * `preparing` means ask again after `retryAfterSec`. Never cache or log the URL.
 */
export const myTuteDownloadSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('preparing'), retryAfterSec: z.number().int().positive() }),
  z.object({ state: z.literal('ready'), url: z.url(), expiresAt: isoDateTime }),
]);
export type MyTuteDownload = z.infer<typeof myTuteDownloadSchema>;

// ----- Admin (LES-01/03/05) ------------------------------------------------------------------

export const listLessonsQuerySchema = z.strictObject({
  classId: z.uuid().optional(),
  month: monthSchema.optional(),
  source: z.enum(LESSON_SOURCES).optional(),
  q: z.string().trim().max(80).refine(plain, 'Use plain text').optional(),
});
export type ListLessonsQuery = z.input<typeof listLessonsQuerySchema>;

export const lessonSchema = z.object({
  id: z.uuid(),
  classId: z.uuid(),
  className: z.string(),
  month: monthSchema,
  title: z.string(),
  notes: z.string().nullable(),
  source: z.enum(LESSON_SOURCES),
  access: z.enum(LESSON_ACCESS),
  status: z.enum(LESSON_STATUSES),
  releaseAt: isoDateTime,
  durationSec: z.number().int().nonnegative().nullable(),
  youtubeId: z.string().nullable(),
  tute: lessonTuteSchema.nullable(),
  /** Different students who started it (LES-09). */
  views: z.number().int().nonnegative(),
  createdAt: isoDateTime,
});
export type Lesson = z.infer<typeof lessonSchema>;

/** Newest month first, then newest release. Bounded: `truncated` says when more rows exist. */
export const listLessonsResponseSchema = z.object({
  items: z.array(lessonSchema),
  truncated: z.boolean(),
});
export type ListLessonsResponse = z.infer<typeof listLessonsResponseSchema>;

/**
 * LES-03 — a YouTube lesson. There is no `access` field on purpose: YouTube cannot be protected,
 * so these lessons are always free. `releaseAt` omitted = now.
 */
export const createYoutubeLessonSchema = z.strictObject({
  classId: z.uuid(),
  month: monthSchema,
  title,
  notes: notes.nullable().default(null),
  url: z
    .string()
    .trim()
    .max(300)
    .refine((v) => youtubeVideoId(v) !== null, 'Paste a link to one YouTube video'),
  releaseAt: isoDateTime.optional(),
});
export type CreateYoutubeLessonRequest = z.input<typeof createYoutubeLessonSchema>;

/** LES-02 — a protected video. The file itself goes from the browser straight to the provider. */
export const createVideoLessonSchema = z.strictObject({
  classId: z.uuid(),
  month: monthSchema,
  title,
  notes: notes.nullable().default(null),
  access: z.enum(LESSON_ACCESS).default('paid'),
  releaseAt: isoDateTime.optional(),
});
export type CreateVideoLessonRequest = z.input<typeof createVideoLessonSchema>;

/** LES-04 — a lesson that is a PDF ("Tute 07 · Waves"). A tute on another lesson needs no lesson of its own. */
export const createPdfLessonSchema = createVideoLessonSchema.extend({ file: tuteFileSchema });
export type CreatePdfLessonRequest = z.input<typeof createPdfLessonSchema>;

export const startTuteResponseSchema = z.object({ lesson: lessonSchema, upload: tuteUploadSchema });
export type StartTuteResponse = z.infer<typeof startTuteResponseSchema>;

/**
 * Where the browser sends the file (resumable TUS) and the headers to send with every request. The
 * headers work for this one video until `expiresAt`; a longer upload asks for new ones.
 */
export const videoUploadSchema = z.object({
  endpoint: z.url({ protocol: /^https$/ }),
  headers: z.record(z.string(), z.string()),
  expiresAt: isoDateTime,
});
export type VideoUploadTarget = z.infer<typeof videoUploadSchema>;

export const createVideoLessonResponseSchema = z.object({
  lesson: lessonSchema,
  upload: videoUploadSchema,
});
export type CreateVideoLessonResponse = z.infer<typeof createVideoLessonResponseSchema>;

/**
 * LES-06 — a short-lived pass to play one video (ADR 0010 §4): the iframe address, when it stops
 * working, and the text the page moves over the player. Never cache or log it.
 */
export const lessonPlaybackSchema = z.object({
  url: z.url({ protocol: /^https$/ }),
  expiresAt: isoDateTime,
  watermark: z.string().min(1),
});
export type LessonPlayback = z.infer<typeof lessonPlaybackSchema>;

/** The class cannot change: it decides who paid for the lesson. */
export const updateLessonSchema = z
  .strictObject({
    title: title.optional(),
    notes: notes.nullable().optional(),
    month: monthSchema.optional(),
    access: z.enum(LESSON_ACCESS).optional(),
    releaseAt: isoDateTime.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export type UpdateLessonRequest = z.input<typeof updateLessonSchema>;

/**
 * LES-11 — video of the whole institute in the current month (Asia/Colombo). `deliveredBytes` is
 * null when nothing was measured yet, and complete up to and including `measuredThrough`.
 */
export const videoUsageSchema = z.object({
  month: monthSchema,
  deliveredBytes: z.number().int().nonnegative().nullable(),
  storedBytes: z.number().int().nonnegative().nullable(),
  measuredThrough: z.iso.date().nullable(),
});
export type VideoUsage = z.infer<typeof videoUsageSchema>;

// ----- Watch progress (LES-09) ---------------------------------------------------------------

export const MAX_POSITION_SEC = 86_400;

/** Where the student is. Null (instead of this) = not started. */
export const lessonProgressSchema = z.object({
  positionSec: z.number().int().nonnegative(),
  furthestSec: z.number().int().nonnegative(),
  completedAt: isoDateTime.nullable(),
});
export type LessonProgress = z.infer<typeof lessonProgressSchema>;

/**
 * `positionSec` = the player's position; the first one counts as a view. `done` is "Mark as done"
 * and its undo. A convenience the browser reports: nothing about money or attendance depends on it.
 */
export const saveProgressSchema = z
  .strictObject({
    positionSec: z.number().int().min(0).max(MAX_POSITION_SEC).optional(),
    done: z.boolean().optional(),
  })
  .refine((v) => v.positionSec !== undefined || v.done !== undefined, 'Nothing to save');
export type SaveProgressRequest = z.input<typeof saveProgressSchema>;

/** Student home: the video they stopped in the middle of, if they may still watch it. */
export const continueWatchingSchema = z.object({
  item: z
    .object({
      lessonId: z.uuid(),
      title: z.string(),
      classId: z.uuid(),
      className: z.string(),
      month: monthSchema,
      positionSec: z.number().int().positive(),
      durationSec: z.number().int().nonnegative().nullable(),
    })
    .nullable(),
});
export type ContinueWatching = z.infer<typeof continueWatchingSchema>;

// ----- Student (LES-07/08) -------------------------------------------------------------------

export const myLessonsQuerySchema = z.strictObject({ month: monthSchema.optional() });

/** A row on the class page. A locked month still lists its titles, and nothing that plays. */
export const myLessonSummarySchema = z.object({
  id: z.uuid(),
  title: z.string(),
  source: z.enum(LESSON_SOURCES),
  access: z.enum(LESSON_ACCESS),
  durationSec: z.number().int().nonnegative().nullable(),
  releaseAt: isoDateTime,
  locked: z.boolean(),
  /** Null while locked, like everything else that could be opened. */
  tute: myTuteSchema.nullable(),
  progress: lessonProgressSchema.nullable(),
});
export type MyLessonSummary = z.infer<typeof myLessonSummarySchema>;

export const myClassLessonsResponseSchema = z.object({
  classId: z.uuid(),
  className: z.string(),
  teacherName: z.string().nullable(),
  /** The month these items belong to. */
  month: monthSchema,
  /**
   * Month tabs, newest first: months the student was enrolled in or paid for. `openCents` is what
   * is left to pay (null = no invoice yet).
   */
  months: z.array(
    z.object({
      month: monthSchema,
      unlocked: z.boolean(),
      openCents: z.number().int().nonnegative().nullable(),
    }),
  ),
  items: z.array(myLessonSummarySchema),
});
export type MyClassLessonsResponse = z.infer<typeof myClassLessonsResponseSchema>;

/** Only sent when the student may watch. Video needs a playback token on top (ADR 0010 §4). */
export const myLessonSchema = z.object({
  id: z.uuid(),
  classId: z.uuid(),
  className: z.string(),
  teacherName: z.string().nullable(),
  month: monthSchema,
  title: z.string(),
  notes: z.string().nullable(),
  source: z.enum(LESSON_SOURCES),
  access: z.enum(LESSON_ACCESS),
  durationSec: z.number().int().nonnegative().nullable(),
  youtubeId: z.string().nullable(),
  tute: myTuteSchema.nullable(),
  progress: lessonProgressSchema.nullable(),
  /** Monthly fee of the class, for "Join this class" (4c). */
  feeCents: z.number().int().nonnegative(),
  /** In this class this month. False → show "Join this class" next to a free preview (LES-07). */
  enrolled: z.boolean(),
});
export type MyLesson = z.infer<typeof myLessonSchema>;
