import { and, count, eq, ne, sql } from 'drizzle-orm';
import { schema, type Tx } from '@remix/db';

const { classSessions, liveRegistrants, liveSessions } = schema;

/**
 * Transaction locks of one institute's live classes. Always taken in this order, and before the
 * Zoom secret row (`ZoomTokenService.lock`): `schedule` (who writes sessions), then `sync` (who
 * talks to Zoom about them).
 */
export async function lockSchedule(tx: Tx, tenantId: string): Promise<void> {
  await advisory(tx, `live-schedule:${tenantId}`);
}

export async function lockSync(tx: Tx, tenantId: string): Promise<void> {
  await advisory(tx, `live-sync:${tenantId}`);
}

/** Both, for a change of the Zoom connection: nothing is scheduled or synced meanwhile. */
export async function lockLive(tx: Tx, tenantId: string): Promise<void> {
  await lockSchedule(tx, tenantId);
  await lockSync(tx, tenantId);
}

async function advisory(tx: Tx, key: string): Promise<void> {
  await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
}

/** True while the class is scheduled and has not ended at `now`. */
export const notOver = (now: Date) =>
  sql`${classSessions.status} = 'scheduled' and ${classSessions.startsAt}
    + ${classSessions.durationMinutes} * interval '1 minute' > ${now.toISOString()}::timestamptz`;

const sessionOfLive = and(
  eq(classSessions.tenantId, liveSessions.tenantId),
  eq(classSessions.id, liveSessions.sessionId),
);

/** Live classes that lose their Zoom meeting on disconnect (LIV-09). */
export async function upcomingZoomClasses(tx: Tx, now: Date): Promise<number> {
  const [row] = await tx
    .select({ n: count() })
    .from(liveSessions)
    .innerJoin(classSessions, sessionOfLive)
    .where(notOver(now));
  return row?.n ?? 0;
}

/** Upcoming live classes that have a meeting at Zoom. */
export function upcomingMeetings(tx: Tx, now: Date) {
  return tx
    .select({ meetingId: liveSessions.meetingId, connectionId: liveSessions.connectionId })
    .from(liveSessions)
    .innerJoin(classSessions, sessionOfLive)
    .where(and(notOver(now), sql`${liveSessions.meetingId} is not null`));
}

const noLink = { linkCiphertext: null, linkNonce: null, keyId: null } as const;
const noMeeting = {
  connectionId: null,
  meetingId: null,
  meetingState: 'pending',
  meetingStartsAt: null,
  meetingDuration: null,
} as const;

/** Erase links before Zoom is asked to delete: our side stops working at once. */
export async function withdrawLink(tx: Tx, registrantRowId: string): Promise<void> {
  await tx
    .update(liveRegistrants)
    .set({ ...noLink, state: 'removing' })
    .where(eq(liveRegistrants.id, registrantRowId));
}

/** The meeting of one live class is gone: its registrations are worth nothing. */
export async function forgetMeeting(tx: Tx, liveSessionId: string): Promise<void> {
  await tx
    .update(liveRegistrants)
    .set({ ...noLink, registrantId: null, alias: null, state: 'removed' })
    .where(eq(liveRegistrants.liveSessionId, liveSessionId));
  await tx.update(liveSessions).set(noMeeting).where(eq(liveSessions.id, liveSessionId));
}

/**
 * The Zoom account is gone (disconnect, deauthorization, another account): every meeting id,
 * registrant id, alias and link goes. Classes, sessions and attendance stay (ADR 0011 §8).
 */
export async function eraseZoomData(tx: Tx): Promise<void> {
  await tx
    .update(liveRegistrants)
    .set({ ...noLink, registrantId: null, alias: null, state: 'removed' })
    .where(
      sql`${liveRegistrants.state} <> 'removed' or ${liveRegistrants.registrantId} is not null
        or ${liveRegistrants.alias} is not null`,
    );
  await tx
    .update(liveSessions)
    .set(noMeeting)
    .where(
      sql`${liveSessions.meetingId} is not null or ${ne(liveSessions.meetingState, 'pending')}`,
    );
}
