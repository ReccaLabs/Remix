import { randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import { monthStart } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import { MeetingProviderError } from '../../integrations/meeting/meeting.provider';
import { MEETING_CALLS, type MeetingCalls } from '../../integrations/meeting/zoom-meetings';
import { SecretBox } from '../../integrations/secret-box';
import { DB } from '../db/db.module';
import { paidStudentIds } from '../fees/access';
import { activeConnection } from '../zoom/zoom-tokens.service';
import { forgetMeeting, lockSync, notOver, withdrawLink } from './live-data';
import { sealLink } from './live-link';
import { topUpSeries } from './series';

const {
  classes,
  classSessions,
  enrollments,
  liveRegistrants,
  liveSessions,
  students,
  tenantUsers,
  payments,
} = schema;

/** A meeting is made this long before its class (ADR 0011 §5). */
export const MEETING_AHEAD_DAYS = 14;
/** The 10-minute sweep looks this far; the daily one at everything with a meeting to make. */
const SWEEP_AHEAD_HOURS = 24;
/** Random aliases, never a real address; the domain accepts no mail (ADR 0011 §3). */
export const ALIAS_DOMAIN = 'nomail.remix.lk';
const DAY_MS = 86_400_000;

const newAlias = () => `r-${randomBytes(13).toString('hex')}@${ALIAS_DOMAIN}`;

interface StepState {
  /** Add only this student: somebody who just paid should not wait for the whole class. */
  studentId: string | undefined;
  /** Students and registrations Zoom refused in this run. */
  skip: Set<string>;
  goneSeen: boolean;
}

/**
 * Makes Zoom match ReMix: one meeting per live class, one registration per enrolled student who has
 * paid (`canAccess`, ADR 0008), nobody else. Every step is one short transaction under the
 * institute's sync lock with at most one Zoom call, and reads the state again, so two syncs at
 * once make one meeting and one registration. Nothing of the answer of `canAccess` is stored.
 */
@Injectable()
export class LiveSyncService {
  private readonly logger = new Logger('LiveSync');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEETING_CALLS) private readonly meetings: MeetingCalls,
    private readonly secrets: SecretBox,
  ) {}

  /**
   * Syncs one live class. Rejects with {@link MeetingProviderError} when a retry is worth it;
   * whatever was done before stays done.
   */
  async session(
    tenantId: string,
    liveSessionId: string,
    options: { studentId?: string } = {},
  ): Promise<void> {
    const state: StepState = { studentId: options.studentId, skip: new Set(), goneSeen: false };
    for (let i = 0; i < 6000; i++) {
      // The error is carried out of the transaction: throwing inside would also undo the links
      // that were just erased.
      const result = await withTenant(this.db, tenantId, async (tx) => {
        await lockSync(tx, tenantId);
        return this.step(tx, tenantId, liveSessionId, state);
      });
      if (result instanceof MeetingProviderError) throw result;
      if (!result) return;
    }
  }

  /** The 10-minute sweep (`near`) and the daily one. */
  async tenant(tenantId: string, reach: 'near' | 'all'): Promise<void> {
    const now = this.clock.now();
    const ahead = reach === 'near' ? SWEEP_AHEAD_HOURS * 3_600_000 : MEETING_AHEAD_DAYS * DAY_MS;
    const soon = new Date(now.getTime() + ahead).toISOString();
    const horizon = new Date(now.getTime() + MEETING_AHEAD_DAYS * DAY_MS).toISOString();
    const ids = await withTenant(this.db, tenantId, async (tx) => {
      const rows = await tx.execute<{ id: string }>(sql`
        select l.id from public.live_sessions l
        join public.class_sessions s on s.tenant_id = l.tenant_id and s.id = l.session_id
        where (s.status = 'cancelled' and (l.meeting_id is not null or exists (
            select 1 from public.live_registrants r where r.tenant_id = l.tenant_id
              and r.live_session_id = l.id and r.state <> 'removed')))
          or (s.status = 'scheduled'
            and s.starts_at + s.duration_minutes * interval '1 minute' > ${now.toISOString()}::timestamptz
            and (s.starts_at <= ${soon}::timestamptz
              or (l.meeting_id is null and s.starts_at <= ${horizon}::timestamptz)
              or (l.meeting_id is not null and (l.meeting_starts_at <> s.starts_at
                or l.meeting_duration <> s.duration_minutes))))
        order by s.starts_at, l.id`);
      return rows.rows.map((r) => r.id);
    });
    await this.each(tenantId, ids);
  }

  /** Once a day: new dates of the weekly repeats, then everything. */
  async daily(tenantId: string): Promise<void> {
    await withTenant(this.db, tenantId, (tx) => topUpSeries(tx, tenantId, this.clock.now()));
    await this.tenant(tenantId, 'all');
  }

  /** A payment was committed: register the payer for the classes that are coming. */
  async payment(tenantId: string, paymentId: string): Promise<void> {
    const studentId = await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ studentId: payments.studentId })
        .from(payments)
        .where(eq(payments.id, paymentId));
      return row?.studentId;
    });
    if (studentId) await this.student(tenantId, studentId);
  }

  /** Registers one student for one live class, or for all their coming ones. */
  async student(tenantId: string, studentId: string, liveSessionId?: string): Promise<void> {
    const now = this.clock.now();
    const horizon = new Date(now.getTime() + MEETING_AHEAD_DAYS * DAY_MS);
    const ids = liveSessionId
      ? [liveSessionId]
      : await withTenant(this.db, tenantId, async (tx) => {
          const rows = await tx
            .selectDistinct({ id: liveSessions.id, startsAt: classSessions.startsAt })
            .from(liveSessions)
            .innerJoin(
              classSessions,
              and(
                eq(classSessions.tenantId, liveSessions.tenantId),
                eq(classSessions.id, liveSessions.sessionId),
              ),
            )
            .innerJoin(
              enrollments,
              and(
                eq(enrollments.tenantId, classSessions.tenantId),
                eq(enrollments.classId, classSessions.classId),
                eq(enrollments.studentId, studentId),
              ),
            )
            .where(
              and(
                notOver(now),
                sql`${classSessions.startsAt} <= ${horizon.toISOString()}::timestamptz`,
              ),
            )
            .orderBy(asc(classSessions.startsAt), asc(liveSessions.id));
          return rows.map((r) => r.id);
        });
    await this.each(tenantId, ids, { studentId });
  }

  private async each(
    tenantId: string,
    ids: readonly string[],
    options: { studentId?: string } = {},
  ): Promise<void> {
    for (const id of ids) {
      try {
        await this.session(tenantId, id, options);
      } catch (error) {
        // Only the owner can fix this, and asking again for the next class changes nothing.
        if (error instanceof MeetingProviderError && error.reason === 'reconnect') return;
        throw error;
      }
    }
  }

  /** One change. True while there may be more to do. */
  private async step(
    tx: Tx,
    tenantId: string,
    liveSessionId: string,
    state: StepState,
  ): Promise<boolean | MeetingProviderError> {
    const [row] = await tx
      .select({ live: liveSessions, session: classSessions, className: classes.name })
      .from(liveSessions)
      .innerJoin(
        classSessions,
        and(
          eq(classSessions.tenantId, liveSessions.tenantId),
          eq(classSessions.id, liveSessions.sessionId),
        ),
      )
      .innerJoin(
        classes,
        and(eq(classes.tenantId, classSessions.tenantId), eq(classes.id, classSessions.classId)),
      )
      .where(eq(liveSessions.id, liveSessionId));
    if (!row) return false;
    const { live, session, className } = row;
    const now = this.clock.now();
    const cancelled = session.status === 'cancelled';
    const endsAt = session.startsAt.getTime() + session.durationMinutes * 60_000;
    // An ended meeting is left alone: its list of visits is read later (track 5-E).
    if (!cancelled && endsAt <= now.getTime()) return false;

    const registrations = await tx
      .select({
        id: liveRegistrants.id,
        studentId: liveRegistrants.studentId,
        registrantId: liveRegistrants.registrantId,
        state: liveRegistrants.state,
      })
      .from(liveRegistrants)
      .where(eq(liveRegistrants.liveSessionId, live.id))
      .orderBy(asc(liveRegistrants.studentId));
    const desired = cancelled
      ? new Map<string, { displayName: string; studentNo: string }>()
      : await this.desired(tx, session.classId, monthStart(session.startsAt));
    for (const r of registrations) {
      if (r.state === 'registered' && !desired.has(r.studentId)) {
        await withdrawLink(tx, r.id);
        r.state = 'removing';
      }
    }

    const connection = await activeConnection(tx);
    if (cancelled && !live.meetingId) {
      if (registrations.length > 0) await forgetMeeting(tx, live.id);
      return false;
    }
    if (connection?.status !== 'connected') return false;
    // A meeting of an earlier connection is unreachable with these tokens.
    if (live.meetingId && live.connectionId !== connection.id) {
      await forgetMeeting(tx, live.id);
      return true;
    }
    const target = {
      tenantId,
      connection: { provider: 'zoom', connectionId: connection.id },
    } as const;
    const schedule = {
      startAt: session.startsAt,
      durationMinutes: session.durationMinutes,
      timezone: 'Asia/Colombo',
    } as const;

    let onRefused: () => Promise<boolean> = () => Promise.resolve(false);
    try {
      if (!live.meetingId) {
        if (session.startsAt.getTime() - now.getTime() > MEETING_AHEAD_DAYS * DAY_MS) return false;
        onRefused = async () => {
          await tx
            .update(liveSessions)
            .set({ meetingState: 'failed' })
            .where(eq(liveSessions.id, live.id));
          return false;
        };
        const { meetingId } = await this.meetings.createMeeting({
          ...target,
          topic: className,
          schedule,
        });
        await tx
          .update(liveSessions)
          .set({
            connectionId: connection.id,
            meetingId,
            meetingState: 'ready',
            meetingStartsAt: session.startsAt,
            meetingDuration: session.durationMinutes,
          })
          .where(eq(liveSessions.id, live.id));
        return true;
      }
      const meeting = { ...target, meetingId: live.meetingId };
      if (cancelled) {
        await this.meetings.deleteMeeting(meeting);
        await forgetMeeting(tx, live.id);
        return false;
      }
      if (
        live.meetingStartsAt?.getTime() !== session.startsAt.getTime() ||
        live.meetingDuration !== session.durationMinutes
      ) {
        await this.meetings.updateMeeting({ ...meeting, topic: className, schedule });
        await tx
          .update(liveSessions)
          .set({ meetingStartsAt: session.startsAt, meetingDuration: session.durationMinutes })
          .where(eq(liveSessions.id, live.id));
        return true;
      }
      const removing = registrations.find((r) => r.state === 'removing' && !state.skip.has(r.id));
      if (removing) {
        onRefused = () => {
          state.skip.add(removing.id);
          return Promise.resolve(true);
        };
        if (removing.registrantId)
          await this.meetings.removeRegistrant({
            ...meeting,
            registrantId: removing.registrantId,
          });
        await tx
          .update(liveRegistrants)
          .set({ state: 'removed' })
          .where(eq(liveRegistrants.id, removing.id));
        return true;
      }
      const registered = new Set(
        registrations.filter((r) => r.state === 'registered').map((r) => r.studentId),
      );
      const next = [...desired].find(
        ([id]) =>
          !registered.has(id) &&
          !state.skip.has(id) &&
          (state.studentId === undefined || state.studentId === id),
      );
      if (!next) return false;
      const [studentId, person] = next;
      onRefused = () => {
        state.skip.add(studentId);
        return Promise.resolve(true);
      };
      const alias = newAlias();
      const added = await this.meetings.addRegistrant({
        ...meeting,
        firstName: person.displayName.slice(0, 64),
        lastName: `· ${person.studentNo}`,
        email: alias,
      });
      const sealed = sealLink(
        this.secrets,
        tenantId,
        { liveSessionId: live.id, studentId, registrantId: added.registrantId },
        added.joinUrl,
      );
      // Raw: Drizzle would also insert `id`, which the app role is not granted.
      await tx.execute(sql`insert into public.live_registrants
        (tenant_id, live_session_id, student_id, registrant_id, alias, link_ciphertext, link_nonce, key_id, state)
        values (${tenantId}, ${live.id}, ${studentId}, ${added.registrantId}, ${alias},
          ${sealed.secretCiphertext}, ${sealed.secretNonce}, ${sealed.keyId}, 'registered')
        on conflict (tenant_id, live_session_id, student_id) do update set
          registrant_id = excluded.registrant_id, alias = excluded.alias,
          link_ciphertext = excluded.link_ciphertext, link_nonce = excluded.link_nonce,
          key_id = excluded.key_id, state = excluded.state`);
      return true;
    } catch (error) {
      if (!(error instanceof MeetingProviderError)) throw error;
      // Operation and reason only.
      this.logger.warn({ tenantId, liveSessionId }, error.message);
      if (error.reason === 'refused') return onRefused();
      // Deleted inside Zoom: make it again, once per run.
      if (error.reason === 'not_found' && !state.goneSeen) {
        state.goneSeen = true;
        await forgetMeeting(tx, live.id);
        return true;
      }
      return error;
    }
  }

  /** Enrolled in that month, not archived, and paid: the students who may join. */
  private async desired(tx: Tx, classId: string, month: string) {
    const rows = await tx
      .selectDistinct({
        studentId: students.userId,
        studentNo: students.studentNo,
        displayName: tenantUsers.displayName,
      })
      .from(enrollments)
      .innerJoin(
        students,
        and(
          eq(students.tenantId, enrollments.tenantId),
          eq(students.userId, enrollments.studentId),
        ),
      )
      .innerJoin(
        tenantUsers,
        and(eq(tenantUsers.tenantId, students.tenantId), eq(tenantUsers.id, students.userId)),
      )
      .where(
        and(
          eq(enrollments.classId, classId),
          isNull(students.archivedAt),
          sql`${enrollments.fromMonth} <= ${month}`,
          sql`(${enrollments.toMonth} is null or ${enrollments.toMonth} >= ${month})`,
        ),
      )
      .orderBy(asc(students.userId));
    const paid = await paidStudentIds(tx, classId, month);
    return new Map(rows.filter((r) => paid.has(r.studentId)).map((r) => [r.studentId, r]));
  }
}
