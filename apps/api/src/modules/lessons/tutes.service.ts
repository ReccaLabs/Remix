import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import {
  TUTE_CONTENT_TYPE,
  type API,
  type Lesson,
  type MyTuteDownload,
  type SignedUrl,
  type StartTuteResponse,
} from '@remix/types/api';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import {
  MAX_SIGNED_URL_TTL_SEC,
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../../integrations/storage/storage.provider';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import type { JobPayload } from '../../jobs/queues';
import { AuditService } from '../audit/audit.service';
import { actor } from '../classes/class-support';
import { DB } from '../db/db.module';
import { relativeKey } from '../slips/slip-keys';
import { LessonsService } from './lessons.service';
import { MyLessonsService } from './my-lessons.service';
import { COPY_RETENTION_MS } from './tute-jobs';

const { lessons, lessonTutes } = schema;
type TuteRow = typeof lessonTutes.$inferSelect;
type File = EndpointBody<typeof API.startTute>;

/** How long the student's page waits before it asks again. */
const RETRY_AFTER_SEC = 2;
/** Stop handing a copy out while its URL could still outlive it. */
const COPY_USABLE_MS = COPY_RETENTION_MS - 2 * MAX_SIGNED_URL_TTL_SEC * 1000;

const tuteNotFound = () => new AppException('NOT_FOUND', 404, 'This lesson has no tute');
const conflict = (title: string) => new AppException('CONFLICT', 409, title);

/** LES-04/10 — tutes: upload, staff copy and the student's watermarked copy (ADR 0010 §6). */
@Injectable()
export class TutesService {
  private readonly logger = new Logger('Tutes');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(JOB_PRODUCER) private readonly jobs: JobProducer,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly lessons: LessonsService,
    private readonly myLessons: MyLessonsService,
    private readonly audit: AuditService,
  ) {}

  /** A lesson that is a PDF. It appears to students once the file has been checked. */
  createLesson(
    tenantId: string,
    session: AuthSession,
    body: EndpointBody<typeof API.createPdfLesson>,
  ): Promise<StartTuteResponse> {
    const now = this.clock.now();
    return this.begin(tenantId, session, body.file, async (tx) => {
      const classId = await this.lessons.openClass(tx, session, body.classId);
      // Raw insert: the app role may only name the columns it is granted (migration 0026).
      const { rows } = await tx.execute<{ id: string }>(sql`insert into public.lessons
        (tenant_id, class_id, month, title, notes, source, access, status, release_at, created_by)
        values (${tenantId}::uuid, ${classId}::uuid, ${body.month}::date, ${body.title}, ${body.notes || null},
          'pdf', ${body.access}::lesson_access, 'uploading', ${body.releaseAt ? new Date(body.releaseAt) : now},
          ${session.userId}::uuid)
        returning id`);
      const id = rows[0]?.id;
      if (!id) throw new Error('Lesson not inserted');
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.create',
        entity: 'lesson',
        entityId: id,
        after: {
          classId,
          month: body.month,
          source: 'pdf',
          access: body.access,
          releaseAt: body.releaseAt ?? now.toISOString(),
        },
      });
      return id;
    });
  }

  /** Attach a tute to a lesson, or upload again after a failure. */
  start(
    tenantId: string,
    session: AuthSession,
    lessonId: string,
    file: File,
  ): Promise<StartTuteResponse> {
    return this.begin(tenantId, session, file, async (tx) => {
      const lesson = await this.lessons.scoped(tx, session, lessonId, { lock: true });
      const current = await activeTute(tx, lessonId);
      if (current?.status === 'ready' || current?.status === 'processing')
        throw conflict('Remove the current tute first');
      if (current)
        await tx
          .update(lessonTutes)
          .set({ deletedAt: this.clock.now() })
          .where(eq(lessonTutes.id, current.id));
      if (lesson.source === 'pdf')
        await tx.update(lessons).set({ status: 'uploading' }).where(eq(lessons.id, lessonId));
      return lessonId;
    });
  }

  async submit(tenantId: string, session: AuthSession, lessonId: string): Promise<Lesson> {
    const now = this.clock.now();
    const { tuteId, lesson } = await withTenant(this.db, tenantId, async (tx) => {
      const row = await this.lessons.scoped(tx, session, lessonId, { lock: true });
      const tute = await activeTute(tx, lessonId);
      if (!tute) throw tuteNotFound();
      if (tute.status === 'uploading') {
        await tx
          .update(lessonTutes)
          .set({ status: 'processing', submittedAt: now })
          .where(eq(lessonTutes.id, tute.id));
        if (row.source === 'pdf')
          await tx.update(lessons).set({ status: 'processing' }).where(eq(lessons.id, lessonId));
      }
      // Pressing the button twice is fine; the second one changes nothing.
      return {
        tuteId: tute.status === 'uploading' ? tute.id : undefined,
        lesson: await this.lessons.one(tx, lessonId),
      };
    });
    if (tuteId) await this.enqueue({ kind: 'check', tenantId, tuteId });
    return lesson;
  }

  async remove(tenantId: string, session: AuthSession, lessonId: string): Promise<undefined> {
    const now = this.clock.now();
    const tuteId = await withTenant(this.db, tenantId, async (tx) => {
      const lesson = await this.lessons.scoped(tx, session, lessonId, { lock: true });
      const tute = await activeTute(tx, lessonId);
      if (!tute) throw tuteNotFound();
      if (lesson.source === 'pdf')
        throw conflict('This lesson is its PDF. Delete the lesson instead');
      await tx.update(lessonTutes).set({ deletedAt: now }).where(eq(lessonTutes.id, tute.id));
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.tute_remove',
        entity: 'lesson',
        entityId: lessonId,
        before: { name: tute.name },
      });
      return tute.id;
    });
    await this.enqueue({ kind: 'remove', tenantId, tuteId });
    return undefined;
  }

  /** The checked file as it is, for the teacher. Before the release time too. */
  async staffFile(tenantId: string, session: AuthSession, lessonId: string): Promise<SignedUrl> {
    const tute = await withTenant(this.db, tenantId, async (tx) => {
      await this.lessons.scoped(tx, session, lessonId);
      return activeTute(tx, lessonId);
    });
    if (!tute) throw tuteNotFound();
    if (!tute.cleanKey) throw conflict('This tute is not ready yet');
    return this.sign(tenantId, tute.cleanKey, tute.name);
  }

  /**
   * The student's own copy. The access check of the lesson runs on every call, also while the copy
   * is being made, so a reversed payment stops the next URL.
   */
  async myCopy(tenantId: string, studentId: string, lessonId: string): Promise<MyTuteDownload> {
    const now = this.clock.now();
    const { tute, copy } = await withTenant(this.db, tenantId, async (tx) => {
      await this.myLessons.watchable(tx, studentId, lessonId, now);
      const found = await activeTute(tx, lessonId);
      if (found?.status !== 'ready') throw tuteNotFound();
      const usableSince = new Date(now.getTime() - COPY_USABLE_MS);
      const month = now.toISOString().slice(0, 7).replace('-', '/');
      const { rows } = await tx.execute<{ id: string; object_key: string; ready: boolean }>(sql`
        insert into public.tute_copies as c (tenant_id, tute_id, student_id, object_key, requested_at)
        values (${tenantId}::uuid, ${found.id}::uuid, ${studentId}::uuid,
          ${`${tenantId}/tute-copies/${month}/`} || uuidv7()::text || '.pdf', ${now})
        on conflict (tenant_id, tute_id, student_id) do update set
          requested_at = case when c.requested_at < ${usableSince} then excluded.requested_at else c.requested_at end,
          ready_at = case when c.requested_at < ${usableSince} then null else c.ready_at end
        returning id, object_key, ready_at is not null as ready`);
      const row = rows[0];
      if (!row) throw new Error('Tute copy not inserted');
      return { tute: found, copy: row };
    });
    if (copy.ready)
      return { state: 'ready', ...(await this.sign(tenantId, copy.object_key, tute.name)) };
    // `again`: the last attempt may have failed, or made a copy that was thrown away since.
    await this.jobs.add('tutes', { kind: 'stamp', tenantId, copyId: copy.id }, { again: true });
    return { state: 'preparing', retryAfterSec: RETRY_AFTER_SEC };
  }

  /** Insert the tute row in the transaction of `prepare`, then sign the upload. */
  private async begin(
    tenantId: string,
    session: AuthSession,
    file: File,
    prepare: (tx: Tx) => Promise<string>,
  ): Promise<StartTuteResponse> {
    const now = this.clock.now();
    const { objectKey, lesson } = await withTenant(this.db, tenantId, async (tx) => {
      const lessonId = await prepare(tx);
      const month = now.toISOString().slice(0, 7).replace('-', '/');
      // Server-generated key (ADR 0009); the file name is only ever text.
      const { rows } = await tx.execute<{ object_key: string }>(sql`insert into public.lesson_tutes
        (tenant_id, lesson_id, name, size_bytes, object_key, created_by, created_at)
        values (${tenantId}::uuid, ${lessonId}::uuid, ${file.name}, ${file.sizeBytes},
          ${`${tenantId}/tutes/${month}/`} || uuidv7()::text || '.pdf', ${session.userId}::uuid, ${now})
        returning object_key`);
      const key = rows[0]?.object_key;
      if (!key) throw new Error('Tute not inserted');
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.tute_add',
        entity: 'lesson',
        entityId: lessonId,
        after: { name: file.name, sizeBytes: file.sizeBytes },
      });
      return { objectKey: key, lesson: await this.lessons.one(tx, lessonId) };
    });
    const signed = await this.storage.createUploadUrl({
      tenantId,
      key: relativeKey(tenantId, objectKey),
      contentType: TUTE_CONTENT_TYPE,
      sizeBytes: file.sizeBytes,
      expiresInSec: MAX_SIGNED_URL_TTL_SEC,
    });
    return {
      lesson,
      upload: {
        url: signed.url,
        headers: signed.headers,
        expiresAt: signed.expiresAt.toISOString(),
      },
    };
  }

  private async sign(tenantId: string, fullKey: string, name: string): Promise<SignedUrl> {
    const { url, expiresAt } = await this.storage.createDownloadUrl({
      tenantId,
      key: relativeKey(tenantId, fullKey),
      expiresInSec: MAX_SIGNED_URL_TTL_SEC,
      // Only ASCII survives in the header, so a Sinhala or Tamil name may leave nothing to show.
      downloadName: /[A-Za-z0-9]/.test(name.replace(/\.pdf$/i, '')) ? name : 'tute.pdf',
    });
    return { url, expiresAt: expiresAt.toISOString() };
  }

  /** After commit. If it is lost, the sweep does the work a few minutes later. */
  private async enqueue(payload: JobPayload<'tutes'>): Promise<void> {
    try {
      await this.jobs.add('tutes', payload);
    } catch (error) {
      this.logger.error(
        { tenantId: payload.tenantId, kind: payload.kind, err: error },
        'Tute job enqueue failed',
      );
    }
  }
}

async function activeTute(tx: Tx, lessonId: string): Promise<TuteRow | undefined> {
  const [row] = await tx
    .select()
    .from(lessonTutes)
    .where(and(eq(lessonTutes.lessonId, lessonId), isNull(lessonTutes.deletedAt)));
  return row;
}
