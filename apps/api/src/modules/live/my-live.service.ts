import { Inject, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, isNotNull, lt, or, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import {
  joinOpensAt,
  type JoinLiveResponse,
  type MyLiveQuery,
  type MyLiveResponse,
  type MyLiveSession,
} from '@remix/types/api';
import { AppException } from '../../common/errors/app-exception';
import {
  addDays,
  BUSINESS_TIME_ZONE,
  calendarDate,
  monthStart,
} from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import { SecretBox } from '../../integrations/secret-box';
import { conflict } from '../attendance/sessions.service';
import { DB } from '../db/db.module';
import { monthAccess } from '../fees/access';
import { activeConnection } from '../zoom/zoom-tokens.service';
import { openLink } from './live-link';
import { LiveQueue } from './live-queue';
import { SERIES_AHEAD_DAYS } from './series';

const {
  classes,
  classSessions,
  enrollments,
  halls,
  liveRegistrants,
  liveSessions,
  students,
  tenantUsers,
} = schema;

const PAST_DAYS = 60;
const PAST_LIMIT = 50;
const RETRY_AFTER_SEC = 5;

const notFound = () => new AppException('NOT_FOUND', 404, 'Class not found');
const zoomDown = () =>
  new AppException('MEETING_PROVIDER_UNAVAILABLE', 503, 'Zoom is not available. Try again.');

/** The student is enrolled in the class in the Colombo month the session starts in. */
const enrolledThatMonth = (studentId: string) =>
  sql`exists (select 1 from ${enrollments} e where e.tenant_id = ${classSessions.tenantId}
    and e.class_id = ${classSessions.classId} and e.student_id = ${studentId}::uuid
    and e.from_month <= date_trunc('month', ${classSessions.startsAt} at time zone ${BUSINESS_TIME_ZONE})::date
    and (e.to_month is null or e.to_month >= date_trunc('month', ${classSessions.startsAt} at time zone ${BUSINESS_TIME_ZONE})::date))`;

const liveOfSession = and(
  eq(liveSessions.tenantId, classSessions.tenantId),
  eq(liveSessions.sessionId, classSessions.id),
);

/** LIV-04/05 — a student's live classes and the only way to a join link. */
@Injectable()
export class MyLiveService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly secrets: SecretBox,
    private readonly queue: LiveQueue,
  ) {}

  list(tenantId: string, studentId: string, query: MyLiveQuery): Promise<MyLiveResponse> {
    const now = this.clock.now();
    const today = calendarDate(now);
    const midnight = (date: string) =>
      sql`(${date}::date::timestamp at time zone ${BUSINESS_TIME_ZONE})`;
    const range = query.range ?? 'today';
    const when =
      range === 'today'
        ? and(
            gte(classSessions.startsAt, midnight(today)),
            lt(classSessions.startsAt, midnight(addDays(today, 1))),
          )
        : range === 'upcoming'
          ? and(
              gte(classSessions.startsAt, midnight(addDays(today, 1))),
              lt(classSessions.startsAt, midnight(addDays(today, SERIES_AHEAD_DAYS + 1))),
            )
          : and(
              gte(classSessions.startsAt, midnight(addDays(today, -PAST_DAYS))),
              lt(classSessions.startsAt, midnight(today)),
            );
    return withTenant(this.db, tenantId, async (tx) => {
      const me = await this.me(tx, studentId);
      const rows = await tx
        .select({
          session: classSessions,
          live: { id: liveSessions.id, cancelReason: liveSessions.cancelReason },
          className: classes.name,
          teacherName: tenantUsers.displayName,
          hallName: halls.name,
        })
        .from(classSessions)
        .innerJoin(
          classes,
          and(eq(classes.tenantId, classSessions.tenantId), eq(classes.id, classSessions.classId)),
        )
        .leftJoin(liveSessions, liveOfSession)
        .leftJoin(halls, and(eq(halls.tenantId, classes.tenantId), eq(halls.id, classes.hallId)))
        .leftJoin(
          tenantUsers,
          and(eq(tenantUsers.tenantId, classes.tenantId), eq(tenantUsers.id, classes.teacherId)),
        )
        .where(
          and(
            when,
            enrolledThatMonth(studentId),
            or(isNotNull(liveSessions.id), eq(classSessions.place, 'hall')),
          ),
        )
        .orderBy(
          range === 'past' ? desc(classSessions.startsAt) : asc(classSessions.startsAt),
          asc(classSessions.id),
        )
        .limit(range === 'past' ? PAST_LIMIT : 200);

      const access = new Map<string, Awaited<ReturnType<typeof monthAccess>>>();
      const items: MyLiveSession[] = [];
      for (const { session, live, className, teacherName, hallName } of rows) {
        const month = monthStart(session.startsAt);
        let months = access.get(session.classId);
        if (!months) {
          months = await monthAccess(tx, studentId, session.classId);
          access.set(session.classId, months);
        }
        const opensAt = joinOpensAt(session.startsAt);
        const ended =
          session.startsAt.getTime() + session.durationMinutes * 60_000 <= now.getTime();
        const state =
          session.status === 'cancelled'
            ? 'cancelled'
            : ended
              ? 'ended'
              : !live?.id
                ? 'hall'
                : !months.get(month)?.unlocked
                  ? 'not_paid'
                  : now < opensAt
                    ? 'upcoming'
                    : 'open';
        items.push({
          id: session.id,
          classId: session.classId,
          className,
          teacherName,
          place: session.place,
          hallName,
          startsAt: session.startsAt.toISOString(),
          durationMinutes: session.durationMinutes,
          joinOpensAt: opensAt.toISOString(),
          state,
          inside: null,
          month,
          cancelReason: state === 'cancelled' ? (live?.cancelReason ?? null) : null,
        });
      }
      return { joinName: `${me.displayName} · ${me.studentNo}`, items };
    });
  }

  /**
   * The student's own link, and nothing but that. Order of the checks: theirs at all (404), still
   * on (409), paid (403, asked of `canAccess` now), not too early (409), then the link.
   */
  async join(tenantId: string, studentId: string, sessionId: string): Promise<JoinLiveResponse> {
    const now = this.clock.now();
    const found = await withTenant(this.db, tenantId, async (tx) => {
      await this.me(tx, studentId);
      const [row] = await tx
        .select({ session: classSessions, liveSessionId: liveSessions.id })
        .from(classSessions)
        .innerJoin(liveSessions, liveOfSession)
        .where(and(eq(classSessions.id, sessionId), enrolledThatMonth(studentId)));
      if (!row) throw notFound();
      const { session, liveSessionId } = row;
      if (session.status === 'cancelled') throw conflict('This class was cancelled');
      if (session.startsAt.getTime() + session.durationMinutes * 60_000 <= now.getTime())
        throw conflict('This class has ended');
      const months = await monthAccess(tx, studentId, session.classId);
      if (!months.get(monthStart(session.startsAt))?.unlocked)
        throw new AppException('PAYMENT_REQUIRED', 403, 'Pay this month to join');
      if (now < joinOpensAt(session.startsAt))
        throw new AppException('JOIN_NOT_OPEN', 409, 'Joining is not open yet');
      const [registrant] = await tx
        .select()
        .from(liveRegistrants)
        .where(
          and(
            eq(liveRegistrants.liveSessionId, liveSessionId),
            eq(liveRegistrants.studentId, studentId),
          ),
        );
      const connected = (await activeConnection(tx))?.status === 'connected';
      return { liveSessionId, registrant, connected };
    });
    const { registrant, liveSessionId } = found;
    if (
      registrant?.state === 'registered' &&
      registrant.registrantId &&
      registrant.linkCiphertext &&
      registrant.linkNonce &&
      registrant.keyId
    )
      // A stored link works also while Zoom's API does not.
      return {
        state: 'ready',
        joinUrl: openLink(
          this.secrets,
          tenantId,
          { liveSessionId, studentId, registrantId: registrant.registrantId },
          {
            secretCiphertext: registrant.linkCiphertext,
            secretNonce: registrant.linkNonce,
            keyId: registrant.keyId,
          },
        ),
      };
    if (!found.connected) throw zoomDown();
    if (!(await this.queue.student(tenantId, studentId, liveSessionId))) throw zoomDown();
    return { state: 'preparing', retryAfterSec: RETRY_AFTER_SEC };
  }

  private async me(tx: Tx, studentId: string): Promise<{ displayName: string; studentNo: string }> {
    const [row] = await tx
      .select({
        displayName: tenantUsers.displayName,
        studentNo: students.studentNo,
        archivedAt: students.archivedAt,
      })
      .from(students)
      .innerJoin(
        tenantUsers,
        and(eq(tenantUsers.tenantId, students.tenantId), eq(tenantUsers.id, students.userId)),
      )
      .where(eq(students.userId, studentId));
    if (!row || row.archivedAt) throw notFound();
    return row;
  }
}
