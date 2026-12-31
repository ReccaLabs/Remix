import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, lte, type SQL } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import type { MyClassLessonsResponse, MyLesson } from '@remix/types/api';
import { AppException } from '../../common/errors/app-exception';
import { monthStart } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import { classNotFound } from '../classes/class-support';
import { DB } from '../db/db.module';
import { monthAccess } from '../fees/access';
import { lessonNotFound } from './lessons.service';

const { classes, enrollments, lessons, tenantUsers } = schema;
type Enrolment = Pick<typeof enrollments.$inferSelect, 'fromMonth' | 'toMonth'>;

const covers = (rows: readonly Enrolment[], month: string) =>
  rows.some((e) => e.fromMonth <= month && (e.toMonth === null || e.toMonth >= month));

/** What a student may know about: ready, released and not deleted. */
const published = (now: Date): SQL | undefined =>
  and(isNull(lessons.deletedAt), eq(lessons.status, 'ready'), lte(lessons.releaseAt, now));

/**
 * LES-07/08 — lessons as a student sees them (ADR 0010 §2). Whether a paid month is open comes only
 * from the ledger (`monthAccess`), read in the same transaction as the lesson. The three refusals:
 * 404 for anything the student has no business knowing about, 403 `PAYMENT_REQUIRED` for a paid
 * lesson of a month they were enrolled in, and never a video or YouTube id in a locked answer.
 */
@Injectable()
export class MyLessonsService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  classLessons(
    tenantId: string,
    studentId: string,
    classId: string,
    asked: string | undefined,
  ): Promise<MyClassLessonsResponse> {
    const now = this.clock.now();
    const current = monthStart(now);
    return withTenant(this.db, tenantId, async (tx) => {
      const enrolled = await this.enrolments(tx, studentId, classId);
      const klass = enrolled.length > 0 ? await this.klass(tx, classId) : undefined;
      if (!klass) throw classNotFound();
      const access = await monthAccess(tx, studentId, classId);
      const mine = (month: string) => covers(enrolled, month) || access.get(month)?.unlocked === true;

      const withLessons = await tx
        .selectDistinct({ month: lessons.month })
        .from(lessons)
        .where(and(eq(lessons.classId, classId), published(now)));
      const months = [...new Set([current, ...withLessons.map((r) => r.month), ...access.keys()])]
        .filter(mine)
        .sort()
        .reverse();
      const month = asked ?? (months.includes(current) ? current : (months[0] ?? current));
      if (asked && !months.includes(asked)) throw lessonNotFound();

      const unlocked = access.get(month)?.unlocked ?? false;
      const items = mine(month)
        ? await tx
            .select()
            .from(lessons)
            .where(and(eq(lessons.classId, classId), eq(lessons.month, month), published(now)))
            .orderBy(asc(lessons.releaseAt), asc(lessons.id))
        : [];
      return {
        ...klass,
        month,
        months: months.map((m) => ({
          month: m,
          unlocked: access.get(m)?.unlocked ?? false,
          openCents: access.get(m)?.openCents ?? null,
        })),
        items: items.map((l) => ({
          id: l.id,
          title: l.title,
          source: l.source,
          access: l.access,
          durationSec: l.durationSec,
          releaseAt: l.releaseAt.toISOString(),
          locked: l.access === 'paid' && !unlocked,
        })),
      };
    });
  }

  lesson(tenantId: string, studentId: string, id: string): Promise<MyLesson> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const [lesson] = await tx
        .select()
        .from(lessons)
        .where(and(eq(lessons.id, id), published(now)));
      if (!lesson) throw lessonNotFound();
      const enrolled = await this.enrolments(tx, studentId, lesson.classId);
      if (lesson.access === 'paid') {
        const access = await monthAccess(tx, studentId, lesson.classId);
        if (access.get(lesson.month)?.unlocked !== true) {
          if (!covers(enrolled, lesson.month)) throw lessonNotFound();
          throw new AppException('PAYMENT_REQUIRED', 403, 'Pay this month to open the lesson');
        }
      }
      const klass = await this.klass(tx, lesson.classId);
      if (!klass) throw lessonNotFound();
      return {
        ...klass,
        id: lesson.id,
        month: lesson.month,
        title: lesson.title,
        notes: lesson.notes,
        source: lesson.source,
        access: lesson.access,
        durationSec: lesson.durationSec,
        youtubeId: lesson.youtubeId,
        enrolled: covers(enrolled, monthStart(now)),
      };
    });
  }

  private enrolments(tx: Tx, studentId: string, classId: string): Promise<Enrolment[]> {
    return tx
      .select({ fromMonth: enrollments.fromMonth, toMonth: enrollments.toMonth })
      .from(enrollments)
      .where(and(eq(enrollments.studentId, studentId), eq(enrollments.classId, classId)));
  }

  private async klass(tx: Tx, classId: string) {
    const [row] = await tx
      .select({
        classId: classes.id,
        className: classes.name,
        teacherName: tenantUsers.displayName,
      })
      .from(classes)
      .leftJoin(
        tenantUsers,
        and(eq(tenantUsers.tenantId, classes.tenantId), eq(tenantUsers.id, classes.teacherId)),
      )
      .where(eq(classes.id, classId));
    return row;
  }
}
