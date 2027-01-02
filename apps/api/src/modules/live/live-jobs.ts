import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '@remix/db';
import { calendarDate } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { JobProducer } from '../../jobs/job-producer';
import type { JobPayload } from '../../jobs/queues';
import { DB } from '../db/db.module';
import { LiveSyncService } from './live-sync.service';

export const LIVE_SCHEDULES = {
  sweep: { pattern: '*/10 * * * *', tz: 'Asia/Colombo' },
  daily: { pattern: '20 4 * * *', tz: 'Asia/Colombo' },
} as const;

/** The `live` queue (ADR 0011 §6). Every job makes Zoom match the database, so twice is once. */
@Injectable()
export class LiveJobRunner {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly sync: LiveSyncService,
  ) {}

  /** `jobs` fans a tick out (worker only). */
  async run(payload: JobPayload<'live'>, jobs?: JobProducer): Promise<void> {
    switch (payload.kind) {
      case 'sweep_tick':
      case 'daily_tick': {
        if (!jobs) throw new Error('A tick needs a job producer');
        const found = await this.db.execute<{ tenant_id: string }>(
          sql`select tenant_id from public.zoom_live_tenants()`,
        );
        const now = this.clock.now();
        const slot = `${now.toISOString().slice(0, 15)}0`;
        for (const { tenant_id: tenantId } of found.rows)
          await jobs.add(
            'live',
            payload.kind === 'sweep_tick'
              ? { kind: 'sweep', tenantId, slot }
              : { kind: 'daily', tenantId, ref: calendarDate(now) },
          );
        return;
      }
      case 'sweep':
        return this.sync.tenant(payload.tenantId, 'near');
      case 'daily':
        return this.sync.daily(payload.tenantId);
      case 'session':
        return this.sync.session(payload.tenantId, payload.liveSessionId);
      case 'payment':
        return this.sync.payment(payload.tenantId, payload.paymentId);
      case 'student':
        return this.sync.student(payload.tenantId, payload.studentId, payload.liveSessionId);
    }
  }
}
