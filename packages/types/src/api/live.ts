import { z } from 'zod';
import {
  attendanceTotalsSchema,
  classSessionSchema,
  sessionDateSchema,
  sessionTimeSchema,
} from './attendance';
import { CLASS_PLACES } from './classes';
import { isoDateTime, monthSchema, pageMetaSchema, pageQuerySchema } from './common';
import { ZOOM_CONNECTION_STATES } from './zoom';

/**
 * Phase 5 — live classes. Rules: ADR 0011; `canAccess` (ADR 0008) decides who may join. A join link
 * leaves the API only through `joinLive`, a host link only through `startLive`. No list and no
 * detail has a field for either.
 */

/** The join button opens this long before the start. Checked by the API on its own clock. */
export const JOIN_OPENS_MINUTES = 10;

export const joinOpensAt = (startsAt: Date): Date =>
  new Date(startsAt.getTime() - JOIN_OPENS_MINUTES * 60_000);

// ----- Staff (LIV-02/03) ---------------------------------------------------------------------

export const LIVE_RANGES = ['this_week', 'next_week', 'past'] as const;
export type LiveRange = (typeof LIVE_RANGES)[number];

/** Worked out from the clock, the session and Zoom's events. */
export const LIVE_STATES = ['scheduled', 'live', 'ended', 'cancelled'] as const;
export type LiveState = (typeof LIVE_STATES)[number];

/**
 * The Zoom side of a session. `pending`: the meeting is made 14 days before the class; `ready`;
 * `failed`: Zoom refused and we keep trying; `not_connected`: no working Zoom connection.
 */
export const LIVE_MEETING_STATES = ['pending', 'ready', 'failed', 'not_connected'] as const;
export type LiveMeetingState = (typeof LIVE_MEETING_STATES)[number];

export const listLiveQuerySchema = pageQuerySchema.extend({
  range: z.enum(LIVE_RANGES).default('this_week'),
  classId: z.uuid().optional(),
});
export type ListLiveQuery = z.input<typeof listLiveQuerySchema>;

export const liveSessionSchema = classSessionSchema.extend({
  state: z.enum(LIVE_STATES),
  meeting: z.enum(LIVE_MEETING_STATES),
  /** Students who may join: enrolled and paid. */
  invited: z.number().int().nonnegative(),
  /** Inside right now ("Live · 148 in"). Null unless live. */
  inside: z.number().int().nonnegative().nullable(),
  /** Null until the class is over and counted. */
  totals: attendanceTotalsSchema.nullable(),
  /** Part of a weekly repeat. */
  repeats: z.boolean(),
});
export type LiveSession = z.infer<typeof liveSessionSchema>;

export const listLiveResponseSchema = pageMetaSchema.extend({
  connection: z.enum(ZOOM_CONNECTION_STATES),
  /** Seats of one meeting in the connected Zoom plan: warn when `invited` is higher. */
  capacity: z.number().int().positive().nullable(),
  items: z.array(liveSessionSchema),
});
export type ListLiveResponse = z.infer<typeof listLiveResponseSchema>;

const durationMinutes = z.number().int().min(15).max(600);

/**
 * LIV-03. Students who paid are always registered, and always as "Name · BR-number"; there is
 * nothing to switch off (ADR 0011 §4–6). `repeatWeekly` = the same weekday until `repeatUntil`, or
 * until it is cancelled. The API refuses a start in the past and an overlap with another live class.
 */
export const scheduleLiveSchema = z
  .strictObject({
    classId: z.uuid(),
    date: sessionDateSchema,
    startTime: sessionTimeSchema,
    durationMinutes,
    repeatWeekly: z.boolean().default(false),
    repeatUntil: sessionDateSchema.nullable().default(null),
  })
  .refine((v) => v.repeatUntil === null || v.repeatWeekly, {
    message: 'Only a weekly class has an end date',
    path: ['repeatUntil'],
  })
  .refine((v) => v.repeatUntil === null || v.repeatUntil >= v.date, {
    message: 'The end date is before the first class',
    path: ['repeatUntil'],
  });
export type ScheduleLiveRequest = z.input<typeof scheduleLiveSchema>;

/** One date only. Links stay valid. A repeat is changed by cancelling the rest and starting anew. */
export const updateLiveSchema = z
  .strictObject({
    date: sessionDateSchema.optional(),
    startTime: sessionTimeSchema.optional(),
    durationMinutes: durationMinutes.optional(),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), 'Nothing to change');
export type UpdateLiveRequest = z.input<typeof updateLiveSchema>;

export const CANCEL_SCOPES = ['this', 'this_and_later'] as const;

/** Nobody becomes absent and no SMS is sent for a cancelled class. */
export const cancelLiveSchema = z.strictObject({
  scope: z.enum(CANCEL_SCOPES).default('this'),
  /** Shown to students. */
  reason: z
    .string()
    .trim()
    .min(1)
    .max(200)
    .refine((v) => !v.includes('\u0000'), 'Use plain text')
    .nullable()
    .default(null),
});
export type CancelLiveRequest = z.input<typeof cancelLiveSchema>;

/**
 * A fresh host link for staff with `live.write` on this class. Whoever opens it is the host of the
 * institute's Zoom account, so it is fetched per click, audited, and never stored, cached or logged.
 */
export const startLiveResponseSchema = z.object({ hostUrl: z.url({ protocol: /^https$/ }) });
export type StartLiveResponse = z.infer<typeof startLiveResponseSchema>;

// ----- Student (LIV-04/05) -------------------------------------------------------------------

/**
 * What the student can do now. `hall`: nothing to join; `not_paid`: pay the month first;
 * `upcoming`: joining opens at `joinOpensAt`; `open`: ask for the link; `ended`; `cancelled`.
 */
export const MY_LIVE_STATES = [
  'hall',
  'not_paid',
  'upcoming',
  'open',
  'ended',
  'cancelled',
] as const;
export type MyLiveState = (typeof MY_LIVE_STATES)[number];

export const MY_LIVE_RANGES = ['today', 'upcoming', 'past'] as const;
export const myLiveQuerySchema = z.strictObject({
  range: z.enum(MY_LIVE_RANGES).default('today'),
});
export type MyLiveQuery = z.input<typeof myLiveQuerySchema>;

/** Never add a link here, of any kind: `live.test.ts` refuses it. */
export const myLiveSessionSchema = z.object({
  id: z.uuid(),
  classId: z.uuid(),
  className: z.string(),
  teacherName: z.string().nullable(),
  place: z.enum(CLASS_PLACES),
  hallName: z.string().nullable(),
  startsAt: isoDateTime,
  durationMinutes: z.number().int().positive(),
  joinOpensAt: isoDateTime,
  state: z.enum(MY_LIVE_STATES),
  /** The teacher started the meeting ("Live now · 148 joined"); null otherwise. */
  inside: z.number().int().nonnegative().nullable(),
  /** The month to pay when `not_paid`. */
  month: monthSchema,
  cancelReason: z.string().nullable(),
});
export type MyLiveSession = z.infer<typeof myLiveSessionSchema>;

export const myLiveResponseSchema = z.object({
  /** "You'll join as Nimali Perera · BR-1042". */
  joinName: z.string(),
  items: z.array(myLiveSessionSchema),
});
export type MyLiveResponse = z.infer<typeof myLiveResponseSchema>;

/**
 * LIV-05 — the student's personal link. `preparing`: just paid, ask again after `retryAfterSec`.
 * Refusals: 403 `PAYMENT_REQUIRED`, 409 `JOIN_NOT_OPEN` (too early), 409 `CONFLICT` (ended or
 * cancelled), 503 `MEETING_PROVIDER_UNAVAILABLE`, 404 for everything else. Never cache or log it.
 */
export const joinLiveResponseSchema = z.discriminatedUnion('state', [
  z.object({ state: z.literal('preparing'), retryAfterSec: z.number().int().positive() }),
  z.object({ state: z.literal('ready'), joinUrl: z.url({ protocol: /^https$/ }) }),
]);
export type JoinLiveResponse = z.infer<typeof joinLiveResponseSchema>;
