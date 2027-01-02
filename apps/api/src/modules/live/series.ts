import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { schema, type Tx } from '@remix/db';
import { addDays, BUSINESS_TIME_ZONE, calendarDate } from '../../common/time/business-date';
import { lockSchedule } from './live-data';

const { classes, classSessions, sessionSeries } = schema;

/** Sessions of a weekly repeat exist this far ahead (ADR 0011 §5). */
export const SERIES_AHEAD_DAYS = 56;

/** The instant of a Colombo wall clock time, by Postgres' zone rules. */
export async function colomboInstant(tx: Tx, date: string, time: string): Promise<Date> {
  const { rows } = await tx.execute<{ at: string }>(sql`select
    floor(extract(epoch from (${date}::date + ${time}::time) at time zone ${BUSINESS_TIME_ZONE}) * 1000)::text as at`);
  return new Date(Number(rows[0]?.at));
}

/** Every date of a weekly repeat from `first` up to `until` and the eight-week horizon. */
export function weeklyDates(first: string, until: string | null, today: string): string[] {
  const last = addDays(today, SERIES_AHEAD_DAYS);
  const end = until !== null && until < last ? until : last;
  const dates: string[] = [];
  for (let date = first; date <= end; date = addDays(date, 7)) if (date >= today) dates.push(date);
  return dates;
}

/**
 * Whether the institute already has a live class in that time: a Zoom user hosts one meeting at a
 * time (ADR 0011). `except` is the session being moved.
 */
export async function overlapsLiveClass(
  tx: Tx,
  startsAt: Date,
  durationMinutes: number,
  except: string | null = null,
): Promise<boolean> {
  const from = startsAt.toISOString();
  const { rows } = await tx.execute(sql`
    select 1 from public.live_sessions l
    join public.class_sessions s on s.tenant_id = l.tenant_id and s.id = l.session_id
    where s.status = 'scheduled'
      and s.starts_at < ${from}::timestamptz + ${durationMinutes}::int * interval '1 minute'
      and s.starts_at + s.duration_minutes * interval '1 minute' > ${from}::timestamptz
      and (${except}::uuid is null or s.id <> ${except}::uuid)
    limit 1`);
  return rows.length > 0;
}

export interface NewLiveDate {
  klass: { id: string; place: 'hall' | 'online' | 'hybrid' };
  startsAt: Date;
  durationMinutes: number;
  seriesId: string | null;
  createdBy: string;
}

/**
 * Makes one date a live class: reuses the session a register already opened at that time, or adds
 * one. Call with the schedule lock held and the overlap checked. Returns the two ids.
 */
export async function addLiveDate(
  tx: Tx,
  tenantId: string,
  date: NewLiveDate,
): Promise<{ sessionId: string; liveSessionId: string }> {
  const at = date.startsAt.toISOString();
  const find = async () => {
    const [row] = await tx
      .select({ id: classSessions.id, seriesId: classSessions.seriesId })
      .from(classSessions)
      .where(
        and(
          eq(classSessions.classId, date.klass.id),
          sql`${classSessions.startsAt} = ${at}::timestamptz`,
          ne(classSessions.status, 'cancelled'),
        ),
      );
    return row;
  };
  let session = await find();
  if (session) {
    await tx
      .update(classSessions)
      .set({
        durationMinutes: date.durationMinutes,
        seriesId: session.seriesId ?? date.seriesId,
      })
      .where(eq(classSessions.id, session.id));
  } else {
    // Raw: the app role may only name the columns it is granted. A register may open the same slot
    // at this moment; then its row is used.
    await tx.execute(sql`insert into public.class_sessions
      (tenant_id, class_id, starts_at, duration_minutes, place, series_id)
      values (${tenantId}, ${date.klass.id}, ${at}::timestamptz, ${date.durationMinutes},
        ${date.klass.place}::class_place, ${date.seriesId})
      on conflict (tenant_id, class_id, starts_at) where status <> 'cancelled' do nothing`);
    session = await find();
    if (!session) throw new Error('Session not inserted');
  }
  await tx.execute(sql`insert into public.live_sessions (tenant_id, session_id, created_by)
    values (${tenantId}, ${session.id}, ${date.createdBy}) on conflict (tenant_id, session_id) do nothing`);
  const live = await tx.execute<{ id: string }>(
    sql`select id from public.live_sessions where session_id = ${session.id}`,
  );
  const liveSessionId = live.rows[0]?.id;
  if (!liveSessionId) throw new Error('Live session not inserted');
  return { sessionId: session.id, liveSessionId };
}

/**
 * Adds the dates of every weekly repeat that came inside the horizon. A date that already has a
 * session of the repeat (moved or cancelled ones too) is left alone, and so is one that would
 * overlap another live class.
 */
export async function topUpSeries(tx: Tx, tenantId: string, now: Date): Promise<void> {
  await lockSchedule(tx, tenantId);
  const today = calendarDate(now);
  const rows = await tx
    .select({ series: sessionSeries, klass: { id: classes.id, place: classes.place } })
    .from(sessionSeries)
    .innerJoin(
      classes,
      and(eq(classes.tenantId, sessionSeries.tenantId), eq(classes.id, sessionSeries.classId)),
    )
    .where(and(isNull(classes.archivedAt), ne(classes.place, 'hall')));
  for (const { series, klass } of rows) {
    for (const date of weeklyDates(series.startsOn, series.until, today)) {
      const startsAt = await colomboInstant(tx, date, series.startTime);
      if (startsAt <= now) continue;
      const taken = await tx.execute(sql`select 1 from public.class_sessions
        where series_id = ${series.id} and coalesce(moved_from, starts_at) = ${startsAt.toISOString()}::timestamptz`);
      if (taken.rows.length > 0) continue;
      if (await overlapsLiveClass(tx, startsAt, series.durationMinutes)) continue;
      await addLiveDate(tx, tenantId, {
        klass,
        startsAt,
        durationMinutes: series.durationMinutes,
        seriesId: series.id,
        createdBy: series.createdBy,
      });
    }
  }
}
