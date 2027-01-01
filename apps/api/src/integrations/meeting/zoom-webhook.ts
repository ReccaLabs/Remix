import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import type { MeetingEvent, MeetingWebhook } from './meeting.provider';

/** Zoom prescribes no window; this one is ours (ADR 0011 §8). */
export const WEBHOOK_MAX_AGE_SEC = 300;
/** Losing a deauthorization would leave data behind, so a late retry of it still counts. */
export const DEAUTHORIZATION_MAX_AGE_SEC = 86_400;

const hmac = (secretToken: string, data: string | Buffer) =>
  createHmac('sha256', secretToken).update(data).digest('hex');

/** `x-zm-signature`: "v0=" and the HMAC-SHA256 of `v0:{timestamp}:{raw body}`. */
export function zoomWebhookSignature(
  rawBody: Buffer,
  timestamp: string,
  secretToken: string,
): string {
  return `v0=${hmac(secretToken, Buffer.concat([Buffer.from(`v0:${timestamp}:`), rawBody]))}`;
}

const id = z.string().min(1).max(200);
/** Zoom sends a meeting id as text in some events and as a number in others. */
const meetingId = z
  .union([z.string().regex(/^\d{9,15}$/), z.number().int().positive()])
  .transform(String);
const time = z.iso.datetime({ offset: true }).transform((v) => new Date(v));
/** Absent, null and empty all mean that Zoom does not know it. */
const maybe = z
  .string()
  .max(320)
  .nullish()
  .transform((v) => v || null);

const meeting = { host_id: id, id: meetingId, uuid: id };
const person = { user_id: id, registrant_id: maybe, email: maybe };
const inMeeting = <S extends z.ZodRawShape>(shape: S) =>
  z.object({ object: z.object({ ...meeting, ...shape }) });

const envelopeSchema = z.object({ event: z.string(), payload: z.unknown() });
const challengeSchema = z.object({ plainToken: z.string().min(1).max(500) });
const startedSchema = inMeeting({ start_time: time });
const endedSchema = inMeeting({ end_time: time });
const joinedSchema = inMeeting({ participant: z.object({ ...person, join_time: time }) });
const leftSchema = inMeeting({ participant: z.object({ ...person, leave_time: time }) });
const deauthorizedSchema = z.object({ user_id: id, account_id: id, deauthorization_time: time });

type MeetingObject = { host_id: string; id: string; uuid: string };
const where = (o: MeetingObject) => ({ hostId: o.host_id, meetingId: o.id, instanceId: o.uuid });
const who = (p: { user_id: string; registrant_id: string | null; email: string | null }) => ({
  visitId: p.user_id,
  registrantId: p.registrant_id,
  email: p.email,
});

/** The event in our words, or null when it is not one we use or not in the documented shape. */
function readEvent(name: string, payload: unknown): MeetingEvent | null {
  switch (name) {
    case 'meeting.started': {
      const o = startedSchema.safeParse(payload).data?.object;
      return o ? { type: 'started', ...where(o), at: o.start_time } : null;
    }
    case 'meeting.ended': {
      const o = endedSchema.safeParse(payload).data?.object;
      return o ? { type: 'ended', ...where(o), at: o.end_time } : null;
    }
    case 'meeting.participant_joined': {
      const o = joinedSchema.safeParse(payload).data?.object;
      if (!o) return null;
      return { type: 'joined', ...where(o), ...who(o.participant), at: o.participant.join_time };
    }
    case 'meeting.participant_left': {
      const o = leftSchema.safeParse(payload).data?.object;
      if (!o) return null;
      return { type: 'left', ...where(o), ...who(o.participant), at: o.participant.leave_time };
    }
    case 'app_deauthorized': {
      const p = deauthorizedSchema.safeParse(payload).data;
      if (!p) return null;
      const { user_id: userId, account_id: accountId, deauthorization_time: at } = p;
      return { type: 'deauthorized', userId, accountId, at };
    }
    default:
      return null;
  }
}

/**
 * ADR 0011 §8. The body is parsed only after the signature matched, and the signed timestamp limits
 * how long a copied request can be sent again. Names and topics are never read out of it.
 */
export function readZoomWebhook(
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
  secretToken: string,
  nowMs: number,
): MeetingWebhook {
  const given = headers['x-zm-signature'];
  const timestamp = headers['x-zm-request-timestamp'];
  if (
    typeof given !== 'string' ||
    !/^v0=[0-9a-f]{64}$/.test(given) ||
    typeof timestamp !== 'string' ||
    !/^\d{10}$/.test(timestamp)
  )
    return { kind: 'invalid' };
  const expected = zoomWebhookSignature(rawBody, timestamp, secretToken);
  if (!timingSafeEqual(Buffer.from(given), Buffer.from(expected))) return { kind: 'invalid' };

  const age = nowMs / 1000 - Number(timestamp);
  if (age < -WEBHOOK_MAX_AGE_SEC || age > DEAUTHORIZATION_MAX_AGE_SEC) return { kind: 'invalid' };

  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { kind: 'ignored' };
  }
  const envelope = envelopeSchema.safeParse(json).data;
  if (age > WEBHOOK_MAX_AGE_SEC && envelope?.event !== 'app_deauthorized')
    return { kind: 'invalid' };
  if (!envelope) return { kind: 'ignored' };

  if (envelope.event === 'endpoint.url_validation') {
    const plainToken = challengeSchema.safeParse(envelope.payload).data?.plainToken;
    if (!plainToken) return { kind: 'ignored' };
    return {
      kind: 'challenge',
      response: { plainToken, encryptedToken: hmac(secretToken, plainToken) },
    };
  }
  const event = readEvent(envelope.event, envelope.payload);
  return event ? { kind: 'event', event } : { kind: 'ignored' };
}
