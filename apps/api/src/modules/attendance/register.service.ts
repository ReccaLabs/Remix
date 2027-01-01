import { Inject, Injectable } from '@nestjs/common';
import { eq, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import type { API, AttendanceRow, AttendanceStatus, RegisterResponse } from '@remix/types/api';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { monthStart } from '../../common/time/business-date';
import { CLOCK, type Clock } from '../../common/time/clock';
import type { EndpointBody } from '../../common/validation/endpoint';
import { AuditService, type AuditEntry } from '../audit/audit.service';
import { actor, validation } from '../classes/class-support';
import { DB } from '../db/db.module';
import { isCounted } from './roster';
import { loadRoster, registerPeople, sessionTotals } from './roster-queries';
import { conflict, scopedSession, toClassSession, type SessionRow } from './sessions.service';

const { classSessions } = schema;

/** Rows per statement when a whole register is written. */
const WRITE_BATCH = 1000;

type MarkBody = EndpointBody<typeof API.markAttendance>;
type CloseBody = EndpointBody<typeof API.closeRegister>;

interface Change {
  studentId: string;
  before: { status: AttendanceStatus | null; manual: AttendanceStatus | null };
  after: { status: AttendanceStatus | null; manual: AttendanceStatus | null };
}

/**
 * ATT-01/02 — the register of one session. Only the manual value is written here; it wins over the
 * automatic one and can be taken back (ADR 0011 §11). Marking and closing lock the session row, so
 * two devices never decide on the same list at once.
 */
@Injectable()
export class RegisterService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  get(tenantId: string, session: AuthSession, id: string): Promise<RegisterResponse> {
    return withTenant(this.db, tenantId, async (tx) => {
      const found = await scopedSession(tx, session, id, 'attendance.read');
      return this.register(tx, found);
    });
  }

  mark(
    tenantId: string,
    session: AuthSession,
    id: string,
    body: MarkBody,
  ): Promise<RegisterResponse> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const found = await this.open(tx, session, id);
      const people = new Map((await this.people(tx, found.row)).map((p) => [p.studentId, p]));
      const changes: Change[] = [];
      for (const [i, mark] of body.marks.entries()) {
        const person = people.get(mark.studentId);
        if (!person)
          throw validation(`marks.${i}.studentId`, 'This student is not on the register');
        const manual = person.mark?.manualStatus ?? null;
        if (mark.status === manual) continue;
        changes.push({
          studentId: mark.studentId,
          before: { status: person.status, manual },
          after: { status: mark.status ?? person.mark?.autoStatus ?? null, manual: mark.status },
        });
      }
      await this.write(tx, tenantId, session, found.row.id, changes, now);
      return this.register(tx, found);
    });
  }

  /** "Mark the rest absent and finish". */
  close(
    tenantId: string,
    session: AuthSession,
    id: string,
    body: CloseBody,
  ): Promise<RegisterResponse> {
    const now = this.clock.now();
    return withTenant(this.db, tenantId, async (tx) => {
      const found = await this.open(tx, session, id);
      const { row } = found;
      if (row.startsAt > now) throw conflict('This class has not started yet');
      const unmarked = (await this.people(tx, row)).filter(
        (p) => p.status === null && isCounted(row.place, p),
      );
      if (unmarked.length !== body.expectedUnmarked)
        throw conflict('The number of unmarked students has changed. Check the register again');
      await this.write(
        tx,
        tenantId,
        session,
        row.id,
        unmarked.map((p) => ({
          studentId: p.studentId,
          before: { status: null, manual: null },
          after: { status: 'absent' as const, manual: 'absent' as const },
        })),
        now,
      );
      // The first finish stays on record; a later one only marks people who appeared since.
      let closed = row;
      if (!row.registerClosedAt) {
        const [updated] = await tx
          .update(classSessions)
          .set({ registerClosedAt: now, registerClosedBy: session.userId })
          .where(eq(classSessions.id, row.id))
          .returning();
        if (!updated) throw new Error('Register not closed');
        closed = updated;
      }
      if (!row.registerClosedAt || unmarked.length > 0) {
        await this.audit.record(tx, tenantId, {
          ...actor(session, now),
          action: 'attendance.register_close',
          entity: 'class_session',
          entityId: row.id,
          after: { classId: row.classId, markedAbsent: unmarked.length },
        });
      }
      return this.register(tx, { ...found, row: closed });
    });
  }

  /** The locked session of a register that may be changed. */
  private async open(tx: Tx, session: AuthSession, id: string) {
    const found = await scopedSession(tx, session, id, 'attendance.write', { lock: true });
    if (found.row.status === 'cancelled') throw conflict('This class was cancelled');
    return found;
  }

  private async people(tx: Tx, row: SessionRow) {
    const roster = await loadRoster(tx, row.classId, monthStart(row.startsAt), [row.id]);
    return registerPeople(roster, row.id);
  }

  /** Stores the manual values and one audit row for each, in the caller's transaction. */
  private async write(
    tx: Tx,
    tenantId: string,
    session: AuthSession,
    sessionId: string,
    changes: readonly Change[],
    now: Date,
  ): Promise<void> {
    // One statement holds at most 65,535 parameters and a mass class can be larger than that.
    for (let from = 0; from < changes.length; from += WRITE_BATCH) {
      const batch = changes.slice(from, from + WRITE_BATCH);
      const values = batch.map(({ studentId, after }) =>
        after.manual === null
          ? sql`(${tenantId}::uuid, ${sessionId}::uuid, ${studentId}::uuid, null, null, null)`
          : sql`(${tenantId}::uuid, ${sessionId}::uuid, ${studentId}::uuid, ${after.manual}::attendance_status, ${session.userId}::uuid, ${now}::timestamptz)`,
      );
      const { rows } = await tx.execute<{
        id: string;
        student_id: string;
      }>(sql`insert into public.attendance
        (tenant_id, session_id, student_id, manual_status, manual_by, manual_at)
        values ${sql.join(values, sql`, `)}
        on conflict (tenant_id, session_id, student_id) do update
          set manual_status = excluded.manual_status, manual_by = excluded.manual_by, manual_at = excluded.manual_at
        returning id, student_id`);
      const ids = new Map(rows.map((r) => [r.student_id, r.id]));
      await this.audit.recordMany(
        tx,
        tenantId,
        batch.map(({ studentId, before, after }): AuditEntry => ({
          ...actor(session, now),
          action: 'attendance.mark',
          entity: 'attendance',
          entityId: ids.get(studentId) ?? null,
          before,
          after: { ...after, sessionId, studentId },
        })),
      );
    }
  }

  private async register(
    tx: Tx,
    { row, klass }: Awaited<ReturnType<typeof scopedSession>>,
  ): Promise<RegisterResponse> {
    const roster = await loadRoster(tx, row.classId, monthStart(row.startsAt), [row.id]);
    const rows: AttendanceRow[] = registerPeople(roster, row.id)
      .map(({ studentId, studentNo, displayName, paid, status, mark }) => {
        const manual = mark?.manualStatus ?? null;
        return {
          studentId,
          studentNo,
          displayName,
          paid,
          status,
          source: manual ? ('manual' as const) : (mark?.autoSource ?? null),
          automaticStatus: mark?.autoStatus ?? null,
          joinedAt: mark?.joinedAt?.toISOString() ?? null,
          secondsPresent: mark?.secondsPresent ?? null,
          markedByName: manual ? (mark?.markedByName ?? null) : null,
          markedAt: manual ? (mark?.manualAt?.toISOString() ?? null) : null,
          // LIV-07 (5-E) sends it.
          absentSms: 'none' as const,
        };
      })
      .sort(
        (a, b) =>
          a.displayName.localeCompare(b.displayName) || a.studentNo.localeCompare(b.studentNo),
      );
    return {
      session: toClassSession(row, klass),
      totals: sessionTotals(row, roster),
      // Zoom arrives in 5-E.
      import: { state: 'none', syncedAt: null, unrecognised: 0 },
      rows,
    };
  }
}
