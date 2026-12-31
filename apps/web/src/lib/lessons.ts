import {
  createVideoLessonSchema,
  createYoutubeLessonSchema,
  listLessonsQuerySchema,
  TUTE_CONTENT_TYPE,
  tuteFileSchema,
  updateLessonSchema,
  type Lesson,
  type LessonAccess,
  type LessonSource,
  type LessonStatus,
  type TuteStatus,
} from '@remix/types/api';
import type { StatusTone } from '@remix/ui';
import { monthOptions } from './people';

/**
 * Pure helpers of the admin Lessons screens (LES-01…05): list query ↔ URL, the add/edit form
 * (strings in, API payload out), release times in Asia/Colombo, and file checks before an upload.
 */

// ---- list query -----------------------------------------------------------------------------

export type LessonsQuery = ReturnType<typeof listLessonsQuerySchema.parse>;
type SearchParams = Record<string, string | string[] | undefined>;
const QUERY_KEYS = ['q', 'classId', 'month', 'source'] as const;

/** The list query from `searchParams`; invalid values are dropped (a hand-edited URL still works). */
export function parseLessonsQuery(params: SearchParams): LessonsQuery {
  const picked: Record<string, string> = {};
  for (const key of QUERY_KEYS) {
    const raw = params[key];
    const value = Array.isArray(raw) ? raw[0] : raw;
    if (value) picked[key] = value;
  }
  const strict = listLessonsQuerySchema.safeParse(picked);
  if (strict.success) return strict.data;
  for (const issue of strict.error.issues) {
    const key = issue.path[0];
    if (typeof key === 'string') delete picked[key];
  }
  const retry = listLessonsQuerySchema.safeParse(picked);
  return retry.success ? retry.data : {};
}

export function lessonsHref(base: string, query: Partial<LessonsQuery>): string {
  const search = new URLSearchParams();
  for (const key of QUERY_KEYS) if (query[key]) search.set(key, query[key]);
  const qs = search.toString();
  return qs ? `${base}?${qs}` : base;
}

export const hasLessonFilters = (query: Partial<LessonsQuery>): boolean =>
  QUERY_KEYS.some((key) => Boolean(query[key]));

/** Half a year back to half a year ahead, plus `keep` when it lies outside. Newest first. */
export function lessonMonths(current: string, keep?: string): string[] {
  const [year = 0, month = 1] = current.split('-').map(Number);
  const start = new Date(Date.UTC(year, month - 7, 1)).toISOString().slice(0, 10);
  const months = monthOptions(start, 13);
  return [...new Set(keep ? [...months, keep] : months)].sort().reverse();
}

// ---- display --------------------------------------------------------------------------------

export const LESSON_TONE: Record<LessonStatus, StatusTone> = {
  uploading: 'info',
  processing: 'warning',
  scheduled: 'neutral',
  ready: 'success',
  failed: 'danger',
};
export const TUTE_TONE: Record<TuteStatus, StatusTone> = {
  uploading: 'info',
  processing: 'warning',
  ready: 'success',
  failed: 'danger',
};

/** Something on the server is still working on this lesson, so the list looks again by itself. */
export const isWorking = (l: Pick<Lesson, 'status' | 'tute'>): boolean =>
  l.status === 'processing' || l.tute?.status === 'processing';

/** `2202009` → `2.1 MB`. One decimal below 10, whole numbers above; never 0 for a file with content. */
export function fileSize(bytes: number): { value: number; unit: 'KB' | 'MB' | 'GB' } {
  const units = ['KB', 'MB', 'GB'] as const;
  let value = bytes / 1024;
  let i = 0;
  while (value >= 1000 && i < units.length - 1) {
    value /= 1024;
    i += 1;
  }
  const rounded = value < 10 ? Math.round(value * 10) / 10 : Math.round(value);
  return { value: bytes > 0 && i === 0 ? Math.max(Math.round(value), 1) : rounded, unit: units[i] ?? 'GB' };
}

// ---- release time ---------------------------------------------------------------------------

// Sri Lanka has no daylight saving time: Colombo is always UTC+05:30.
const COLOMBO_OFFSET_MS = 330 * 60_000;

/** An instant as the `datetime-local` text a person in Colombo would type. */
export const toLocalInput = (iso: string): string =>
  new Date(new Date(iso).getTime() + COLOMBO_OFFSET_MS).toISOString().slice(0, 16);

/** `2026-10-03T11:00` typed in Colombo → the UTC instant; `null` when it is not a date and time. */
export function fromLocalInput(text: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?$/.test(text)) return null;
  const at = new Date(`${text}${text.length === 16 ? ':00' : ''}+05:30`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

// ---- form -----------------------------------------------------------------------------------

export interface LessonFormValues {
  source: LessonSource;
  classId: string;
  month: string;
  title: string;
  notes: string;
  access: LessonAccess;
  /** `datetime-local` text in Colombo time. '' = as soon as it is ready. */
  releaseAt: string;
  youtubeUrl: string;
}
export type LessonField = keyof LessonFormValues | 'video' | 'tute';
/** A key under `lessons.form.errors`. */
export type LessonProblem =
  | 'required'
  | 'invalid'
  | 'archived'
  | 'youtube'
  | 'videoMissing'
  | 'videoType'
  | 'videoEmpty'
  | 'pdfMissing'
  | FileProblem;
export type LessonIssues = Partial<Record<LessonField, LessonProblem>>;

const details = (v: LessonFormValues) => ({
  classId: v.classId,
  month: v.month,
  title: v.title.trim(),
  notes: v.notes.trim() || null,
  ...(v.releaseAt ? { releaseAt: fromLocalInput(v.releaseAt) ?? 'invalid' } : {}),
});
/** YouTube has no `access`: it cannot be protected, so the API always makes it free. */
export const youtubePayload = (v: LessonFormValues) => ({ ...details(v), url: v.youtubeUrl.trim() });
export const lessonPayload = (v: LessonFormValues) => ({ ...details(v), access: v.access });

/** Checks a new lesson with the API's own schemas before anything is sent. */
export function newLessonIssues(
  values: LessonFormValues,
  files: { video: File | null; tute: File | null },
): LessonIssues {
  const issues: LessonIssues = {};
  const parsed =
    values.source === 'youtube'
      ? createYoutubeLessonSchema.safeParse(youtubePayload(values))
      : createVideoLessonSchema.safeParse(lessonPayload(values));
  if (!parsed.success) {
    for (const issue of parsed.error.issues) {
      const [path] = issue.path;
      if (path === 'url') issues.youtubeUrl = 'youtube';
      else if (path === 'title') issues.title = values.title.trim() ? 'invalid' : 'required';
      else if (path === 'classId') issues.classId = 'required';
      else if (path === 'month' || path === 'releaseAt' || path === 'notes') issues[path] = 'invalid';
    }
  }
  if (values.source === 'video') {
    const problem = files.video ? videoProblem(files.video) : 'videoMissing';
    if (problem) issues.video = problem;
  }
  if (files.tute) {
    const problem = tuteProblem(files.tute);
    if (problem) issues.tute = problem;
  } else if (values.source === 'pdf') issues.tute = 'pdfMissing';
  return issues;
}

export const valuesFromLesson = (l: Lesson): LessonFormValues => ({
  source: l.source,
  classId: l.classId,
  month: l.month,
  title: l.title,
  notes: l.notes ?? '',
  access: l.access,
  releaseAt: toLocalInput(l.releaseAt),
  youtubeUrl: '',
});

/** Only what changed, so two people editing different fields do not undo each other. */
export function lessonChanges(lesson: Lesson, values: LessonFormValues, now = new Date()) {
  const before = valuesFromLesson(lesson);
  return {
    ...(values.title.trim() !== before.title ? { title: values.title.trim() } : {}),
    ...(values.notes.trim() !== before.notes ? { notes: values.notes.trim() || null } : {}),
    ...(values.month !== before.month ? { month: values.month } : {}),
    ...(values.access !== before.access ? { access: values.access } : {}),
    ...(values.releaseAt !== before.releaseAt
      ? {
          // An emptied field means "publish now".
          releaseAt: values.releaseAt
            ? (fromLocalInput(values.releaseAt) ?? 'invalid')
            : now.toISOString(),
        }
      : {}),
  };
}

export function changeIssues(changes: ReturnType<typeof lessonChanges>): LessonIssues {
  const issues: LessonIssues = {};
  if (Object.keys(changes).length === 0) return issues;
  const parsed = updateLessonSchema.safeParse(changes);
  if (parsed.success) return issues;
  for (const { path } of parsed.error.issues) {
    const [field] = path;
    if (field === 'title') issues.title = changes.title ? 'invalid' : 'required';
    else if (field === 'month' || field === 'releaseAt' || field === 'notes') issues[field] = 'invalid';
  }
  return issues;
}

// ---- files ----------------------------------------------------------------------------------

export type FileProblem = 'pdfType' | 'pdfTooLarge' | 'pdfEmpty';

const VIDEO_EXTENSION = /\.(mp4|m4v|mov|mkv|webm|avi|wmv|mpe?g|ts|3gp)$/i;
export const VIDEO_ACCEPT = 'video/*,.mkv,.avi,.wmv,.ts';
export const TUTE_ACCEPT = `${TUTE_CONTENT_TYPE},.pdf`;

/** Only stops obvious mistakes; the video service decides what it can read. */
export function videoProblem(file: File): 'videoType' | 'videoEmpty' | null {
  if (file.size < 1) return 'videoEmpty';
  return file.type.startsWith('video/') || VIDEO_EXTENSION.test(file.name) ? null : 'videoType';
}

export function tuteProblem(file: File): FileProblem | null {
  if (!/\.pdf$/i.test(file.name)) return 'pdfType';
  if (file.size < 1) return 'pdfEmpty';
  return tuteFileSchema.safeParse(tuteFile(file)).success ? null : 'pdfTooLarge';
}

/** The name as the API accepts it: no slashes or control characters, at most 120 characters. */
export function tuteFile(file: File): { name: string; sizeBytes: number } {
  const stem = file.name
    .replace(/\.pdf$/i, '')
    .replace(/[\u0000-\u001f\u007f/\\]+/g, ' ')
    .trim()
    .slice(0, 116)
    .trim();
  return { name: `${stem || 'tute'}.pdf`, sizeBytes: file.size };
}

/** Views mean something once students can open the lesson, or could before it changed (LES-09). */
export const hasViews = (lesson: Pick<Lesson, 'status' | 'views'>): boolean =>
  lesson.status === 'ready' || lesson.views > 0;

/** Bytes as decimal GB, as video is sold: one decimal below 10. Null = something, but under 0.1. */
export function videoGb(bytes: number): number | null {
  const gb = bytes / 1e9;
  if (gb > 0 && gb < 0.05) return null;
  return gb < 9.95 ? Math.round(gb * 10) / 10 : Math.round(gb);
}
