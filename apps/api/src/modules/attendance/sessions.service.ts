import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import type { Permission } from '@remix/types';
import type { API, ClassSession, ClassSessionsResponse } from '@remix/types/api';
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
import { classNotFound, isoWeekday, validation } from '../classes/class-support';
import { DB } from '../db/db.module';
import { visibleClassIds } from '../people/scope';
import { loadRoster, sessionTotals } from './roster-queries';

const { classes, classSchedules, classSessions, halls } = schema;

/** A register cannot be opened further ahead than classes are planned (ADR 0011 §5). */
export const OPEN_AHEAD_DAYS = 56;

export const sessionNotFound = () => new AppException('NOT_FOUND', 404, 'Class session not found');
export const conflict = (message: string) => new AppException('CONFLICT', 409, message);

type OpenBody = EndpointBody<typeof API.openSession>;
type SessionsQuery = z.output<(typeof API.classSessions)['query']>;
export type SessionRow = typeof classSessions.$inferSelect;

/** The class, if this person may see it with `permission` (STF-02); otherwise a plain 404. */
async function scopedClass(tx: Tx, session: AuthSession, classId: string, permission: Permission) {
  const scope = await visibleClassIds(tx, session, permission);
  const [row] = await tx
    .select({
      id: classes.id,
      name: classes.name,
      place: classes.place,
      startsOn: classes.startsOn,
      archivedAt: classes.archivedAt,
      hallName: halls.name,
    })
    .from(classes)
    .leftJoin(halls, and(eq(halls.tenantId, classes.tenantId), eq(halls.id, classes.hallId)))
    .where(eq(classes.id, classId));
  if (!row || (scope && !scope.includes(row.id))) throw classNotFound();
  return row;
}

type ClassRow = Awaited<ReturnType<typeof scopedClass>>;

export function toClassSession(row: SessionRow, klass: ClassRow): ClassSession {
  return {
    id: row.id,
    classId: row.classId,
    className: klass.name,
    place: row.place,
    hallName: klass.hallName,
    startsAt: row.startsAt.toISOString(),
    durationMinutes: row.durationMinutes,
    status: row.status,
    registerClosedAt: row.registerClosedAt?.toISOString() ?? null,
  };
}

/**
 * One session with its class, 404 when missing or outside a teacher's scope. `lock` makes marking
 * and closing of one register run one after the other.
 */
export async function scopedSession(
  tx: Tx,
  session: AuthSession,
  id: string,
  permission: Permission,
  options: { lock?: boolean } = {},
): Promise<{ row: SessionRow; klass: ClassRow }> {
  const query = tx.select().from(classSessions).where(eq(classSessions.id, id));
  const [row] = await (options.lock ? query.for('update') : query);
  if (!row) throw sessionNotFound();
  const scope = await visibleClassIds(tx, session, permission);
  if (scope && !scope.includes(row.classId)) throw sessionNotFound();
  return { row, klass: await scopedClass(tx, session, row.classId, permission) };
}

/** ATT-01/02 — the dated sessions of a class. */
@Injectable()
export class SessionsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** Finds the session of one timetable slot, or creates it. Safe to call twice at once. */
  open(tenantId: string, session: AuthSession, body: OpenBody): Promise<ClassSession> {
    const today = calendarDate(this.clock.now());
    return withTenant(this.db, tenantId, async (tx) => {
      const klass = await scopedClass(tx, session, body.classId, 'attendance.write');
      // The wall clock of Colombo, turned into an instant by Postgres' zone rules.
      const startsAt = sql`((${body.date}::date + ${body.startTime}::time) at time zone ${BUSINESS_TIME_ZONE})`;
      const find = async () => {
        const [row] = await tx
          .select()
          .from(classSessions)
          .where(
            and(
              eq(classSessions.classId, klass.id),
              // A moved class still owns its first slot: opening it finds the class, not a new one.
              sql`(${classSessions.startsAt} = ${startsAt} or ${classSessions.movedFrom} = ${startsAt})`,
            ),
          )
          // A live session comes before cancelled ones, and this time before one moved away from it.
          .orderBy(
            sql`${classSessions.status} = 'cancelled'`,
            sql`${classSessions.startsAt} <> ${startsAt}`,
            desc(classSessions.id),
          )
          .limit(1);
        return row;
      };
      let row = await find();
      if (!row) {
        if (klass.archivedAt) throw validation('classId', 'This class is archived');
        const [slot] = await tx
          .select({ durationMinutes: classSchedules.durationMinutes })
          .from(classSchedules)
          .where(
            and(
              eq(classSchedules.classId, klass.id),
              eq(classSchedules.weekday, isoWeekday(body.date)),
              eq(classSchedules.startTime, body.startTime),
            ),
          );
        if (!slot || (klass.startsOn !== null && body.date < klass.startsOn))
          throw validation('startTime', 'This class does not meet at that date and time');
        if (body.date > addDays(today, OPEN_AHEAD_DAYS))
          throw validation('date', 'That date is too far ahead');
        // Raw insert: the app role may only name the columns it is granted (migration 0034).
        await tx.execute(sql`insert into public.class_sessions
          (tenant_id, class_id, starts_at, duration_minutes, place)
          values (${tenantId}::uuid, ${klass.id}::uuid, ${startsAt}, ${slot.durationMinutes}, ${klass.place}::class_place)
          on conflict (tenant_id, class_id, starts_at) where status <> 'cancelled' do nothing`);
        row = await find();
        if (!row) throw new Error('Session not inserted');
      }
      if (row.status === 'cancelled') throw conflict('This class was cancelled');
      return toClassSession(row, klass);
    });
  }

  /** Sessions of one Colombo month, newest first, with totals. */
  list(
    tenantId: string,
    session: AuthSession,
    classId: string,
    query: SessionsQuery,
  ): Promise<ClassSessionsResponse> {
    const month = query.month ?? monthStart(this.clock.now());
    return withTenant(this.db, tenantId, async (tx) => {
      const klass = await scopedClass(tx, session, classId, 'attendance.read');
      const rows = await tx
        .select()
        .from(classSessions)
        .where(
          and(
            eq(classSessions.classId, klass.id),
            sql`${classSessions.startsAt} >= (${month}::date::timestamp at time zone ${BUSINESS_TIME_ZONE})`,
            sql`${classSessions.startsAt} < ((${month}::date + interval '1 month') at time zone ${BUSINESS_TIME_ZONE})`,
          ),
        )
        .orderBy(desc(classSessions.startsAt), desc(classSessions.id));
      const roster = await loadRoster(
        tx,
        klass.id,
        month,
        rows.map((r) => r.id),
      );
      return {
        items: rows.map((row) => ({
          ...toClassSession(row, klass),
          totals: sessionTotals(row, roster),
        })),
      };
    });
  }
}
