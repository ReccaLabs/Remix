import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, lte, type SQL } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import type { LessonPlayback, LessonProgress, MyClassLessonsResponse, MyLesson } from '@remix/types/api';
import { AppException } from '../../common/errors/app-exception';
import { monthStart } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import { classNotFound } from '../classes/class-support';
import { DB } from '../db/db.module';
import { monthAccess } from '../fees/access';
import { lessonNotFound, tuteOf } from './lessons.service';
import { watermarkPhone } from './playback';
import { notAVideo, VideoLessonsService } from './video-lessons.service';

const { classes, enrollments, lessonProgress, lessons, lessonTutes, students, tenantUsers } = schema;
/** What a student sees of a tute; the file itself needs its own request. */
const readyTute = { name: lessonTutes.name, sizeBytes: lessonTutes.sizeBytes };
type Enrolment = Pick<typeof enrollments.$inferSelect, 'fromMonth' | 'toMonth'>;

const covers = (rows: readonly Enrolment[], month: string) =>
  rows.some((e) => e.fromMonth <= month && (e.toMonth === null || e.toMonth >= month));

/** What a student may know about: ready, released and not deleted. */
export const published = (now: Date): SQL | undefined =>
  and(isNull(lessons.deletedAt), eq(lessons.status, 'ready'), lte(lessons.releaseAt, now));

/** Join condition: this student's own progress, never anybody else's. */
const progressBy = (studentId: string) =>
  and(
    eq(lessonProgress.tenantId, lessons.tenantId),
    eq(lessonProgress.lessonId, lessons.id),
    eq(lessonProgress.studentId, studentId),
  );

/** The answer for a stored row; null when the student has not started (LES-09). */
export function progressOf(
  row: typeof lessonProgress.$inferSelect | null | undefined,
): LessonProgress | null {
  if (!row) return null;
  return {
    positionSec: row.positionSec,
    furthestSec: row.furthestSec,
    completedAt: row.completedAt?.toISOString() ?? null,
  };
}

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
    private readonly videos: VideoLessonsService,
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
      const mine = (month: string) =>
        covers(enrolled, month) || access.get(month)?.unlocked === true;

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
            .select({ lesson: lessons, tute: readyTute, progress: lessonProgress })
            .from(lessons)
            .leftJoin(lessonProgress, progressBy(studentId))
            .leftJoin(lessonTutes, and(tuteOf, eq(lessonTutes.status, 'ready')))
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
        items: items.map(({ lesson: l, tute, progress }) => {
          const locked = l.access === 'paid' && !unlocked;
          return {
            id: l.id,
            title: l.title,
            source: l.source,
            access: l.access,
            durationSec: l.durationSec,
            releaseAt: l.releaseAt.toISOString(),
            locked,
            tute: locked ? null : tute,
            progress: locked ? null : progressOf(progress),
          };
        }),
      };
    });
  }

  lesson(tenantId: string, studentId: string, id: string): Promise<MyLesson> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const { lesson, enrolled } = await this.watchable(tx, studentId, id, now);
      const klass = await this.klass(tx, lesson.classId);
      if (!klass) throw lessonNotFound();
      const [fee] = await tx
        .select({ feeCents: classes.feeCents })
        .from(classes)
        .where(eq(classes.id, lesson.classId));
      const [tute] = await tx
        .select(readyTute)
        .from(lessonTutes)
        .where(
          and(
            eq(lessonTutes.lessonId, id),
            eq(lessonTutes.status, 'ready'),
            isNull(lessonTutes.deletedAt),
          ),
        );
      const [progress] = await tx
        .select()
        .from(lessonProgress)
        .where(and(eq(lessonProgress.lessonId, id), eq(lessonProgress.studentId, studentId)));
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
        tute: tute ?? null,
        progress: progressOf(progress),
        feeCents: fee?.feeCents ?? 0,
        enrolled: covers(enrolled, monthStart(now)),
      };
    });
  }

  /** LES-06 — the same check as {@link lesson}, every time: a reversal stops the next token. */
  async playback(tenantId: string, studentId: string, id: string): Promise<LessonPlayback> {
    const { lesson, student } = await withTenant(this.db, tenantId, async (tx) => {
      const found = await this.watchable(tx, studentId, id, this.clock.now());
      const [who] = await tx
        .select({ studentNo: students.studentNo, phone: tenantUsers.phone })
        .from(students)
        .innerJoin(
          tenantUsers,
          and(eq(tenantUsers.tenantId, students.tenantId), eq(tenantUsers.id, students.userId)),
        )
        .where(eq(students.userId, studentId));
      return { lesson: found.lesson, student: who };
    });
    if (!lesson.videoId) throw notAVideo();
    // No name, no token: a video without a watermark cannot be traced.
    if (!student?.phone) throw new Error('Student not found');
    const watermark = `${student.studentNo} · ${watermarkPhone(student.phone)}`;
    return this.videos.pass(tenantId, lesson.videoId, lesson.durationSec, watermark);
  }

  /** The one access decision (ADR 0010 §2): the lesson, or the refusal this student should see. */
  async watchable(tx: Tx, studentId: string, id: string, now: Date) {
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
    return { lesson, enrolled };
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
