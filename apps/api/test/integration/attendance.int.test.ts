import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { schema, withTenant, type Db } from '@remix/db';
import {
  attendanceSettingsSchema,
  classSessionSchema,
  classSessionsResponseSchema,
  registerResponseSchema,
  type RegisterResponse,
  type StaffRole,
} from '@remix/types/api';
import { expectProblem } from '../fixtures/problem';
import {
  createDbTestApp,
  Factory,
  ownerDb,
  START,
  type DbTestApp,
  type TenantFixture,
  type UserFixture,
} from './support/db-app';
import { feesOf, lines } from './support/fees';
import {
  api,
  bulkStudents,
  scopeTeacher,
  signInStaff,
  signInStudent,
  staffByRole,
  type Api,
} from './support/people';

const OPEN = '/api/v1/admin/sessions';
const SETTINGS = '/api/v1/admin/settings/attendance';
const register = (id: string) => `${OPEN}/${id}/attendance`;
const close = (id: string) => `${register(id)}/close`;
const sessionsOf = (classId: string, month?: string) =>
  `/api/v1/admin/classes/${classId}/sessions${month ? `?month=${month}` : ''}`;
const FEE = 250_000;
/** The clock starts on Thursday 15 October 2026, 10:00 in Colombo. */
const THURSDAY = '2026-10-15';
const SATURDAY = '2026-10-17';

describe('attendance ATT-01/02, real Postgres RLS', () => {
  let t: DbTestApp;
  let db: Db;
  let f: Factory;
  let tenant: TenantFixture;
  let other: TenantFixture;
  let staff: Record<StaffRole, { user: UserFixture; api: Api }>;
  let otherOwner: { user: UserFixture; api: Api };
  let physics: string;
  let chemistry: string;
  let counter = 0;

  /** A class that meets on Thursdays and Saturdays at 08:00 (the Thursday one has started). */
  const klass = (extra: Partial<Parameters<Factory['klass']>[1]> = {}, tn = tenant) =>
    f.klass(tn, {
      name: `Class ${(counter += 1)}`,
      feeCents: FEE,
      schedules: [
        [4, '08:00', 120],
        [6, '08:00', 90],
      ],
      ...extra,
    });
  async function student(classId: string, name: string, from = '2026-10-01', to?: string) {
    const user = await f.student(tenant, { name });
    await f.enroll(tenant, user.id, classId, { from, ...(to && { to }) });
    return user;
  }
  async function pay(user: UserFixture, classId: string, month = '2026-10') {
    await feesOf(t).generateInvoices(tenant.id, month);
    const line = (await lines(db, tenant.id)).find(
      (l) =>
        l.student_id === user.id &&
        l.class_id === classId &&
        l.month === `${month}-01` &&
        !l.voided,
    );
    await feesOf(t).recordPayment(tenant.id, {
      method: 'cash',
      amountCents: line!.amount_cents,
      lines: [line!.id],
      idempotencyKey: `att-${user.id}-${classId}-${month}`,
      receivedBy: null,
    });
  }
  async function open(classId: string, date = THURSDAY, who: Api = staff.owner.api) {
    const res = await who.post(OPEN, { classId, date, startTime: '08:00' });
    expect(res.status, res.text).toBe(200);
    return classSessionSchema.strict().parse(res.body);
  }
  const parsed = (res: { status: number; text: string; body: unknown }): RegisterResponse => {
    expect(res.status, res.text).toBe(200);
    return registerResponseSchema.strict().parse(res.body);
  };
  const read = async (id: string, who: Api = staff.owner.api) =>
    parsed(await who.get(register(id)));
  const mark = (id: string, marks: object[], who: Api = staff.owner.api) =>
    who.put(register(id), { marks });
  const finish = (id: string, expectedUnmarked: number, who: Api = staff.owner.api) =>
    who.post(close(id), { expectedUnmarked });
  const rowOf = (r: RegisterResponse, user: UserFixture) =>
    r.rows.find((row) => row.studentId === user.id);
  const markAudits = async (sessionId: string) =>
    (await f.audits(tenant, 'attendance.mark')).filter(
      (a) => (a.after as { sessionId?: string }).sessionId === sessionId,
    );
  const count = async (query: ReturnType<typeof sql>) =>
    withTenant(db, tenant.id, async (tx) => (await tx.execute<{ n: number }>(query)).rows[0]!.n);
  /** What 5-E will write: an automatic value, which the app role cannot set yet. */
  const fromZoom = (sessionId: string, studentId: string, status: string) =>
    withTenant(db, tenant.id, async (tx) => {
      await tx.execute(sql`insert into attendance (tenant_id, session_id, student_id, auto_status, auto_source, joined_at, seconds_present)
        values (${tenant.id}::uuid, ${sessionId}::uuid, ${studentId}::uuid, ${status}::attendance_status, 'zoom', ${START}, 600)
        on conflict (tenant_id, session_id, student_id) do update set auto_status = excluded.auto_status, auto_source = 'zoom'`);
    });

  beforeAll(async () => {
    t = await createDbTestApp();
    db = ownerDb();
    f = new Factory(db);
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    otherOwner = (await staffByRole(t, f, other, ['owner'])).owner;
    physics = await klass({ name: 'Physics', teacherId: staff.teacher.user.id });
    chemistry = await klass({ name: 'Chemistry' });
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
  });

  describe('opening a session (ATT-01)', () => {
    it('creates it from the timetable in Colombo time, once', async () => {
      const hallId = await f.hall(tenant, 'Main hall');
      const k = await klass({ hallId });
      const res = await staff.owner.api.post(OPEN, {
        classId: k,
        date: THURSDAY,
        startTime: '08:00',
      });
      expect(res.headers['cache-control']).toBe('no-store');
      const first = classSessionSchema.strict().parse(res.body);
      expect(first).toMatchObject({
        classId: k,
        startsAt: '2026-10-15T02:30:00.000Z',
        durationMinutes: 120,
        place: 'hall',
        hallName: 'Main hall',
        status: 'scheduled',
        registerClosedAt: null,
      });
      expect((await open(k)).id).toBe(first.id);
      expect((await open(k, SATURDAY)).durationMinutes).toBe(90);
    });

    it('gives one session to requests that arrive at once', async () => {
      const k = await klass();
      const all = await Promise.all(Array.from({ length: 8 }, () => open(k)));
      expect(new Set(all.map((s) => s.id)).size).toBe(1);
      expect(
        await count(sql`select count(*)::int as n from class_sessions where class_id = ${k}::uuid`),
      ).toBe(1);
    });

    it('refuses what the class does not meet', async () => {
      const k = await klass({ startsOn: THURSDAY });
      const archived = await klass({ archived: true });
      const post = (body: object) =>
        staff.owner.api.post(OPEN, { classId: k, date: THURSDAY, startTime: '08:00', ...body });
      for (const body of [
        { startTime: '09:00' },
        { date: '2026-10-16' },
        { date: '2026-10-08' }, // before the class started
        { date: '2027-03-04' }, // further ahead than 8 weeks
        { classId: archived },
        { date: '0000-01-01' },
        { startTime: '24:00' },
        { extra: true },
      ])
        expectProblem(await post(body), 400, 'VALIDATION_FAILED');
      expectProblem(
        await post({ classId: '00000000-0000-0000-0000-000000000000' }),
        404,
        'NOT_FOUND',
      );
    });

    it('still opens an old session after the timetable changed', async () => {
      const k = await klass();
      const first = await open(k);
      await withTenant(db, tenant.id, async (tx) => {
        await tx.execute(sql`delete from class_schedules where class_id = ${k}::uuid`);
      });
      expect((await open(k)).id).toBe(first.id);
    });

    it('does not bring back a cancelled class, nor take marks for it', async () => {
      const k = await klass();
      const who = await student(k, 'Cancelled Student');
      const s = await open(k);
      await withTenant(db, tenant.id, async (tx) => {
        await tx.execute(
          sql`update class_sessions set status = 'cancelled' where id = ${s.id}::uuid`,
        );
      });
      expectProblem(
        await staff.owner.api.post(OPEN, { classId: k, date: THURSDAY, startTime: '08:00' }),
        409,
        'CONFLICT',
      );
      expectProblem(await mark(s.id, [{ studentId: who.id, status: 'present' }]), 409, 'CONFLICT');
      expectProblem(await finish(s.id, 0), 409, 'CONFLICT');
      expect((await read(s.id)).totals).toEqual({
        expected: 0,
        present: 0,
        absent: 0,
        unmarked: 0,
      });
    });
  });

  describe('the register (ATT-02)', () => {
    it('lists the students of that month by name, with the fee status', async () => {
      const k = await klass();
      const zara = await student(k, 'Zara');
      const amal = await student(k, 'Amal');
      await student(k, 'Left in September', '2026-08-01', '2026-09-01');
      await student(k, 'Joins in November', '2026-11-01');
      await pay(amal, k);
      const r = await read((await open(k)).id);
      expect(r.rows.map((row) => row.displayName)).toEqual(['Amal', 'Zara']);
      expect(rowOf(r, amal)).toMatchObject({
        paid: true,
        status: null,
        source: null,
        absentSms: 'none',
      });
      expect(rowOf(r, zara)).toMatchObject({ paid: false });
      // A hall class expects everybody, paid or not.
      expect(r.totals).toEqual({ expected: 2, present: 0, absent: 0, unmarked: 2 });
      expect(r.import).toEqual({ state: 'none', syncedAt: null, unrecognised: 0 });
    });

    it('marks, corrects and takes back, with an audit row for each change', async () => {
      const k = await klass();
      const a = await student(k, 'Amal');
      const s = await open(k);
      let r = parsed(await mark(s.id, [{ studentId: a.id, status: 'late' }]));
      expect(rowOf(r, a)).toMatchObject({
        status: 'late',
        source: 'manual',
        markedByName: 'owner user',
        markedAt: t.clock.now().toISOString(),
      });
      expect(r.totals).toEqual({ expected: 1, present: 1, absent: 0, unmarked: 0 });
      // The same mark again changes nothing.
      parsed(await mark(s.id, [{ studentId: a.id, status: 'late' }]));
      expect(await markAudits(s.id)).toHaveLength(1);
      parsed(await mark(s.id, [{ studentId: a.id, status: 'absent' }], staff.admin.api));
      r = parsed(await mark(s.id, [{ studentId: a.id, status: null }]));
      expect(rowOf(r, a)).toMatchObject({
        status: null,
        source: null,
        markedByName: null,
        markedAt: null,
      });
      parsed(await mark(s.id, [{ studentId: a.id, status: null }]));
      const audits = await markAudits(s.id);
      expect(audits.map((x) => [x.before, x.after])).toEqual([
        [
          { status: null, manual: null },
          expect.objectContaining({ status: 'late', manual: 'late', studentId: a.id }),
        ],
        [
          { status: 'late', manual: 'late' },
          expect.objectContaining({ status: 'absent', manual: 'absent' }),
        ],
        [
          { status: 'absent', manual: 'absent' },
          expect.objectContaining({ status: null, manual: null }),
        ],
      ]);
      expect(audits.map((x) => x.actorId)).toEqual([
        staff.owner.user.id,
        staff.admin.user.id,
        staff.owner.user.id,
      ]);
    });

    it('lets a manual mark win over Zoom, and gives Zoom its value back', async () => {
      const k = await klass({ place: 'hybrid' });
      const a = await student(k, 'Amal');
      const s = await open(k);
      await fromZoom(s.id, a.id, 'present');
      let r = parsed(await mark(s.id, [{ studentId: a.id, status: 'absent' }]));
      expect(rowOf(r, a)).toMatchObject({
        status: 'absent',
        source: 'manual',
        automaticStatus: 'present',
        secondsPresent: 600,
      });
      // A later import changes only the automatic value.
      await fromZoom(s.id, a.id, 'late');
      expect(rowOf(await read(s.id), a)).toMatchObject({
        status: 'absent',
        automaticStatus: 'late',
      });
      r = parsed(await mark(s.id, [{ studentId: a.id, status: null }]));
      expect(rowOf(r, a)).toMatchObject({
        status: 'late',
        source: 'zoom',
        automaticStatus: 'late',
        markedByName: null,
      });
      expect((await markAudits(s.id)).at(-1)).toMatchObject({
        before: { status: 'absent', manual: 'absent' },
        after: { status: 'late', manual: null },
      });
    });

    it('changes only the named students, and nothing when one is not on the register', async () => {
      const k = await klass();
      const a = await student(k, 'Amal');
      const b = await student(k, 'Bimal');
      const elsewhere = await student(chemistry, 'Elsewhere');
      const foreign = await f.student(other, { name: 'Foreign' });
      const s = await open(k);
      for (const studentId of [elsewhere.id, foreign.id, '00000000-0000-0000-0000-000000000000'])
        expectProblem(
          await mark(s.id, [
            { studentId: a.id, status: 'present' },
            { studentId, status: 'present' },
          ]),
          400,
          'VALIDATION_FAILED',
        );
      expect(rowOf(await read(s.id), a)?.status).toBeNull();
      expectProblem(
        await mark(s.id, [
          { studentId: a.id, status: 'present' },
          { studentId: a.id, status: 'absent' },
        ]),
        400,
        'VALIDATION_FAILED',
      );
      for (const bad of [
        [],
        [{ studentId: a.id, status: 'there' }],
        [{ studentId: a.id, status: 'present', source: 'zoom' }],
      ])
        expectProblem(await mark(s.id, bad), 400, 'VALIDATION_FAILED');
      const r = parsed(await mark(s.id, [{ studentId: a.id, status: 'present' }]));
      expect(rowOf(r, b)?.status).toBeNull();
    });

    it('keeps one row when two devices mark the same student at once', async () => {
      const k = await klass();
      const a = await student(k, 'Amal');
      const s = await open(k);
      const [x, y] = await Promise.all([
        mark(s.id, [{ studentId: a.id, status: 'present' }]),
        mark(s.id, [{ studentId: a.id, status: 'late' }], staff.admin.api),
      ]);
      expect([x.status, y.status]).toEqual([200, 200]);
      expect(
        await count(
          sql`select count(*)::int as n from attendance where session_id = ${s.id}::uuid`,
        ),
      ).toBe(1);
      const audits = await markAudits(s.id);
      expect(audits).toHaveLength(2);
      // One request saw the other's mark, not an empty register.
      expect(
        audits.filter((row) => (row.before as { status: unknown }).status === null),
      ).toHaveLength(1);
    });

    it('keeps the record of a student who was archived afterwards', async () => {
      const k = await klass();
      const a = await student(k, 'Archived later');
      const b = await student(k, 'Archived unmarked');
      const s = await open(k);
      parsed(await mark(s.id, [{ studentId: a.id, status: 'absent' }]));
      await withTenant(db, tenant.id, async (tx) => {
        await tx.execute(
          sql`update students set archived_at = now() where user_id in (${a.id}::uuid, ${b.id}::uuid)`,
        );
      });
      const r = await read(s.id);
      expect(r.rows.map((row) => row.studentId)).toEqual([a.id]);
      expect(r.totals).toEqual({ expected: 1, present: 0, absent: 1, unmarked: 0 });
    });
  });

  describe('finishing the register', () => {
    it('marks the rest absent only when the count is still the one that was seen', async () => {
      const k = await klass();
      const a = await student(k, 'Amal');
      const b = await student(k, 'Bimal');
      const c = await student(k, 'Chamari');
      const s = await open(k);
      parsed(await mark(s.id, [{ studentId: a.id, status: 'present' }]));
      expectProblem(await finish(s.id, 3), 409, 'CONFLICT');
      expectProblem(await finish(s.id, 1), 409, 'CONFLICT');
      expect((await read(s.id)).totals.unmarked).toBe(2);
      const at = t.clock.now().toISOString();
      const r = parsed(await finish(s.id, 2));
      expect(r.session.registerClosedAt).toBe(at);
      expect(r.totals).toEqual({ expected: 3, present: 1, absent: 2, unmarked: 0 });
      expect(rowOf(r, b)).toMatchObject({
        status: 'absent',
        source: 'manual',
        markedByName: 'owner user',
      });
      expect(await markAudits(s.id)).toHaveLength(3);

      // Pressing it again changes nothing.
      t.clock.advance(60_000);
      expect(parsed(await finish(s.id, 0)).session.registerClosedAt).toBe(at);
      const closes = async () =>
        (await f.audits(tenant, 'attendance.register_close')).filter((x) => x.entityId === s.id);
      expect(await closes()).toHaveLength(1);

      // A finished register can be corrected, and a student who joins later is not absent by itself.
      parsed(await mark(s.id, [{ studentId: c.id, status: 'late' }]));
      const d = await student(k, 'Dilan');
      expect(rowOf(await read(s.id), d)?.status).toBeNull();
      expect(parsed(await finish(s.id, 1)).session.registerClosedAt).toBe(at);
      expect((await closes()).map((x) => x.after)).toEqual([
        { classId: k, markedAbsent: 2 },
        { classId: k, markedAbsent: 1 },
      ]);
    });

    it('marks once when two people finish at the same time', async () => {
      const k = await klass();
      await student(k, 'Amal');
      await student(k, 'Bimal');
      const s = await open(k);
      const results = await Promise.all([finish(s.id, 2), finish(s.id, 2, staff.admin.api)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await markAudits(s.id)).toHaveLength(2);
    });

    it('is refused before the class starts', async () => {
      const k = await klass();
      await student(k, 'Amal');
      const s = await open(k, SATURDAY);
      expectProblem(await finish(s.id, 1), 409, 'CONFLICT');
      expect((await read(s.id)).totals.unmarked).toBe(1);
    });

    it('never makes an unpaid student of an online class absent', async () => {
      const k = await klass({ place: 'online' });
      const paid = await student(k, 'Paid');
      const unpaid = await student(k, 'Unpaid');
      await pay(paid, k);
      const s = await open(k);
      let r = await read(s.id);
      expect(r.totals).toEqual({ expected: 1, present: 0, absent: 0, unmarked: 1 });
      expect(rowOf(r, unpaid)).toMatchObject({ paid: false, status: null });
      r = parsed(await finish(s.id, 1));
      expect(rowOf(r, paid)?.status).toBe('absent');
      expect(rowOf(r, unpaid)?.status).toBeNull();
      expect(r.totals).toEqual({ expected: 1, present: 0, absent: 1, unmarked: 0 });
      // Marked by hand as there: they count, as present.
      r = parsed(await mark(s.id, [{ studentId: unpaid.id, status: 'present' }]));
      expect(r.totals).toEqual({ expected: 2, present: 1, absent: 1, unmarked: 0 });
      // Paying later makes nobody absent.
      r = parsed(await mark(s.id, [{ studentId: unpaid.id, status: null }]));
      await pay(unpaid, k);
      expect(rowOf(await read(s.id), unpaid)).toMatchObject({ paid: true, status: null });
    });
  });

  it('finishes a register larger than one write batch', async () => {
    const k = await klass();
    const many = await bulkStudents(f, tenant, 2_100, 'BIG');
    await db
      .insert(schema.enrollments)
      .values(
        many.map((studentId) => ({
          tenantId: tenant.id,
          studentId,
          classId: k,
          fromMonth: '2026-10-01',
        })),
      );
    const s = await open(k);
    const r = parsed(await finish(s.id, many.length));
    expect(r.totals).toEqual({ expected: 2100, present: 0, absent: 2100, unmarked: 0 });
    expect(await markAudits(s.id)).toHaveLength(2100);
  });

  describe('months in Colombo time', () => {
    it('puts a class just after midnight into the new month, for list, students and fees', async () => {
      // 31 October 2026 is a Saturday, 1 November a Sunday.
      const k = await klass({
        schedules: [
          [6, '23:45', 60],
          [7, '00:00', 60],
        ],
      });
      const october = await student(k, 'October only', '2026-10-01', '2026-10-01');
      const november = await student(k, 'November only', '2026-11-01');
      await pay(november, k, '2026-11');
      const post = async (date: string, startTime: string) =>
        classSessionSchema.parse(
          (await staff.owner.api.post(OPEN, { classId: k, date, startTime })).body,
        );
      const late = await post('2026-10-31', '23:45');
      const early = await post('2026-11-01', '00:00');
      expect(late.startsAt).toBe('2026-10-31T18:15:00.000Z');
      expect(early.startsAt).toBe('2026-10-31T18:30:00.000Z');
      const list = async (month?: string) =>
        classSessionsResponseSchema
          .strict()
          .parse((await staff.owner.api.get(sessionsOf(k, month))).body).items;
      expect((await list('2026-10-01')).map((i) => i.id)).toEqual([late.id]);
      expect((await list('2026-11-01')).map((i) => i.id)).toEqual([early.id]);
      // The current month of the clock.
      expect((await list()).map((i) => i.id)).toEqual([late.id]);
      expect((await read(late.id)).rows.map((r) => r.studentId)).toEqual([october.id]);
      const r = await read(early.id);
      expect(r.rows.map((x) => [x.studentId, x.paid])).toEqual([[november.id, true]]);
    });

    it('lists newest first with the totals of each register', async () => {
      const k = await klass();
      const a = await student(k, 'Amal');
      await student(k, 'Bimal');
      const first = await open(k, '2026-10-08');
      const second = await open(k);
      parsed(await mark(first.id, [{ studentId: a.id, status: 'present' }]));
      const res = await staff.owner.api.get(sessionsOf(k, '2026-10-01'));
      expect(res.headers['cache-control']).toBe('no-store');
      const { items } = classSessionsResponseSchema.strict().parse(res.body);
      expect(items.map((i) => [i.id, i.totals])).toEqual([
        [second.id, { expected: 2, present: 0, absent: 0, unmarked: 2 }],
        [first.id, { expected: 2, present: 1, absent: 0, unmarked: 1 }],
      ]);
      for (const bad of ['2026-10-02', '2026-10', '1999-01-01'])
        expectProblem(await staff.owner.api.get(sessionsOf(k, bad)), 400, 'VALIDATION_FAILED');
    });
  });

  describe('who may do what', () => {
    const calls = (a: Api, classId: string, sessionId: string, studentId: string) => [
      () => a.get(sessionsOf(classId)),
      () => a.post(OPEN, { classId, date: THURSDAY, startTime: '08:00' }),
      () => a.get(register(sessionId)),
      () => a.put(register(sessionId), { marks: [{ studentId, status: 'present' }] }),
      () => a.post(close(sessionId), { expectedUnmarked: 0 }),
    ];

    it('is for owners, admins and teachers; never cashiers, gatekeepers, students or strangers', async () => {
      const k = await klass();
      const who = await student(k, 'Amal');
      const s = await open(k);
      const studentApi = api(t, tenant.host, await signInStudent(t, tenant, who));
      for (const denied of [staff.cashier.api, staff.gatekeeper.api, studentApi]) {
        for (const call of calls(denied, k, s.id, who.id))
          expectProblem(await call(), 403, 'FORBIDDEN');
        expectProblem(await denied.get(SETTINGS), 403, 'FORBIDDEN');
        expectProblem(await denied.patch(SETTINGS, { absentSms: true }), 403, 'FORBIDDEN');
      }
      for (const call of calls(api(t, tenant.host), k, s.id, who.id))
        expectProblem(await call(), 401, 'UNAUTHENTICATED');
      for (const denied of [staff.admin.api, staff.teacher.api]) {
        expectProblem(await denied.get(SETTINGS), 403, 'FORBIDDEN');
        expectProblem(await denied.patch(SETTINGS, { absentSms: true }), 403, 'FORBIDDEN');
      }
      expect(await markAudits(s.id)).toEqual([]);
    });

    it('limits a teacher to their own classes, also one who is a cashier too (STF-02)', async () => {
      const mine = await student(physics, 'Physics student');
      const theirs = await student(chemistry, 'Chemistry student');
      const own = await open(physics, THURSDAY, staff.teacher.api);
      const foreign = await open(chemistry);
      const both = await f.staff(tenant, ['teacher', 'cashier']);
      const taught = await klass({ teacherId: both.id });
      const pupil = await student(taught, 'Pupil');
      const bothApi = api(t, tenant.host, await signInStaff(t, tenant, both));
      for (const teacher of [staff.teacher.api, bothApi])
        for (const call of calls(teacher, chemistry, foreign.id, theirs.id))
          expectProblem(await call(), 404, 'NOT_FOUND');
      expect(await markAudits(foreign.id)).toEqual([]);

      parsed(await mark(own.id, [{ studentId: mine.id, status: 'present' }], staff.teacher.api));
      const s = await open(taught, THURSDAY, bothApi);
      parsed(await mark(s.id, [{ studentId: pupil.id, status: 'present' }], bothApi));
      parsed(await finish(s.id, 0, bothApi));
      expectProblem(await bothApi.get(sessionsOf(physics)), 404, 'NOT_FOUND');

      // A class named in the teacher's scope counts as their own.
      await scopeTeacher(f, both, [chemistry]);
      expect((await bothApi.get(register(foreign.id))).status).toBe(200);
    });

    it("hides one institute's sessions and classes from another", async () => {
      const who = await student(physics, 'Private');
      const s = await open(physics);
      for (const call of calls(otherOwner.api, physics, s.id, who.id))
        expectProblem(await call(), 404, 'NOT_FOUND');
      // A session cookie of one institute means nothing on the host of another.
      const cookie = await signInStaff(t, tenant, staff.owner.user);
      for (const call of calls(api(t, other.host, cookie), physics, s.id, who.id))
        expectProblem(await call(), 401, 'UNAUTHENTICATED');
      expect(rowOf(await read(s.id), who)?.status).toBeNull();
    });
  });

  describe('settings (owner only)', () => {
    const settings = async (who: Api) =>
      attendanceSettingsSchema.strict().parse((await who.get(SETTINGS)).body);

    it('starts with the defaults, changes only what was sent and audits old and new', async () => {
      const a = staff.owner.api;
      const defaults = { lateAfterMinutes: 10, minPresentPercent: 75, absentSms: false };
      expect(await settings(a)).toEqual(defaults);
      const res = await a.patch(SETTINGS, { lateAfterMinutes: 5 });
      expect(res.status, res.text).toBe(200);
      expect(res.body).toEqual({ ...defaults, lateAfterMinutes: 5 });
      await a.patch(SETTINGS, { lateAfterMinutes: 5 });
      await a.patch(SETTINGS, { absentSms: true, minPresentPercent: 60 });
      expect(await settings(a)).toEqual({
        lateAfterMinutes: 5,
        minPresentPercent: 60,
        absentSms: true,
      });
      const audits = await f.audits(tenant, 'settings.attendance_update');
      expect(audits.map((x) => [x.before, x.after])).toEqual([
        [defaults, { ...defaults, lateAfterMinutes: 5 }],
        [
          { ...defaults, lateAfterMinutes: 5 },
          { lateAfterMinutes: 5, minPresentPercent: 60, absentSms: true },
        ],
      ]);
      expect(await settings(otherOwner.api)).toEqual(defaults);
    });

    it('refuses values out of range, unknown fields and an empty change', async () => {
      for (const body of [
        {},
        { lateAfterMinutes: 61 },
        { lateAfterMinutes: -1 },
        { lateAfterMinutes: 1.5 },
        { minPresentPercent: 49 },
        { minPresentPercent: 101 },
        { absentSms: 'yes' },
        { other: 1 },
      ])
        expectProblem(await staff.owner.api.patch(SETTINGS, body), 400, 'VALIDATION_FAILED');
    });
  });

  it('answers "paid" as canAccess does', async () => {
    const k = await klass();
    const a = await student(k, 'Amal');
    const b = await student(k, 'Bimal');
    await pay(a, k);
    const r = await read((await open(k)).id);
    for (const user of [a, b])
      expect(rowOf(r, user)?.paid).toBe(
        await feesOf(t).canAccess(tenant.id, user.id, k, '2026-10'),
      );
  });
});
