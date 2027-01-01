import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import { TUTE_CONTENT_TYPE, TUTE_MAX_BYTES, type TuteFailure } from '@remix/types/api';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  ObjectTooLargeError,
  STORAGE_PROVIDER,
  type StorageProvider,
} from '../../integrations/storage/storage.provider';
import type { JobProducer } from '../../jobs/job-producer';
import { FEES_SYSTEM_TENANT, type JobPayload } from '../../jobs/queues';
import { DB } from '../db/db.module';
import { relativeKey } from '../slips/slip-keys';
import { watermarkPhone } from './playback';
import { checkPdf, rewritePdf, TutePdfError, tuteWatermark } from './tute-pdf';

const { lessons, lessonTutes, tuteCopies, students, tenantUsers } = schema;
type TuteRow = typeof lessonTutes.$inferSelect;

/** Longer than any presigned PUT lives (≤ 10 min): after this nobody can write the upload again. */
const PUT_EXPIRED_AFTER_MS = 15 * 60 * 1000;
/** An upload nobody finished. */
export const UPLOAD_ABANDONED_AFTER_MS = 24 * 60 * 60 * 1000;
/** A check that takes this long has lost its job. */
const REQUEUE_AFTER_MS = 10 * 60 * 1000;
/** Student copies are personal data that can be made again, so they do not stay. */
export const COPY_RETENTION_MS = 24 * 60 * 60 * 1000;
/** Per tenant and sweep; the next one continues. */
const SWEEP_BATCH = 100;

export const TUTE_SCHEDULES = {
  sweep: { pattern: '*/10 * * * *', tz: 'Asia/Colombo' },
} as const;

/** `tutes/2026/10/<random>.pdf` → `tutes/2026/10/<tuteId>.pdf`: the same on every attempt. */
const cleanKeyFor = (uploadKey: string, tuteId: string) =>
  `${uploadKey.slice(0, uploadKey.lastIndexOf('/'))}/${tuteId}.pdf`;

/**
 * The `tutes` queue (ADR 0010 §6). Keys are derived from ids and every state change is guarded, so
 * a job that runs twice converges.
 */
@Injectable()
export class TuteJobRunner {
  private readonly logger = new Logger('TuteJobs');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(STORAGE_PROVIDER) private readonly storage: StorageProvider,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  /** `jobs` fans out and repairs (worker only); injecting it here would be circular, as for slips. */
  async run(payload: JobPayload<'tutes'>, jobs?: JobProducer): Promise<void> {
    if (payload.kind === 'check') return this.check(payload.tenantId, payload.tuteId);
    if (payload.kind === 'stamp') return this.stamp(payload.tenantId, payload.copyId);
    if (payload.kind === 'remove') return this.remove(payload.tenantId, payload.tuteId);
    if (payload.kind === 'sweep') {
      await this.sweep(payload.tenantId, jobs);
      return;
    }
    if (!jobs) throw new Error('The sweep tick needs a job producer');
    // Ticks touch no tenant rows: only the narrow tenant-id discovery function (ADR 0012). Suspended
    // and cancelled institutes too: their students' copies must not outlive the day either.
    const tenants = (
      await this.db.execute<{ id: string }>(sql`select id from public.file_cleanup_tenants()`)
    ).rows;
    const slot = `${this.clock.now().toISOString().slice(0, 15)}0`;
    for (const tenant of tenants) {
      if (tenant.id === FEES_SYSTEM_TENANT) continue;
      await jobs.add('tutes', { kind: 'sweep', tenantId: tenant.id, slot });
    }
  }

  /** Check an uploaded file and store the rewritten version; only that one is ever handed out. */
  async check(tenantId: string, tuteId: string): Promise<void> {
    const tute = await this.tute(tenantId, tuteId);
    if (!tute || tute.status !== 'processing' || tute.deletedAt) return;
    const upload = relativeKey(tenantId, tute.objectKey);
    const cleanKey = cleanKeyFor(upload, tuteId);
    let failure: TuteFailure | null = null;
    try {
      const stored = await this.storage.getObject({
        tenantId,
        key: upload,
        maxBytes: TUTE_MAX_BYTES,
      });
      if (stored) {
        const body = await checkPdf(stored.body);
        await this.storage.putObject({
          tenantId,
          key: cleanKey,
          body,
          contentType: TUTE_CONTENT_TYPE,
        });
      } else failure = 'not_uploaded';
    } catch (error) {
      if (error instanceof TutePdfError) failure = error.reason;
      else if (error instanceof ObjectTooLargeError) failure = 'too_complex';
      else throw error;
    }
    await withTenant(this.db, tenantId, (tx) =>
      settle(tx, tuteId, 'processing', failure, `${tenantId}/${cleanKey}`),
    );
    if (failure) this.logger.warn({ tenantId, tuteId, failure }, 'Tute refused');
    // Removed while it was being checked: the file just written must go too.
    if ((await this.tute(tenantId, tuteId))?.deletedAt)
      await this.storage.deleteObject({ tenantId, key: cleanKey });
  }

  /** LES-10 — write one student's copy. The request decided that the student may have it. */
  async stamp(tenantId: string, copyId: string): Promise<void> {
    const found = await withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({
          copyKey: tuteCopies.objectKey,
          readyAt: tuteCopies.readyAt,
          cleanKey: lessonTutes.cleanKey,
          name: tenantUsers.displayName,
          phone: tenantUsers.phone,
          studentNo: students.studentNo,
        })
        .from(tuteCopies)
        .innerJoin(
          lessonTutes,
          and(eq(lessonTutes.tenantId, tuteCopies.tenantId), eq(lessonTutes.id, tuteCopies.tuteId)),
        )
        .innerJoin(
          students,
          and(
            eq(students.tenantId, tuteCopies.tenantId),
            eq(students.userId, tuteCopies.studentId),
          ),
        )
        .innerJoin(
          tenantUsers,
          and(
            eq(tenantUsers.tenantId, tuteCopies.tenantId),
            eq(tenantUsers.id, tuteCopies.studentId),
          ),
        )
        .where(and(eq(tuteCopies.id, copyId), isNull(lessonTutes.deletedAt)));
      return row;
    });
    if (!found?.cleanKey || found.readyAt) return;
    // No name, no copy: one without a watermark cannot be traced.
    if (!found.phone) throw new Error('Student phone not found');
    const stored = await this.storage.getObject({
      tenantId,
      key: relativeKey(tenantId, found.cleanKey),
      // Rewriting can make a file a little larger than the upload was.
      maxBytes: TUTE_MAX_BYTES * 2,
    });
    if (!stored) throw new Error('The checked tute is missing');
    const body = await rewritePdf({
      pdf: stored.body,
      watermark: tuteWatermark(found.name, found.studentNo, watermarkPhone(found.phone)),
    });
    const key = relativeKey(tenantId, found.copyKey);
    await this.storage.putObject({ tenantId, key, body, contentType: TUTE_CONTENT_TYPE });
    const kept = await withTenant(this.db, tenantId, (tx) =>
      tx
        .update(tuteCopies)
        .set({ readyAt: this.clock.now() })
        .where(eq(tuteCopies.id, copyId))
        .returning({ id: tuteCopies.id }),
    );
    // The tute was removed meanwhile, and its copies with it.
    if (!kept.length) await this.storage.deleteObject({ tenantId, key });
  }

  /** Delete every file of a deleted tute. Never touches one that is still attached. */
  async remove(tenantId: string, tuteId: string): Promise<void> {
    const tute = await this.tute(tenantId, tuteId);
    if (!tute?.deletedAt || tute.removedAt) return;
    const upload = relativeKey(tenantId, tute.objectKey);
    const copies = await withTenant(this.db, tenantId, (tx) =>
      tx.select({ id: tuteCopies.id }).from(tuteCopies).where(eq(tuteCopies.tuteId, tuteId)),
    );
    for (const copy of copies) await this.dropCopy(tenantId, copy.id);
    await this.storage.deleteObject({ tenantId, key: cleanKeyFor(upload, tuteId) });
    await this.storage.deleteObject({ tenantId, key: upload });
    // Until the upload URL has expired the file could come back, so the sweep looks once more.
    const now = this.clock.now();
    if (now.getTime() - tute.createdAt.getTime() < PUT_EXPIRED_AFTER_MS) return;
    await withTenant(this.db, tenantId, (tx) =>
      tx
        .update(lessonTutes)
        .set({ removedAt: now, originalRemovedAt: tute.originalRemovedAt ?? now })
        .where(eq(lessonTutes.id, tuteId)),
    );
  }

  /** Repairs lost jobs, gives up on abandoned uploads, and deletes files nobody needs any more. */
  async sweep(
    tenantId: string,
    jobs?: JobProducer,
  ): Promise<{ requeued: number; abandoned: number; removed: number; copies: number }> {
    const now = this.clock.now();
    const ago = (ms: number) => new Date(now.getTime() - ms);
    const done = { requeued: 0, abandoned: 0, removed: 0, copies: 0 };
    const due = await withTenant(this.db, tenantId, (tx) =>
      tx
        .select()
        .from(lessonTutes)
        .where(
          and(
            or(
              isNull(lessonTutes.originalRemovedAt),
              and(isNotNull(lessonTutes.deletedAt), isNull(lessonTutes.removedAt)),
            ),
            lt(lessonTutes.createdAt, ago(PUT_EXPIRED_AFTER_MS)),
            // Still uploading, and may be for a while: nothing to do yet.
            or(
              isNotNull(lessonTutes.deletedAt),
              sql`${lessonTutes.status} <> 'uploading'`,
              lt(lessonTutes.createdAt, ago(UPLOAD_ABANDONED_AFTER_MS)),
            ),
          ),
        )
        .orderBy(sql`random()`)
        .limit(SWEEP_BATCH),
    );
    for (const tute of due) {
      if (tute.deletedAt) {
        await this.remove(tenantId, tute.id);
        done.removed += 1;
      } else if (tute.status === 'processing') {
        if (!jobs || (tute.submittedAt && tute.submittedAt > ago(REQUEUE_AFTER_MS))) continue;
        await jobs.add('tutes', { kind: 'check', tenantId, tuteId: tute.id }, { again: true });
        done.requeued += 1;
      } else {
        if (tute.status === 'uploading') {
          await withTenant(this.db, tenantId, (tx) =>
            settle(tx, tute.id, 'uploading', 'not_uploaded', ''),
          );
          done.abandoned += 1;
        }
        // The checked version (if any) is what everybody uses from here on.
        await this.storage.deleteObject({ tenantId, key: relativeKey(tenantId, tute.objectKey) });
        await withTenant(this.db, tenantId, (tx) =>
          tx.update(lessonTutes).set({ originalRemovedAt: now }).where(eq(lessonTutes.id, tute.id)),
        );
      }
    }
    const old = ago(COPY_RETENTION_MS);
    const copies = await withTenant(this.db, tenantId, (tx) =>
      tx
        .select({ id: tuteCopies.id })
        .from(tuteCopies)
        .where(lt(tuteCopies.requestedAt, old))
        .limit(SWEEP_BATCH),
    );
    for (const copy of copies) if (await this.dropCopy(tenantId, copy.id, old)) done.copies += 1;
    if (Object.values(done).some(Boolean)) this.logger.log({ tenantId, ...done }, 'Tute sweep');
    return done;
  }

  /** Object and row together: the lock keeps a new request for the same copy waiting until both are gone. */
  private dropCopy(tenantId: string, copyId: string, requestedBefore?: Date): Promise<boolean> {
    return withTenant(this.db, tenantId, async (tx) => {
      const [copy] = await tx
        .select()
        .from(tuteCopies)
        .where(
          and(
            eq(tuteCopies.id, copyId),
            requestedBefore && lt(tuteCopies.requestedAt, requestedBefore),
          ),
        )
        .for('update');
      if (!copy) return false;
      await this.storage.deleteObject({ tenantId, key: relativeKey(tenantId, copy.objectKey) });
      await tx.delete(tuteCopies).where(eq(tuteCopies.id, copyId));
      return true;
    });
  }

  private tute(tenantId: string, id: string): Promise<TuteRow | undefined> {
    return withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx.select().from(lessonTutes).where(eq(lessonTutes.id, id));
      return row;
    });
  }
}

/** Write the result of a check. A PDF lesson is as ready as its file. */
async function settle(
  tx: Tx,
  tuteId: string,
  from: 'uploading' | 'processing',
  failure: TuteFailure | null,
  cleanKey: string,
): Promise<void> {
  const [tute] = await tx
    .update(lessonTutes)
    .set(failure ? { status: 'failed', failure } : { status: 'ready', cleanKey })
    .where(
      and(eq(lessonTutes.id, tuteId), eq(lessonTutes.status, from), isNull(lessonTutes.deletedAt)),
    )
    .returning({ lessonId: lessonTutes.lessonId });
  if (!tute) return;
  await tx
    .update(lessons)
    .set({ status: failure ? 'failed' : 'ready' })
    .where(
      and(eq(lessons.id, tute.lessonId), eq(lessons.source, 'pdf'), isNull(lessons.deletedAt)),
    );
}
