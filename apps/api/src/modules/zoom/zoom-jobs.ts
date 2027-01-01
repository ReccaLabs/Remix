import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Db } from '@remix/db';
import { calendarDate } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import { MeetingProviderError } from '../../integrations/meeting/meeting.provider';
import type { JobProducer } from '../../jobs/job-producer';
import type { JobPayload } from '../../jobs/queues';
import { DB } from '../db/db.module';
import { ZoomTokenService } from './zoom-tokens.service';

export const ZOOM_SCHEDULES = {
  refresh: { pattern: '40 3 * * *', tz: 'Asia/Colombo' },
} as const;

/** A refresh token lives 90 days: renewing after 30 leaves two months of failed nights. */
export const REFRESH_AFTER_MS = 30 * 24 * 60 * 60 * 1000;

/** The `zoom` queue (ADR 0011 §2). Running a job twice renews the tokens once. */
@Injectable()
export class ZoomJobRunner {
  private readonly logger = new Logger('ZoomJobs');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly tokens: ZoomTokenService,
  ) {}

  /** `jobs` fans the tick out (worker only). */
  async run(payload: JobPayload<'zoom'>, jobs?: JobProducer): Promise<void> {
    const before = new Date(this.clock.now().getTime() - REFRESH_AFTER_MS);
    if (payload.kind === 'refresh_tick') {
      if (!jobs) throw new Error('A tick needs a job producer');
      const found = await this.db.execute<{ tenant_id: string }>(
        sql`select tenant_id from public.zoom_refresh_tenants(${before.toISOString()})`,
      );
      const date = calendarDate(this.clock.now());
      for (const { tenant_id: tenantId } of found.rows)
        await jobs.add('zoom', { kind: 'refresh', tenantId, date });
      return;
    }
    try {
      const result = await this.tokens.access(payload.tenantId, { refreshedBefore: before });
      if (result.kind === 'reconnect')
        this.logger.warn({ tenantId: payload.tenantId }, 'Zoom has to be connected again');
    } catch (error) {
      // Thrown again so that the queue retries; the message holds no secret.
      if (error instanceof MeetingProviderError) this.logger.warn(error.message);
      throw error;
    }
  }
}
