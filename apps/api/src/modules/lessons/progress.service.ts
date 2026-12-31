import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import { schema, withTenant, type Db } from '@remix/db';
import {
  MAX_POSITION_SEC,
  type API,
  type ContinueWatching,
  type LessonProgress,
} from '@remix/types/api';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import { DB } from '../db/db.module';
import { monthAccess } from '../fees/access';
import { MyLessonsService, published } from './my-lessons.service';

const { classes, lessonProgress, lessons } = schema;
type SaveBody = EndpointBody<typeof API.saveLessonProgress>;

/** How far back "continue watching" looks for a video that is still open to the student. */
const RECENT = 20;

/**
 * LES-09 — the student's place in a lesson (ADR 0010 §5). Every write passes the same access check
 * as watching, so nobody can start, finish or count as a viewer of a lesson they may not open.
 */
@Injectable()
export class ProgressService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly myLessons: MyLessonsService,
  ) {}

  save(tenantId: string, studentId: string, id: string, body: SaveBody): Promise<LessonProgress> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const { lesson } = await this.myLessons.watchable(tx, studentId, id, now);
      // Only a protected video tells us its position; the rest is started or done.
      const end = lesson.source === 'video' ? (lesson.durationSec ?? MAX_POSITION_SEC) : 0;
      const position =
        body.positionSec === undefined ? null : Math.min(body.positionSec, end, MAX_POSITION_SEC);
      const done = body.done ?? null;
      const { rows } = await tx.execute<{
        position_sec: number;
        furthest_sec: number;
        completed_at: Date | string | null;
      }>(sql`insert into public.lesson_progress as p
          (tenant_id, lesson_id, student_id, position_sec, furthest_sec, completed_at)
        values (${tenantId}::uuid, ${id}::uuid, ${studentId}::uuid, coalesce(${position}::int, 0),
          coalesce(${position}::int, 0), case when ${done}::boolean then ${now}::timestamptz end)
        on conflict (tenant_id, lesson_id, student_id) do update set
          position_sec = coalesce(${position}::int, p.position_sec),
          furthest_sec = greatest(p.furthest_sec, coalesce(${position}::int, 0)),
          completed_at = case when ${done}::boolean is null then p.completed_at
            when ${done}::boolean then coalesce(p.completed_at, ${now}::timestamptz) end
        returning position_sec, furthest_sec, completed_at`);
      const row = rows[0];
      if (!row) throw new Error('Progress not saved');
      return {
        positionSec: row.position_sec,
        furthestSec: row.furthest_sec,
        completedAt: row.completed_at ? new Date(row.completed_at).toISOString() : null,
      };
    });
  }

  /** The latest unfinished video the student may still open; the ledger decides, as everywhere. */
  continueWatching(tenantId: string, studentId: string): Promise<ContinueWatching> {
    return withTenant(this.db, tenantId, async (tx) => {
      const rows = await tx
        .select({ lesson: lessons, className: classes.name, positionSec: lessonProgress.positionSec })
        .from(lessonProgress)
        .innerJoin(
          lessons,
          and(eq(lessons.tenantId, lessonProgress.tenantId), eq(lessons.id, lessonProgress.lessonId)),
        )
        .innerJoin(classes, and(eq(classes.tenantId, lessons.tenantId), eq(classes.id, lessons.classId)))
        .where(
          and(
            eq(lessonProgress.studentId, studentId),
            isNull(lessonProgress.completedAt),
            gt(lessonProgress.positionSec, 0),
            eq(lessons.source, 'video'),
            published(this.clock.now()),
          ),
        )
        .orderBy(desc(lessonProgress.updatedAt), desc(lessonProgress.id))
        .limit(RECENT);
      const access = new Map<string, Awaited<ReturnType<typeof monthAccess>>>();
      for (const { lesson, className, positionSec } of rows) {
        if (lesson.access === 'paid') {
          const months = access.get(lesson.classId) ?? (await monthAccess(tx, studentId, lesson.classId));
          access.set(lesson.classId, months);
          if (months.get(lesson.month)?.unlocked !== true) continue;
        }
        return {
          item: {
            lessonId: lesson.id,
            title: lesson.title,
            classId: lesson.classId,
            className,
            month: lesson.month,
            positionSec,
            durationSec: lesson.durationSec,
          },
        };
      }
      return { item: null };
    });
  }
}
