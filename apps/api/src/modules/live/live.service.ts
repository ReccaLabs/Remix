import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, count, desc, eq, gte, inArray, lt, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import type { Permission } from '@remix/types';
import type {
  API,
  ListLiveResponse,
  LiveSession,
  StartLiveResponse,
  ZoomConnection,
} from '@remix/types/api';
import type { z } from 'zod';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import {
  addDays,
  BUSINESS_TIME_ZONE,
  calendarDate,
  monthStart,
} from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import { MeetingProviderError } from '../../integrations/meeting/meeting.provider';
import { MEETING_CALLS, type MeetingCalls } from '../../integrations/meeting/zoom-meetings';
import { conflict, scopedSession, toClassSession } from '../attendance/sessions.service';
import { loadRoster, sessionTotals, type Roster } from '../attendance/roster-queries';
import { AuditService, type AuditAction } from '../audit/audit.service';
import { actor, classNotFound, inIds, isoWeekday, validation } from '../classes/class-support';
import { DB } from '../db/db.module';
import { visibleClassIds } from '../people/scope';
import { activeConnection, type ZoomConnectionRow } from '../zoom/zoom-tokens.service';
import { lockSchedule, notOver } from './live-data';
import { LiveQueue } from './live-queue';
import { LiveSyncService, MEETING_AHEAD_DAYS } from './live-sync.service';
import {
  addLiveDate,
  colomboInstant,
  overlapsLiveClass,
  SERIES_AHEAD_DAYS,
  weeklyDates,
} from './series';

const { classes, classSessions, halls, liveSessions, sessionSeries } = schema;

type ListQuery = z.output<(typeof API.listLive)['query']>;
type ScheduleBody = EndpointBody<typeof API.scheduleLive>;
type UpdateBody = EndpointBody<typeof API.updateLive>;
type CancelBody = EndpointBody<typeof API.cancelLive>;

/** Matches no student: a sync that makes the meeting but registers nobody. */
const NOBODY = '00000000-0000-0000-0000-000000000000';

const liveNotFound = () => new AppException('NOT_FOUND', 404, 'Live class not found');
const zoomDown = () =>
  new AppException('MEETING_PROVIDER_UNAVAILABLE', 503, 'Zoom is not available. Try again.');
const overlap = () => conflict('Another live class is already planned at that time');

const colomboTime = new Intl.DateTimeFormat('en-GB', {
  timeZone: BUSINESS_TIME_ZONE,
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
});

const liveOfSession = and(
  eq(liveSessions.tenantId, classSessions.tenantId),
  eq(liveSessions.sessionId, classSessions.id),
);
const klassOfSession = and(
  eq(classes.tenantId, classSessions.tenantId),
  eq(classes.id, classSessions.classId),
);
const hallOfClass = and(eq(halls.tenantId, classes.tenantId), eq(halls.id, classes.hallId));

const listColumns = {
  session: classSessions,
  live: liveSessions,
  klass: { id: classes.id, name: classes.name, hallName: halls.name },
};

interface Found {
  session: typeof classSessions.$inferSelect;
  live: typeof liveSessions.$inferSelect;
  klass: { id: string; name: string; hallName: string | null };
}

/** LIV-02/03 — what staff do with live classes. Teachers: their own classes only (STF-02). */
@Injectable()
export class LiveService {
  private readonly logger = new Logger('Live');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEETING_CALLS) private readonly meetings: MeetingCalls,
    private readonly sync: LiveSyncService,
    private readonly queue: LiveQueue,
    private readonly audit: AuditService,
  ) {}

  list(tenantId: string, session: AuthSession, query: ListQuery): Promise<ListLiveResponse> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const scope = await visibleClassIds(tx, session, 'live.read');
      const monday = addDays(calendarDate(now), 1 - isoWeekday(calendarDate(now)));
      const first = query.range === 'next_week' ? addDays(monday, 7) : monday;
      const midnight = (date: string) =>
        sql`(${date}::date::timestamp at time zone ${BUSINESS_TIME_ZONE})`;
      const when =
        query.range === 'past'
          ? sql`${classSessions.startsAt} + ${classSessions.durationMinutes} * interval '1 minute' <= ${now.toISOString()}::timestamptz`
          : and(
              gte(classSessions.startsAt, midnight(first)),
              lt(classSessions.startsAt, midnight(addDays(first, 7))),
            );
      const where = and(
        when,
        scope ? inIds(classSessions.classId, scope) : undefined,
        query.classId ? eq(classSessions.classId, query.classId) : undefined,
      );
      const [total] = await tx
        .select({ n: count() })
        .from(classSessions)
        .innerJoin(liveSessions, liveOfSession)
        .where(where);
      const order = query.range === 'past' ? desc : asc;
      const rows = await tx
        .select(listColumns)
        .from(classSessions)
        .innerJoin(liveSessions, liveOfSession)
        .innerJoin(classes, klassOfSession)
        .leftJoin(halls, hallOfClass)
        .where(where)
        .orderBy(order(classSessions.startsAt), order(classSessions.id))
        .limit(query.pageSize)
        .offset((query.page - 1) * query.pageSize);
      const connection = await activeConnection(tx);
      return {
        page: query.page,
        pageSize: query.pageSize,
        total: total?.n ?? 0,
        connection: connectionState(connection),
        capacity: connection?.capacity ?? null,
        items: await this.present(tx, rows, connection),
      };
    });
  }

  get(tenantId: string, session: AuthSession, id: string): Promise<LiveSession> {
    return withTenant(this.db, tenantId, async (tx) => {
      await scopedSession(tx, session, id, 'live.read');
      return this.one(tx, id);
    });
  }

  async schedule(tenantId: string, session: AuthSession, body: ScheduleBody): Promise<LiveSession> {
    const now = this.clock.now();
    const today = calendarDate(now);
    const { result, made } = await withTenant(this.db, tenantId, async (tx) => {
      const klass = await this.scopedClass(tx, session, body.classId, 'live.write');
      if (klass.archivedAt) throw validation('classId', 'This class is archived');
      if (klass.place === 'hall')
        throw validation(
          'classId',
          'This class meets in a hall. Set it to online or hybrid first.',
        );
      if (body.date > addDays(today, SERIES_AHEAD_DAYS))
        throw validation('date', 'Choose a date in the next 8 weeks');
      if (klass.startsOn !== null && body.date < klass.startsOn)
        throw validation('date', 'This class has not started on that date');
      await lockSchedule(tx, tenantId);
      if ((await activeConnection(tx))?.status !== 'connected')
        throw conflict('Connect Zoom before you schedule a live class');

      const dates = body.repeatWeekly
        ? weeklyDates(body.date, body.repeatUntil, today)
        : [body.date];
      const starts: Date[] = [];
      for (const date of dates) {
        const startsAt = await colomboInstant(tx, date, body.startTime);
        if (date === body.date && startsAt <= now)
          throw validation('startTime', 'That time has passed');
        if (await overlapsLiveClass(tx, startsAt, body.durationMinutes)) throw overlap();
        starts.push(startsAt);
      }
      let seriesId: string | null = null;
      if (body.repeatWeekly) {
        const inserted = await tx.execute<{ id: string }>(sql`insert into public.session_series
          (tenant_id, class_id, weekday, start_time, duration_minutes, starts_on, until, created_by)
          values (${tenantId}, ${klass.id}, ${isoWeekday(body.date)}, ${body.startTime}, ${body.durationMinutes},
            ${body.date}, ${body.repeatUntil}, ${session.userId}) returning id`);
        seriesId = inserted.rows[0]?.id ?? null;
      }
      const made: { sessionId: string; liveSessionId: string; startsAt: Date }[] = [];
      for (const startsAt of starts) {
        const ids = await addLiveDate(tx, tenantId, {
          klass,
          startsAt,
          durationMinutes: body.durationMinutes,
          seriesId,
          createdBy: session.userId,
        });
        made.push({ ...ids, startsAt });
      }
      const first = made[0];
      if (!first) throw validation('repeatUntil', 'No date falls in this period');
      await this.record(tx, tenantId, session, 'live.schedule', first.sessionId, {
        classId: klass.id,
        startsAt: first.startsAt.toISOString(),
        weekly: body.repeatWeekly,
      });
      return { result: await this.one(tx, first.sessionId), made };
    });
    const horizon = now.getTime() + MEETING_AHEAD_DAYS * 86_400_000;
    await this.queue.sessions(
      tenantId,
      made.filter((m) => m.startsAt.getTime() <= horizon).map((m) => m.liveSessionId),
    );
    return result;
  }

  async update(
    tenantId: string,
    session: AuthSession,
    id: string,
    body: UpdateBody,
  ): Promise<LiveSession> {
    const now = this.clock.now();
    const { result, liveSessionId } = await withTenant(this.db, tenantId, async (tx) => {
      await lockSchedule(tx, tenantId);
      const { row, klass } = await scopedSession(tx, session, id, 'live.write', { lock: true });
      const live = await this.liveRow(tx, id);
      if (row.status === 'cancelled') throw conflict('This class was cancelled');
      if (row.startsAt <= now) throw conflict('A class that has started cannot be changed');
      const date = body.date ?? calendarDate(row.startsAt);
      const time = body.startTime ?? colomboTime.format(row.startsAt);
      const startsAt = await colomboInstant(tx, date, time);
      const durationMinutes = body.durationMinutes ?? row.durationMinutes;
      if (startsAt <= now) throw validation('startTime', 'That time has passed');
      if (date > addDays(calendarDate(now), SERIES_AHEAD_DAYS))
        throw validation('date', 'Choose a date in the next 8 weeks');
      if (klass.startsOn !== null && date < klass.startsOn)
        throw validation('date', 'This class has not started on that date');
      if (await overlapsLiveClass(tx, startsAt, durationMinutes, id)) throw overlap();
      const clash = await tx.execute(sql`select 1 from public.class_sessions
        where class_id = ${row.classId} and starts_at = ${startsAt.toISOString()}::timestamptz
          and status <> 'cancelled' and id <> ${id}`);
      if (clash.rows.length > 0) throw conflict('This class already has a session at that time');

      const original = row.movedFrom ?? row.startsAt;
      await tx
        .update(classSessions)
        .set({
          startsAt,
          durationMinutes,
          movedFrom: startsAt.getTime() === original.getTime() ? null : original,
        })
        .where(eq(classSessions.id, id));
      await this.record(tx, tenantId, session, 'live.update', id, {
        from: row.startsAt.toISOString(),
        to: startsAt.toISOString(),
        durationMinutes,
      });
      return { result: await this.one(tx, id), liveSessionId: live.id };
    });
    await this.queue.sessions(tenantId, [liveSessionId]);
    return result;
  }

  /** Safe to repeat. `this_and_later` also ends the weekly repeat before this date. */
  async cancel(
    tenantId: string,
    session: AuthSession,
    id: string,
    body: CancelBody,
  ): Promise<LiveSession> {
    const now = this.clock.now();
    const { result, cancelled } = await withTenant(this.db, tenantId, async (tx) => {
      await lockSchedule(tx, tenantId);
      const { row } = await scopedSession(tx, session, id, 'live.write', { lock: true });
      const live = await this.liveRow(tx, id);
      const endsAt = row.startsAt.getTime() + row.durationMinutes * 60_000;
      if (row.status !== 'cancelled' && endsAt <= now.getTime())
        throw conflict('A class that has ended cannot be cancelled');
      const targets = row.status === 'cancelled' ? [] : [{ id, liveSessionId: live.id }];

      if (body.scope === 'this_and_later' && row.seriesId) {
        const slot = row.movedFrom ?? row.startsAt;
        const until = addDays(calendarDate(slot), -1);
        await tx
          .update(sessionSeries)
          .set({
            until: sql`least(coalesce(${sessionSeries.until}, ${until}::date), ${until}::date)`,
          })
          .where(eq(sessionSeries.id, row.seriesId));
        const later = await tx
          .select({ id: classSessions.id, liveSessionId: liveSessions.id })
          .from(classSessions)
          .innerJoin(liveSessions, liveOfSession)
          .where(
            and(
              eq(classSessions.seriesId, row.seriesId),
              notOver(now),
              sql`coalesce(${classSessions.movedFrom}, ${classSessions.startsAt}) > ${slot.toISOString()}::timestamptz`,
            ),
          );
        targets.push(...later);
      }
      if (targets.length > 0) {
        await tx
          .update(classSessions)
          .set({ status: 'cancelled' })
          .where(
            inArray(
              classSessions.id,
              targets.map((t) => t.id),
            ),
          );
        await tx
          .update(liveSessions)
          .set({ cancelReason: body.reason })
          .where(
            inArray(
              liveSessions.id,
              targets.map((t) => t.liveSessionId),
            ),
          );
        await this.record(tx, tenantId, session, 'live.cancel', id, {
          scope: body.scope,
          sessions: targets.length,
        });
      }
      return { result: await this.one(tx, id), cancelled: targets.map((t) => t.liveSessionId) };
    });
    await this.queue.sessions(tenantId, cancelled);
    return result;
  }

  /**
   * A fresh host link. Whoever opens it is the host of the institute's Zoom account: it is asked of
   * Zoom for each click and returned once, and is never written anywhere.
   */
  async start(tenantId: string, session: AuthSession, id: string): Promise<StartLiveResponse> {
    if (session.impersonatedBy) throw new AppException('FORBIDDEN', 403);
    const read = () =>
      withTenant(this.db, tenantId, async (tx) => {
        const { row } = await scopedSession(tx, session, id, 'live.write');
        const live = await this.liveRow(tx, id);
        return { row, live, connection: await activeConnection(tx) };
      });
    let { row, live, connection } = await read();
    const now = this.clock.now().getTime();
    if (row.status === 'cancelled') throw conflict('This class was cancelled');
    if (row.startsAt.getTime() + row.durationMinutes * 60_000 <= now)
      throw conflict('This class has ended');
    if (connection?.status !== 'connected') throw zoomDown();
    if (!live.meetingId || live.connectionId !== connection.id) {
      if (row.startsAt.getTime() - now > MEETING_AHEAD_DAYS * 86_400_000)
        throw conflict(`The Zoom meeting is made ${MEETING_AHEAD_DAYS} days before the class`);
      await this.sync.session(tenantId, live.id, { studentId: NOBODY }).catch(this.asZoomDown);
      ({ row, live, connection } = await read());
    }
    if (!live.meetingId || connection?.status !== 'connected') throw zoomDown();
    const meeting = await this.meetings
      .getMeeting({
        tenantId,
        connection: { provider: 'zoom', connectionId: connection.id },
        meetingId: live.meetingId,
      })
      .catch(this.asZoomDown);
    // Deleted inside Zoom: the next sync notices and makes a new one.
    if (!meeting) {
      await this.queue.sessions(tenantId, [live.id]);
      throw zoomDown();
    }
    await withTenant(this.db, tenantId, (tx) =>
      this.record(tx, tenantId, session, 'live.host_link', id),
    );
    return { hostUrl: meeting.hostUrl };
  }

  private readonly asZoomDown = (error: unknown): never => {
    if (!(error instanceof MeetingProviderError)) throw error;
    this.logger.warn(error.message);
    throw zoomDown();
  };

  private async scopedClass(tx: Tx, session: AuthSession, classId: string, permission: Permission) {
    const scope = await visibleClassIds(tx, session, permission);
    const [row] = await tx
      .select({
        id: classes.id,
        place: classes.place,
        startsOn: classes.startsOn,
        archivedAt: classes.archivedAt,
      })
      .from(classes)
      .where(eq(classes.id, classId));
    if (!row || (scope && !scope.includes(row.id))) throw classNotFound();
    return row;
  }

  private async liveRow(tx: Tx, sessionId: string) {
    const [row] = await tx.select().from(liveSessions).where(eq(liveSessions.sessionId, sessionId));
    if (!row) throw liveNotFound();
    return row;
  }

  /** One live class, already checked against the caller's scope. */
  private async one(tx: Tx, sessionId: string): Promise<LiveSession> {
    const rows = await tx
      .select(listColumns)
      .from(classSessions)
      .innerJoin(liveSessions, liveOfSession)
      .innerJoin(classes, klassOfSession)
      .leftJoin(halls, hallOfClass)
      .where(eq(classSessions.id, sessionId));
    const [item] = await this.present(tx, rows, await activeConnection(tx));
    if (!item) throw liveNotFound();
    return item;
  }

  private async present(
    tx: Tx,
    rows: Found[],
    connection: ZoomConnectionRow | undefined,
  ): Promise<LiveSession[]> {
    const now = this.clock.now().getTime();
    const rosters = new Map<string, Roster>();
    const items: LiveSession[] = [];
    for (const { session, live, klass } of rows) {
      const month = monthStart(session.startsAt);
      const key = `${klass.id} ${month}`;
      let roster = rosters.get(key);
      if (!roster) {
        const ids = rows.filter((r) => r.klass.id === klass.id).map((r) => r.session.id);
        roster = await loadRoster(tx, klass.id, month, ids);
        rosters.set(key, roster);
      }
      const startsAt = session.startsAt.getTime();
      const state =
        session.status === 'cancelled'
          ? 'cancelled'
          : now < startsAt
            ? 'scheduled'
            : now < startsAt + session.durationMinutes * 60_000
              ? 'live'
              : 'ended';
      const { paid, enrolled } = roster;
      items.push({
        ...toClassSession(session, {
          ...klass,
          place: session.place,
          startsOn: null,
          archivedAt: null,
        }),
        state,
        meeting: meetingState(live, connection),
        invited: [...enrolled.keys()].filter((studentId) => paid.has(studentId)).length,
        inside: null,
        totals:
          state === 'ended' && session.registerClosedAt ? sessionTotals(session, roster) : null,
        repeats: session.seriesId !== null,
      });
    }
    return items;
  }

  private record(
    tx: Tx,
    tenantId: string,
    session: AuthSession,
    action: AuditAction,
    sessionId: string,
    after?: Record<string, string | number | boolean>,
  ): Promise<void> {
    return this.audit.record(tx, tenantId, {
      ...actor(session, this.clock.now()),
      action,
      entity: 'class_session',
      entityId: sessionId,
      ...(after ? { after } : {}),
    });
  }
}

function connectionState(connection: ZoomConnectionRow | undefined): ZoomConnection['state'] {
  if (!connection || connection.status === 'disconnected') return 'not_connected';
  return connection.status;
}

function meetingState(
  live: Found['live'],
  connection: ZoomConnectionRow | undefined,
): LiveSession['meeting'] {
  if (live.meetingId && live.connectionId === connection?.id) return 'ready';
  if (connection?.status !== 'connected') return 'not_connected';
  return live.meetingState === 'failed' ? 'failed' : 'pending';
}
