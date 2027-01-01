import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNotNull, isNull, lt, sql } from 'drizzle-orm';
import { schema, withTenant, type Db } from '@remix/db';
import { addDays, calendarDate } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  VIDEO_PROVIDER,
  type VideoProvider,
  type VideoState,
} from '../../integrations/video/video.provider';
import type { JobProducer } from '../../jobs/job-producer';
import { FEES_SYSTEM_TENANT, type JobPayload } from '../../jobs/queues';
import { DB } from '../db/db.module';
import { countVideoUsage } from './video-usage';

const { lessons, lessonVideos } = schema;
type StoredStatus = (typeof lessons.$inferSelect)['status'];

/** A video without news for this long may have lost its webhook. */
const STUCK_AFTER_MS = 10 * 60 * 1000;
/** An upload that never arrived; generous, because a weak connection may need more than a day. */
export const UPLOAD_ABANDONED_AFTER_MS = 48 * 60 * 60 * 1000;
/** Per tenant and sweep; the next one continues. */
const SWEEP_BATCH = 100;
/** The provider is down, not one video: leave the rest to the next sweep. */
const SWEEP_MAX_FAILURES = 3;

export const VIDEO_SCHEDULES = {
  sweep: { pattern: '*/10 * * * *', tz: 'Asia/Colombo' },
  /** After midnight, once the day is over and its last log lines have arrived. */
  usage: { pattern: '30 2 * * *', tz: 'Asia/Colombo' },
} as const;

/**
 * The stored status that follows from what the provider says (null = it has no such video). A
 * `ready` lesson only changes when its video is gone: students may be watching it, and a late or
 * out-of-order answer must not take it away.
 */
export function nextStatus(
  current: StoredStatus,
  state: VideoState | null,
  abandoned: boolean,
): StoredStatus {
  if (!state) return 'failed';
  if (current === 'ready' || state.status === 'ready') return 'ready';
  if (state.status === 'waiting') return abandoned ? 'failed' : current;
  return state.status;
}

/**
 * The `videos` queue (ADR 0010 §3). Every step asks the provider for the truth and writes the
 * result, so running one twice, late or out of order converges.
 */
@Injectable()
export class VideoJobRunner {
  private readonly logger = new Logger('VideoJobs');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(VIDEO_PROVIDER) private readonly videos: VideoProvider,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** `jobs` fans the tick out (worker only); injecting it here would be circular, as for slips. */
  async run(payload: JobPayload<'videos'>, jobs?: JobProducer): Promise<void> {
    if (payload.kind === 'sync') return this.sync(payload.tenantId, payload.lessonId);
    if (payload.kind === 'remove') return this.remove(payload.tenantId, payload.lessonId);
    if (payload.kind === 'sweep') {
      await this.sweep(payload.tenantId);
      return;
    }
    if (payload.kind === 'usage') {
      const ids = (await this.tenants()).map((t) => t.id);
      const { written, measured } = await countVideoUsage(this.db, this.videos, ids, payload.day);
      if (!measured) this.logger.warn({ day: payload.day }, 'Video delivery is not measured: no log access');
      else this.logger.log({ day: payload.day, tenants: written }, 'Video usage counted');
      return;
    }
    if (!jobs) throw new Error('A tick needs a job producer');
    if (payload.kind === 'usage_tick') {
      const run = calendarDate(this.clock.now());
      // Yesterday, and once more the day before in case last night failed. The logs live 3 days.
      for (const back of [-1, -2])
        await jobs.add('videos', {
          kind: 'usage',
          tenantId: FEES_SYSTEM_TENANT,
          day: addDays(run, back),
          run,
        });
      return;
    }
    // Suspended and cancelled institutes too: a video they deleted must go as well.
    const tenants = await this.tenants(sql`public.file_cleanup_tenants()`);
    const slot = `${this.clock.now().toISOString().slice(0, 15)}0`;
    for (const tenant of tenants) {
      await jobs.add('videos', { kind: 'sweep', tenantId: tenant.id, slot });
    }
  }

  /** Ticks touch no tenant rows: only the narrow tenant-id discovery function (ADR 0012). */
  private async tenants(source = sql`public.invoice_job_tenants()`): Promise<{ id: string }[]> {
    const { rows } = await this.db.execute<{ id: string }>(sql`select id from ${source}`);
    return rows.filter(({ id }) => id !== FEES_SYSTEM_TENANT);
  }

  /** Read the video back from the provider and store its status, length and size. */
  async sync(tenantId: string, lessonId: string): Promise<void> {
    const found = await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ videoId: lessons.videoId })
        .from(lessons)
        .where(and(eq(lessons.id, lessonId), isNull(lessons.deletedAt)));
      return row;
    });
    const videoId = found?.videoId;
    if (!videoId) return;
    const state = await this.videos.getVideo({ tenantId, videoId });

    await withTenant(this.db, tenantId, async (tx) => {
      // Again, and locked: the call took a while and the lesson may have changed or gone.
      const [row] = await tx
        .select()
        .from(lessons)
        .where(and(eq(lessons.id, lessonId), isNull(lessons.deletedAt)))
        .for('update');
      if (!row) return;
      const age = this.clock.now().getTime() - row.createdAt.getTime();
      const status = nextStatus(row.status, state, age > UPLOAD_ABANDONED_AFTER_MS);
      const durationSec = state?.durationSec ?? row.durationSec;
      if (status !== row.status || durationSec !== row.durationSec) {
        await tx.update(lessons).set({ status, durationSec }).where(eq(lessons.id, lessonId));
        if (status === 'failed') this.logger.warn({ tenantId, lessonId }, 'Lesson video failed');
      }
      if (state?.sizeBytes != null) {
        await tx
          .update(lessonVideos)
          .set({ sizeBytes: state.sizeBytes })
          .where(
            and(
              eq(lessonVideos.videoId, videoId),
              sql`${lessonVideos.sizeBytes} is distinct from ${state.sizeBytes}`,
            ),
          );
      }
    });
  }

  /** Delete the provider video of a deleted lesson. Never touches a lesson that still exists. */
  async remove(tenantId: string, lessonId: string): Promise<void> {
    const videoId = await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ videoId: lessonVideos.videoId })
        .from(lessonVideos)
        .innerJoin(lessons, eq(lessons.videoId, lessonVideos.videoId))
        .where(and(eq(lessons.id, lessonId), isNotNull(lessons.deletedAt), isNull(lessonVideos.removedAt)));
      return row?.videoId;
    });
    if (!videoId) return;
    await this.videos.deleteVideo({ tenantId, videoId });
    await withTenant(this.db, tenantId, (tx) =>
      tx.update(lessonVideos).set({ removedAt: this.clock.now() }).where(eq(lessonVideos.videoId, videoId)),
    );
  }

  /** Re-read videos that went quiet, and remove those whose `remove` job was lost. */
  async sweep(tenantId: string): Promise<{ synced: number; removed: number; failed: number }> {
    const quietSince = new Date(this.clock.now().getTime() - STUCK_AFTER_MS);
    const { stuck, left } = await withTenant(this.db, tenantId, async (tx) => ({
      stuck: await tx
        .select({ id: lessons.id })
        .from(lessons)
        .where(
          and(
            isNull(lessons.deletedAt),
            isNotNull(lessons.videoId),
            inArray(lessons.status, ['uploading', 'processing']),
            lt(lessons.updatedAt, quietSince),
          ),
        )
        // Any order but a fixed one: more than a batch of slow videos must not hide the others.
        .orderBy(sql`random()`)
        .limit(SWEEP_BATCH),
      left: await tx
        .select({ id: lessons.id })
        .from(lessonVideos)
        .innerJoin(lessons, eq(lessons.videoId, lessonVideos.videoId))
        .where(and(isNotNull(lessons.deletedAt), isNull(lessonVideos.removedAt)))
        .orderBy(sql`random()`)
        .limit(SWEEP_BATCH),
    }));
    const done = { synced: 0, removed: 0, failed: 0 };
    const work = [
      ...stuck.map(({ id }) => ['synced', id] as const),
      ...left.map(({ id }) => ['removed', id] as const),
    ];
    for (const [kind, id] of work) {
      try {
        await (kind === 'synced' ? this.sync(tenantId, id) : this.remove(tenantId, id));
        done[kind] += 1;
      } catch (error) {
        done.failed += 1;
        this.logger.warn({ tenantId, lessonId: id, err: error }, 'Video sweep step failed');
        if (done.failed >= SWEEP_MAX_FAILURES) break;
      }
    }
    return done;
  }
}
