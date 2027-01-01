import { and, eq, isNull, sql } from 'drizzle-orm';
import { schema, type Tx } from '@remix/db';
import type { ClassPlace } from '@remix/types';
import type { AttendanceTotals } from '@remix/types/api';
import { inIds } from '../classes/class-support';
import { paidStudentIds } from '../fees/access';
import { totalsOf } from './roster';

const { attendance, enrollments, students, tenantUsers } = schema;

export interface Person {
  studentId: string;
  studentNo: string;
  displayName: string;
}

export type Mark = typeof attendance.$inferSelect & { markedByName: string | null };

/** Everything the registers of one class and Colombo month are made of. */
export interface Roster {
  enrolled: Map<string, Person>;
  paid: Set<string>;
  /** Session id → student id → stored values. */
  marks: Map<string, Map<string, Mark>>;
  /** People with a record who are no longer enrolled. */
  former: Map<string, Person>;
}

const person = {
  studentId: students.userId,
  studentNo: students.studentNo,
  displayName: tenantUsers.displayName,
};
const userOfStudent = and(
  eq(tenantUsers.tenantId, students.tenantId),
  eq(tenantUsers.id, students.userId),
);

export async function loadRoster(
  tx: Tx,
  classId: string,
  month: string,
  sessionIds: readonly string[],
): Promise<Roster> {
  const enrolledRows = await tx
    .selectDistinct(person)
    .from(enrollments)
    .innerJoin(
      students,
      and(eq(students.tenantId, enrollments.tenantId), eq(students.userId, enrollments.studentId)),
    )
    .innerJoin(tenantUsers, userOfStudent)
    .where(
      and(
        eq(enrollments.classId, classId),
        isNull(students.archivedAt),
        sql`${enrollments.fromMonth} <= ${month}`,
        sql`(${enrollments.toMonth} is null or ${enrollments.toMonth} >= ${month})`,
      ),
    );
  const enrolled = new Map(enrolledRows.map((p) => [p.studentId, p]));
  const paid = await paidStudentIds(tx, classId, month);

  const stored = await tx
    .select({ mark: attendance, markedByName: tenantUsers.displayName })
    .from(attendance)
    .leftJoin(
      tenantUsers,
      and(eq(tenantUsers.tenantId, attendance.tenantId), eq(tenantUsers.id, attendance.manualBy)),
    )
    .where(inIds(attendance.sessionId, sessionIds));
  const marks: Roster['marks'] = new Map();
  for (const { mark, markedByName } of stored) {
    const bySession = marks.get(mark.sessionId) ?? new Map<string, Mark>();
    bySession.set(mark.studentId, { ...mark, markedByName });
    marks.set(mark.sessionId, bySession);
  }

  const gone = [
    ...new Set(
      stored
        .filter((s) => s.mark.status && !enrolled.has(s.mark.studentId))
        .map((s) => s.mark.studentId),
    ),
  ];
  const formerRows = gone.length
    ? await tx
        .select(person)
        .from(students)
        .innerJoin(tenantUsers, userOfStudent)
        .where(inIds(students.userId, gone))
    : [];
  return { enrolled, paid, marks, former: new Map(formerRows.map((p) => [p.studentId, p])) };
}

/** The students on the register of one session: enrolled, or with a mark of their own. */
export function registerPeople(roster: Roster, sessionId: string) {
  const marks = roster.marks.get(sessionId);
  const former = [...(marks?.values() ?? [])]
    .filter((m) => m.status && !roster.enrolled.has(m.studentId))
    .flatMap((m) => roster.former.get(m.studentId) ?? []);
  return [...roster.enrolled.values(), ...former].map((p) => {
    const mark = marks?.get(p.studentId);
    return {
      ...p,
      mark,
      enrolled: roster.enrolled.has(p.studentId),
      paid: roster.paid.has(p.studentId),
      status: mark?.status ?? null,
    };
  });
}

/** A cancelled class expects nobody: nobody can be absent from it. */
export function sessionTotals(
  session: { id: string; place: ClassPlace; status: string },
  roster: Roster,
): AttendanceTotals {
  return totalsOf(
    session.place,
    session.status === 'cancelled' ? [] : registerPeople(roster, session.id),
  );
}
