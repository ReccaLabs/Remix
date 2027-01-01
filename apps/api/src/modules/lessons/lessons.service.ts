import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, ilike, isNull, sql, type SQL } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import {
  youtubeVideoId,
  type API,
  type Lesson,
  type LessonStatus,
  type ListLessonsResponse,
} from '@remix/types/api';
import type { z } from 'zod';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import { JOB_PRODUCER, type JobProducer } from '../../jobs/job-producer';
import { AuditService } from '../audit/audit.service';
import { actor, classNotFound, inIds, validation } from '../classes/class-support';
import { DB } from '../db/db.module';
import { visibleClassIds } from '../people/scope';

const { classes, lessons, lessonTutes } = schema;

/** LES-09 — different students who started the lesson: one progress row each. */
const views = sql<number>`(select count(*)::int from public.lesson_progress p
  where p.tenant_id = ${lessons.tenantId} and p.lesson_id = ${lessons.id})`;

/** Join condition: the tute a lesson has now (at most one, migration 0028). */
export const tuteOf = and(
  eq(lessonTutes.tenantId, lessons.tenantId),
  eq(lessonTutes.lessonId, lessons.id),
  isNull(lessonTutes.deletedAt),
);
type ListQuery = z.output<(typeof API.listLessons)['query']>;
type CreateYoutubeBody = EndpointBody<typeof API.createYoutubeLesson>;
type UpdateBody = EndpointBody<typeof API.updateLesson>;
type LessonRow = typeof lessons.$inferSelect;

/** One page of the admin list; filters narrow it, `truncated` says so when they should. */
export const LESSON_LIST_LIMIT = 200;

export const lessonNotFound = () => new AppException('NOT_FOUND', 404, 'Lesson not found');
const escapeLike = (text: string) => text.replace(/[\\%_]/g, (c) => `\\${c}`);

function statusOf(row: LessonRow, now: Date): LessonStatus {
  return row.status === 'ready' && row.releaseAt > now ? 'scheduled' : row.status;
}

/**
 * LES-01/03/05 — lessons as staff manage them. Permission is checked by the controller; teachers
 * are limited to their own classes here (STF-02), and a class or lesson outside that scope is a
 * plain 404. Every change is audited in the same transaction.
 */
@Injectable()
export class LessonsService {
  private readonly logger = new Logger('Lessons');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(JOB_PRODUCER) private readonly jobs: JobProducer,
    private readonly audit: AuditService,
  ) {}

  list(tenantId: string, session: AuthSession, query: ListQuery): Promise<ListLessonsResponse> {
    return withTenant(this.db, tenantId, async (tx) => {
      const scope = await visibleClassIds(tx, session, 'lessons.read');
      const rows = await this.rows(
        tx,
        and(
          scope ? inIds(lessons.classId, scope) : undefined,
          query.classId ? eq(lessons.classId, query.classId) : undefined,
          query.month ? eq(lessons.month, query.month) : undefined,
          query.source ? eq(lessons.source, query.source) : undefined,
          query.q ? ilike(lessons.title, `%${escapeLike(query.q)}%`) : undefined,
        ),
        LESSON_LIST_LIMIT + 1,
      );
      return {
        items: rows.slice(0, LESSON_LIST_LIMIT),
        truncated: rows.length > LESSON_LIST_LIMIT,
      };
    });
  }

  createYoutube(tenantId: string, session: AuthSession, body: CreateYoutubeBody): Promise<Lesson> {
    const now = this.clock.now();
    const youtubeId = youtubeVideoId(body.url);
    if (!youtubeId) throw validation('url', 'Paste a link to one YouTube video');
    return withTenant(this.db, tenantId, async (tx) => {
      const classId = await this.openClass(tx, session, body.classId);
      // Raw insert: the app role may only name the columns it is granted (migration 0026).
      const { rows } = await tx.execute<{ id: string }>(sql`insert into public.lessons
        (tenant_id, class_id, month, title, notes, source, access, status, release_at, youtube_id, created_by)
        values (${tenantId}::uuid, ${classId}::uuid, ${body.month}::date, ${body.title}, ${body.notes || null},
          'youtube', 'free', 'ready', ${body.releaseAt ? new Date(body.releaseAt) : now}, ${youtubeId}, ${session.userId}::uuid)
        returning id`);
      const id = rows[0]?.id;
      if (!id) throw new Error('Lesson not inserted');
      const lesson = await this.one(tx, id);
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.create',
        entity: 'lesson',
        entityId: id,
        after: {
          classId,
          month: body.month,
          source: 'youtube',
          access: 'free',
          releaseAt: lesson.releaseAt,
        },
      });
      return lesson;
    });
  }

  update(tenantId: string, session: AuthSession, id: string, body: UpdateBody): Promise<Lesson> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const current = await this.scoped(tx, session, id, { lock: true });
      if (body.access === 'paid' && current.source === 'youtube')
        throw validation('access', 'YouTube videos cannot be protected, so they stay free');
      const changes = {
        ...(body.title !== undefined && { title: body.title }),
        ...(body.notes !== undefined && { notes: body.notes || null }),
        ...(body.month !== undefined && { month: body.month }),
        ...(body.access !== undefined && { access: body.access }),
        ...(body.releaseAt !== undefined && { releaseAt: new Date(body.releaseAt) }),
      };
      await tx.update(lessons).set(changes).where(eq(lessons.id, id));
      // Who can watch follows from these three; the wording of a lesson is not worth a copy.
      const rule = (r: Pick<LessonRow, 'month' | 'access' | 'releaseAt'>) => ({
        month: r.month,
        access: r.access,
        releaseAt: r.releaseAt.toISOString(),
      });
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.update',
        entity: 'lesson',
        entityId: id,
        before: rule(current),
        after: { ...rule({ ...current, ...changes }), fields: Object.keys(changes) },
      });
      return this.one(tx, id);
    });
  }

  async remove(tenantId: string, session: AuthSession, id: string): Promise<undefined> {
    const now = this.clock.now();
    const { videoId, tuteId } = await withTenant(this.db, tenantId, async (tx) => {
      const current = await this.scoped(tx, session, id, { lock: true });
      await tx.update(lessons).set({ deletedAt: now }).where(eq(lessons.id, id));
      await this.audit.record(tx, tenantId, {
        ...actor(session, now),
        action: 'lesson.delete',
        entity: 'lesson',
        entityId: id,
        before: {
          classId: current.classId,
          month: current.month,
          source: current.source,
          title: current.title,
        },
      });
      const [tute] = await tx
        .update(lessonTutes)
        .set({ deletedAt: now })
        .where(and(eq(lessonTutes.lessonId, id), isNull(lessonTutes.deletedAt)))
        .returning({ id: lessonTutes.id });
      return { videoId: current.videoId, tuteId: tute?.id };
    });
    // After commit. If one of these is lost, the sweep removes the files.
    try {
      if (videoId) await this.jobs.add('videos', { kind: 'remove', tenantId, lessonId: id });
      if (tuteId) await this.jobs.add('tutes', { kind: 'remove', tenantId, tuteId });
    } catch (error) {
      this.logger.error(
        { tenantId, lessonId: id, err: error },
        'Lesson file removal enqueue failed',
      );
    }
    return undefined;
  }

  /** The class a new lesson goes into: visible to this person (else 404) and not archived. */
  async openClass(tx: Tx, session: AuthSession, classId: string): Promise<string> {
    const scope = await visibleClassIds(tx, session, 'lessons.read');
    const [klass] = await tx
      .select({ id: classes.id, archivedAt: classes.archivedAt })
      .from(classes)
      .where(eq(classes.id, classId));
    if (!klass || (scope && !scope.includes(klass.id))) throw classNotFound();
    if (klass.archivedAt) throw validation('classId', 'This class is archived');
    return klass.id;
  }

  /** The stored lesson; 404 when missing, deleted or outside a teacher's scope. */
  async scoped(
    tx: Tx,
    session: AuthSession,
    id: string,
    options: { lock?: boolean } = {},
  ): Promise<LessonRow> {
    const scope = await visibleClassIds(tx, session, 'lessons.read');
    const query = tx
      .select()
      .from(lessons)
      .where(and(eq(lessons.id, id), isNull(lessons.deletedAt)));
    const [row] = await (options.lock ? query.for('update') : query);
    if (!row || (scope && !scope.includes(row.classId))) throw lessonNotFound();
    return row;
  }

  /** The lesson as staff see it. Callers have checked the scope. */
  async one(tx: Tx, id: string): Promise<Lesson> {
    const [row] = await this.rows(tx, eq(lessons.id, id), 1);
    if (!row) throw lessonNotFound();
    return row;
  }

  private async rows(tx: Tx, where: SQL | undefined, limit: number): Promise<Lesson[]> {
    const now = this.clock.now();
    const found = await tx
      .select({
        lesson: lessons,
        className: classes.name,
        views,
        tute: {
          name: lessonTutes.name,
          sizeBytes: lessonTutes.sizeBytes,
          status: lessonTutes.status,
          failure: lessonTutes.failure,
        },
      })
      .from(lessons)
      .innerJoin(
        classes,
        and(eq(classes.tenantId, lessons.tenantId), eq(classes.id, lessons.classId)),
      )
      .leftJoin(lessonTutes, tuteOf)
      .where(and(isNull(lessons.deletedAt), where))
      .orderBy(desc(lessons.month), desc(lessons.releaseAt), desc(lessons.id))
      .limit(limit);
    return found.map(({ lesson, className, tute, views: count }) => ({
      id: lesson.id,
      classId: lesson.classId,
      className,
      month: lesson.month,
      title: lesson.title,
      notes: lesson.notes,
      source: lesson.source,
      access: lesson.access,
      status: statusOf(lesson, now),
      releaseAt: lesson.releaseAt.toISOString(),
      durationSec: lesson.durationSec,
      youtubeId: lesson.youtubeId,
      tute,
      views: count,
      createdAt: lesson.createdAt.toISOString(),
    }));
  }
}
