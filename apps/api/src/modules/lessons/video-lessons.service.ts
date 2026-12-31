import { Inject, Injectable, Logger } from '@nestjs/common';
import { eq, isNull, sql } from 'drizzle-orm';
import { schema, withTenant, type Db } from '@remix/db';
import type {
  API,
  CreateVideoLessonResponse,
  Lesson,
  LessonPlayback,
  VideoUploadTarget,
} from '@remix/types/api';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import {
  VIDEO_PROVIDER,
  VideoProviderError,
  type VideoProvider,
  type VideoUpload,
  type VideoWebhook,
} from '../../integrations/video/video.provider';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import { AuditService } from '../audit/audit.service';
import { actor } from '../classes/class-support';
import { DB } from '../db/db.module';
import { LessonsService } from './lessons.service';
import { playbackTtlSec } from './playback';
import { VideoJobRunner } from './video-jobs';

const { lessons, lessonVideos, tenantSettings, tenantUsers } = schema;
type CreateBody = EndpointBody<typeof API.createVideoLesson>;

export const notAVideo = () => new AppException('CONFLICT', 409, 'This lesson has no protected video');

/** A provider problem is an outage to the caller; which one it was is only logged. */
export async function askProvider<T>(call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (!(error instanceof VideoProviderError)) throw error;
    new Logger('Video').error({ err: error }, 'Video provider call failed');
    throw new AppException('VIDEO_PROVIDER_UNAVAILABLE', 503, 'Video is not available right now');
  }
}

const target = (upload: VideoUpload): VideoUploadTarget => ({
  ...upload,
  expiresAt: upload.expiresAt.toISOString(),
});

/**
 * LES-02 and the staff side of LES-06 (ADR 0010 §3–4). The provider is never called inside a
 * database transaction. Scope is checked before the first call and again when writing.
 */
@Injectable()
export class VideoLessonsService {
  private readonly logger = new Logger('VideoLessons');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(VIDEO_PROVIDER) private readonly videos: VideoProvider,
    @Inject(JOB_PRODUCER) private readonly jobs: JobProducer,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly lessons: LessonsService,
    private readonly runner: VideoJobRunner,
    private readonly audit: AuditService,
  ) {}

  async create(tenantId: string, session: AuthSession, body: CreateBody): Promise<CreateVideoLessonResponse> {
    await withTenant(this.db, tenantId, (tx) => this.lessons.openClass(tx, session, body.classId));
    const collectionId = await this.collection(tenantId);
    const { videoId } = await askProvider(this.videos.createVideo({ tenantId, collectionId, title: body.title }));
    try {
      const upload = await askProvider(this.videos.signUpload({ tenantId, videoId }));
      const lesson = await this.insert(tenantId, session, body, videoId);
      return { lesson, upload: target(upload) };
    } catch (error) {
      // No lesson points at the video, so nobody would ever delete it.
      await this.videos.deleteVideo({ tenantId, videoId }).catch((cause: unknown) => {
        this.logger.error({ tenantId, videoId, err: cause }, 'Unused provider video left behind');
      });
      throw error;
    }
  }

  async renewUpload(tenantId: string, session: AuthSession, id: string): Promise<VideoUploadTarget> {
    const lesson = await withTenant(this.db, tenantId, (tx) => this.lessons.scoped(tx, session, id));
    if (!lesson.videoId) throw notAVideo();
    // Never for a finished video: the headers would allow replacing what students paid for.
    if (lesson.status !== 'uploading') throw new AppException('CONFLICT', 409, 'This video is already uploaded');
    return target(await askProvider(this.videos.signUpload({ tenantId, videoId: lesson.videoId })));
  }

  async refresh(tenantId: string, session: AuthSession, id: string): Promise<Lesson> {
    const lesson = await withTenant(this.db, tenantId, (tx) => this.lessons.scoped(tx, session, id));
    if (!lesson.videoId) throw notAVideo();
    if (lesson.status !== 'ready') await askProvider(this.runner.sync(tenantId, id));
    return withTenant(this.db, tenantId, (tx) => this.lessons.one(tx, id));
  }

  /** Staff preview: before the release time too, but only what the provider finished. */
  async preview(tenantId: string, session: AuthSession, id: string): Promise<LessonPlayback> {
    const { lesson, name } = await withTenant(this.db, tenantId, async (tx) => {
      const found = await this.lessons.scoped(tx, session, id);
      const [user] = await tx
        .select({ name: tenantUsers.displayName })
        .from(tenantUsers)
        .where(eq(tenantUsers.id, session.userId));
      return { lesson: found, name: user?.name };
    });
    if (!lesson.videoId) throw notAVideo();
    if (lesson.status !== 'ready') throw new AppException('CONFLICT', 409, 'This video is not ready yet');
    if (!name) throw new Error('Staff user not found');
    return this.pass(tenantId, lesson.videoId, lesson.durationSec, name);
  }

  /** The playback credential. Callers have already decided that this viewer may watch. */
  async pass(
    tenantId: string,
    videoId: string,
    durationSec: number | null,
    watermark: string,
  ): Promise<LessonPlayback> {
    const { url, expiresAt } = await askProvider(
      this.videos.createPlaybackUrl({ tenantId, videoId, expiresInSec: playbackTtlSec(durationSec) }),
    );
    return { url, expiresAt: expiresAt.toISOString(), watermark };
  }

  /**
   * Provider webhook: which video changed, nothing more. The tenant comes from our own row, and a
   * job then asks the provider for the facts. Unknown videos change nothing.
   */
  async webhook(event: string, webhook: Extract<VideoWebhook, { valid: true }>): Promise<void> {
    if (!webhook.videoId) return;
    const videoId = webhook.videoId;
    const { rows } = await this.db.execute<{ tenant_id: string }>(
      sql`select tenant_id from public.video_tenants(${videoId}::uuid)`,
    );
    for (const { tenant_id: tenantId } of rows) {
      const found = await withTenant(this.db, tenantId, (tx) =>
        tx.select({ id: lessons.id }).from(lessons).where(eq(lessons.videoId, videoId)),
      );
      // A full queue or outage rejects: the provider then delivers again.
      for (const { id } of found) await this.jobs.add('videos', { kind: 'sync', tenantId, lessonId: id, event });
    }
  }

  /** This tenant's folder at the provider, made at the first upload. */
  private async collection(tenantId: string): Promise<string> {
    const read = () =>
      withTenant(this.db, tenantId, async (tx) => {
        const [row] = await tx.select({ id: tenantSettings.videoCollectionId }).from(tenantSettings);
        return row?.id ?? undefined;
      });
    const existing = await read();
    if (existing) return existing;
    const { collectionId } = await askProvider(this.videos.createCollection({ tenantId }));
    await withTenant(this.db, tenantId, async (tx) => {
      await tx.insert(tenantSettings).values({ tenantId }).onConflictDoNothing({ target: tenantSettings.tenantId });
      // Two first uploads at once: the first folder wins, the other stays empty.
      await tx
        .update(tenantSettings)
        .set({ videoCollectionId: collectionId })
        .where(isNull(tenantSettings.videoCollectionId));
    });
    return (await read()) ?? collectionId;
  }

  private insert(tenantId: string, session: AuthSession, body: CreateBody, videoId: string): Promise<Lesson> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const classId = await this.lessons.openClass(tx, session, body.classId);
      // Raw inserts: the app role may only name the columns it is granted (0026, 0027).
      const { rows } = await tx.execute<{ id: string }>(sql`insert into public.lessons
        (tenant_id, class_id, month, title, notes, source, access, status, release_at, video_id, created_by)
        values (${tenantId}::uuid, ${classId}::uuid, ${body.month}::date, ${body.title}, ${body.notes || null},
          'video', ${body.access}::lesson_access, 'uploading', ${body.releaseAt ? new Date(body.releaseAt) : now},
          ${videoId}::uuid, ${session.userId}::uuid)
        returning id`);
      const id = rows[0]?.id;
      if (!id) throw new Error('Lesson not inserted');
      await tx.execute(sql`insert into ${lessonVideos} (tenant_id, video_id) values (${tenantId}::uuid, ${videoId}::uuid)`);
      const lesson = await this.lessons.one(tx, id);
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.create',
        entity: 'lesson',
        entityId: id,
        after: { classId, month: body.month, source: 'video', access: body.access, releaseAt: lesson.releaseAt },
      });
      return lesson;
    });
  }
}
