import { sql, type SQL } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../src/tenant';
import { connectAll, expectPgError, Rollback, rolledBack, rows } from './support';
import { createWorld, type World } from './tables';

/** ATT-01/02 (ADR 0011 §9–11): constraints and grants beyond the generated isolation suite. */
const db = connectAll();
let a: World;
let b: World;
beforeAll(async () => {
  [a, b] = await Promise.all([
    createWorld(db.owner, 'attendance-a'),
    createWorld(db.owner, 'attendance-b'),
  ]);
});

const asApp = (query: SQL) => withTenant(db.app, a.tenantId, (tx) => tx.execute(query));
const asOwner = (query: SQL) => withTenant(db.owner, a.tenantId, (tx) => tx.execute(query));
/** Runs one statement as the owner and rolls it back. */
const tryOwner = (query: SQL) =>
  withTenant(db.owner, a.tenantId, async (tx) => {
    await tx.execute(query);
    throw new Rollback();
  });

const session = (startsAt: string) =>
  sql`insert into class_sessions (tenant_id, class_id, starts_at, duration_minutes, place)
    values (${a.tenantId}::uuid, ${a.classId}::uuid, ${startsAt}::timestamptz, 120, 'hall')`;

describe('class_sessions', () => {
  it('allows one live session per class and start; a cancelled one makes room', async () => {
    const at = '2026-10-03T02:30:00Z';
    await expectPgError(asApp(session(at)), '23505');
    await rolledBack(
      withTenant(db.owner, a.tenantId, async (tx) => {
        await tx.execute(
          sql`update class_sessions set status = 'cancelled' where id = ${a.classSessionId}::uuid`,
        );
        await tx.execute(session(at));
        throw new Rollback();
      }),
    );
  });

  // The register (5-A); time, length, status and repeat of a session (5-C, 0038). Never its class
  // or where it is held.
  it('lets the app change neither the class nor the place of a session', async () => {
    for (const set of [sql`class_id = class_id`, sql`place = 'online'`])
      await expectPgError(
        asApp(sql`update class_sessions set ${set} where id = ${a.classSessionId}::uuid`),
        '42501',
      );
  });

  it('records who closed it and when together, and only a user of this institute', async () => {
    const close = (set: SQL) =>
      tryOwner(sql`update class_sessions set ${set} where id = ${a.classSessionId}::uuid`);
    await expectPgError(close(sql`register_closed_at = now()`), '23514');
    await expectPgError(
      close(sql`register_closed_at = now(), register_closed_by = ${b.staffUserId}::uuid`),
      '23503',
    );
    await expectPgError(close(sql`duration_minutes = 5`), '23514');
  });
});

describe('attendance', () => {
  const where = () => sql`id = ${a.attendanceId}::uuid`;

  it('derives the status: manual if there is one, else automatic', async () => {
    await rolledBack(
      withTenant(db.owner, a.tenantId, async (tx) => {
        const status = async () =>
          (
            await rows<{ status: string | null }>(
              tx,
              sql`select status from attendance where ${where()}`,
            )
          )[0]?.status;
        await tx.execute(
          sql`update attendance set auto_status = 'late', auto_source = 'zoom' where ${where()}`,
        );
        expect(await status()).toBe('present');
        await tx.execute(
          sql`update attendance set manual_status = null, manual_by = null, manual_at = null where ${where()}`,
        );
        expect(await status()).toBe('late');
        await tx.execute(
          sql`update attendance set auto_status = null, auto_source = null where ${where()}`,
        );
        expect(await status()).toBeNull();
        throw new Rollback();
      }),
    );
  });

  it('keeps value, source, person and time together', async () => {
    const set = (s: SQL) => tryOwner(sql`update attendance set ${s} where ${where()}`);
    await expectPgError(set(sql`manual_by = null`), '23514');
    await expectPgError(set(sql`manual_at = null`), '23514');
    await expectPgError(set(sql`auto_status = 'present'`), '23514');
    await expectPgError(set(sql`auto_status = 'present', auto_source = 'manual'`), '23514');
    await expectPgError(set(sql`seconds_present = -1`), '23514');
  });

  it('lets the app write the manual value only', async () => {
    for (const set of [
      sql`auto_status = 'present'`,
      sql`auto_source = 'zoom'`,
      sql`joined_at = now()`,
      sql`seconds_present = 1`,
      sql`absent_sms_at = now()`,
      sql`session_id = session_id`,
      sql`student_id = student_id`,
    ])
      await expectPgError(asApp(sql`update attendance set ${set} where ${where()}`), '42501');
    await expectPgError(
      asApp(sql`insert into attendance (tenant_id, session_id, student_id, auto_status, auto_source)
        values (${a.tenantId}::uuid, ${a.spareClassSessionId}::uuid, ${a.studentUserId}::uuid, 'present', 'zoom')`),
      '42501',
    );
    await expectPgError(
      asOwner(sql`insert into attendance (tenant_id, session_id, student_id)
        values (${a.tenantId}::uuid, ${a.classSessionId}::uuid, ${a.studentUserId}::uuid)`),
      '23505',
    );
  });
});

describe('attendance_settings', () => {
  it('starts with the defaults and keeps the thresholds in range', async () => {
    await rolledBack(
      withTenant(db.app, a.tenantId, async (tx) => {
        expect(
          await rows(
            tx,
            sql`select late_after_minutes, min_present_percent, absent_sms from attendance_settings`,
          ),
        ).toEqual([{ late_after_minutes: 10, min_present_percent: 75, absent_sms: false }]);
        throw new Rollback();
      }),
    );
    for (const set of [
      sql`late_after_minutes = -1`,
      sql`late_after_minutes = 61`,
      sql`min_present_percent = 49`,
      sql`min_present_percent = 101`,
    ])
      await expectPgError(asApp(sql`update attendance_settings set ${set}`), '23514');
    await expectPgError(
      asApp(sql`insert into attendance_settings (tenant_id) values (${a.tenantId}::uuid)`),
      '23505',
    );
  });
});
