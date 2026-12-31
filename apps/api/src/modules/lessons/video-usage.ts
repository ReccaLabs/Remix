import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { withTenant, type Db } from '@remix/db';
import type { VideoUsage } from '@remix/types/api';
import { addDays, monthStart } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { VideoProvider } from '../../integrations/video/video.provider';
import { DB } from '../db/db.module';

/** The Colombo day as two instants. The zone has no summer time, so a day is always 24 hours. */
export function dayRange(day: string): { from: Date; to: Date } {
  const from = new Date(`${day}T00:00:00+05:30`);
  return { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
}

/**
 * LES-11 — write one finished day of every given tenant. One read of the provider covers all of
 * them; each tenant then picks out its own videos, removed ones included, under its own RLS
 * context. Writes totals, never adds, so running it twice changes nothing. A tenant whose day was
 * measured before is left alone, and nothing is read when that is all of them.
 */
export async function countVideoUsage(
  db: Db,
  provider: Pick<VideoProvider, 'deliveredBytes'>,
  tenantIds: readonly string[],
  day: string,
): Promise<{ written: number; measured: boolean }> {
  const open: string[] = [];
  for (const tenantId of tenantIds) {
    const { rows } = await withTenant(db, tenantId, (tx) =>
      tx.execute(sql`select 1 from public.usage_daily
        where day = ${day}::date and video_delivered_bytes is not null`),
    );
    if (rows.length === 0) open.push(tenantId);
  }
  if (open.length === 0) return { written: 0, measured: true };

  const delivered = await provider.deliveredBytes(dayRange(day));
  const list = JSON.stringify(
    [...(delivered ?? [])].map(([video_id, bytes]) => ({ video_id, bytes })),
  );
  for (const tenantId of open) {
    await withTenant(db, tenantId, (tx) =>
      tx.execute(sql`insert into public.usage_daily (tenant_id, day, video_delivered_bytes, video_stored_bytes)
        select ${tenantId}::uuid, ${day}::date,
          ${delivered === null ? sql`null` : sql`(select coalesce(sum(d.bytes), 0) from public.lesson_videos v
            join jsonb_to_recordset(${list}::jsonb) as d(video_id uuid, bytes bigint) on d.video_id = v.video_id
            where v.tenant_id = ${tenantId}::uuid)`},
          (select coalesce(sum(v.size_bytes), 0) from public.lesson_videos v
            where v.tenant_id = ${tenantId}::uuid and v.removed_at is null)
        on conflict (tenant_id, day) do update set
          video_delivered_bytes = coalesce(excluded.video_delivered_bytes, usage_daily.video_delivered_bytes),
          video_stored_bytes = coalesce(usage_daily.video_stored_bytes, excluded.video_stored_bytes)`),
    );
  }
  return { written: open.length, measured: delivered !== null };
}

/** LES-11 — the current month as owners and admins see it. */
@Injectable()
export class VideoUsageService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  month(tenantId: string): Promise<VideoUsage> {
    const month = monthStart(this.clock.now());
    const next = monthStart(dayRange(addDays(month, 31)).from);
    return withTenant(this.db, tenantId, async (tx) => {
      const { rows } = await tx.execute<{
        delivered: string | null;
        through: string | null;
        stored: string | null;
      }>(sql`select
          (select sum(video_delivered_bytes) from public.usage_daily
            where day >= ${month}::date and day < ${next}::date)::text as delivered,
          (select max(day) from public.usage_daily where video_delivered_bytes is not null
            and day >= ${month}::date and day < ${next}::date)::text as through,
          (select video_stored_bytes from public.usage_daily where video_stored_bytes is not null
            order by day desc limit 1)::text as stored`);
      const row = rows[0];
      return {
        month,
        deliveredBytes: row?.delivered == null ? null : Number(row.delivered),
        storedBytes: row?.stored == null ? null : Number(row.stored),
        measuredThrough: row?.through ?? null,
      };
    });
  }
}
