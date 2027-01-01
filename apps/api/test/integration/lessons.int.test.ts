import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { withTenant, type Db } from '@remix/db';
import {
  lessonSchema,
  listLessonsResponseSchema,
  myClassLessonsResponseSchema,
  myLessonSchema,
  type StaffRole,
} from '@remix/types/api';
import { expectProblem } from '../fixtures/problem';
import { createDbTestApp, Factory, ownerDb, type DbTestApp, type TenantFixture, type UserFixture } from './support/db-app';
import { feesOf, lines } from './support/fees';
import { api, signInStaff, signInStudent, staffByRole, type Api } from './support/people';

const ADMIN = '/api/v1/admin/lessons';
const YOUTUBE = `${ADMIN}/youtube`;
const VIDEO = 'dQw4w9WgXcQ';
const FEE = 250_000;
const mine = (id: string) => `/api/v1/me/lessons/${id}`;
const classUrl = (id: string, month?: string) => `/api/v1/me/classes/${id}/lessons${month ? `?month=${month}` : ''}`;

/** The clock starts in mid October 2026, so `2026-10-01` is the current month. */
describe('lessons LES-01/03/05/07/08, real Postgres RLS', () => {
  let t: DbTestApp;
  let db: Db;
  let f: Factory;
  let tenant: TenantFixture;
  let other: TenantFixture;
  let staff: Record<StaffRole, { user: UserFixture; api: Api }>;
  let otherOwner: { user: UserFixture; api: Api };
  let physics: string;
  let chemistry: string;
  let foreignClass: string;

  const link = (classId: string, extra: object = {}) => ({
    classId,
    month: '2026-10-01',
    title: 'Vectors intro',
    url: `https://www.youtube.com/watch?v=${VIDEO}`,
    ...extra,
  });
  async function youtube(classId: string, extra: object = {}): Promise<string> {
    const res = await staff.owner.api.post(YOUTUBE, link(classId, extra));
    expect(res.status, res.text).toBe(201);
    return lessonSchema.strict().parse(res.body).id;
  }
  /** Uploads arrive in 4-B; until then a protected video is written the way that track will. */
  function video(
    tn: TenantFixture,
    classId: string,
    by: UserFixture,
    o: { month?: string; title?: string; status?: string; release?: Date } = {},
  ): Promise<string> {
    return withTenant(db, tn.id, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`insert into lessons
        (tenant_id, class_id, month, title, notes, source, access, status, release_at, video_id, duration_sec, created_by)
        values (${tn.id}::uuid, ${classId}::uuid, ${o.month ?? '2026-10-01'}::date, ${o.title ?? 'Protected'}, 'Read page 12', 'video', 'paid',
          ${o.status ?? 'ready'}::lesson_status, ${o.release ?? new Date(t.clock.now().getTime() - 1000)}, gen_random_uuid(), 2820, ${by.id}::uuid) returning id`);
      return rows[0]!.id;
    });
  }
  async function learner(classId: string | null, from = '2026-10-01', to?: string) {
    const student = await f.student(tenant);
    if (classId) await f.enroll(tenant, student.id, classId, { from, ...(to && { to }) });
    for (const month of ['2026-09', '2026-10']) await feesOf(t).generateInvoices(tenant.id, month);
    return { student, api: api(t, tenant.host, await signInStudent(t, tenant, student)) };
  }
  async function pay(student: UserFixture, month: string) {
    const line = (await lines(db, tenant.id)).find((l) => l.student_id === student.id && l.month === month && !l.voided);
    return feesOf(t).recordPayment(tenant.id, {
      method: 'cash',
      amountCents: line!.amount_cents,
      lines: [line!.id],
      idempotencyKey: `lesson-${student.id}-${month}`,
      receivedBy: null,
    });
  }

  beforeAll(async () => {
    t = await createDbTestApp();
    db = ownerDb();
    f = new Factory(db);
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    otherOwner = (await staffByRole(t, f, other, ['owner'])).owner;
    physics = await f.klass(tenant, { name: 'Physics', feeCents: FEE, teacherId: staff.teacher.user.id });
    chemistry = await f.klass(tenant, { name: 'Chemistry', feeCents: FEE });
    foreignClass = await f.klass(other, { name: 'Foreign', feeCents: FEE });
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
  });

  describe('admin (LES-01/03/05)', () => {
    it('adds a YouTube link as a free, ready lesson: only the id is stored', async () => {
      const res = await staff.owner.api.post(YOUTUBE, link(physics, { notes: 'Watch first' }));
      expect(res.status, res.text).toBe(201);
      expect(res.headers['cache-control']).toBe('no-store');
      const lesson = lessonSchema.strict().parse(res.body);
      expect(lesson).toMatchObject({
        className: 'Physics',
        month: '2026-10-01',
        source: 'youtube',
        access: 'free',
        status: 'ready',
        youtubeId: VIDEO,
        notes: 'Watch first',
        releaseAt: t.clock.now().toISOString(),
      });
      expect(JSON.stringify(res.body)).not.toContain('youtube.com');
      const audit = (await f.audits(tenant, 'lesson.create')).find((x) => x.entityId === lesson.id);
      expect(audit?.after).toMatchObject({ classId: physics, access: 'free' });
    });

    it('refuses bad links, a paid YouTube lesson, and archived, unknown or foreign classes', async () => {
      const post = (body: object) => staff.owner.api.post(YOUTUBE, body);
      expectProblem(await post(link(physics, { url: `https://evil.example/watch?v=${VIDEO}` })), 400, 'VALIDATION_FAILED');
      expectProblem(await post(link(physics, { access: 'paid' })), 400, 'VALIDATION_FAILED');
      expectProblem(await post(link(physics, { month: '2026-10-15' })), 400, 'VALIDATION_FAILED');
      expectProblem(await post(link(physics, { month: '0000-01-01' })), 400, 'VALIDATION_FAILED');
      const archived = await f.klass(tenant, { name: 'Old', feeCents: FEE, archived: true });
      expectProblem(await post(link(archived)), 400, 'VALIDATION_FAILED');
      expectProblem(await post(link(foreignClass)), 404, 'NOT_FOUND');
      const id = await youtube(physics);
      expectProblem(await staff.owner.api.patch(`${ADMIN}/${id}`, { access: 'paid' }), 400, 'VALIDATION_FAILED');
    });

    it('answers a NUL character with a field error, not a server error', async () => {
      const a = staff.owner.api;
      for (const extra of [{ title: 'a\u0000b' }, { notes: 'a\u0000b' }])
        expectProblem(await a.post(YOUTUBE, link(physics, extra)), 400, 'VALIDATION_FAILED');
      expectProblem(await a.get(`${ADMIN}?q=%00`), 400, 'VALIDATION_FAILED');
    });

    it('lists by class, month and title, newest first, with derived "scheduled"', async () => {
      const k = await f.klass(tenant, { name: 'List class', feeCents: FEE });
      const old = await youtube(k, { month: '2026-09-01', title: 'September 100%' });
      const now = await youtube(k, { title: 'October' });
      const later = await youtube(k, { title: 'Later', releaseAt: '2026-12-01T03:00:00Z' });
      const get = async (query: string) =>
        listLessonsResponseSchema.strict().parse((await staff.admin.api.get(`${ADMIN}?classId=${k}${query}`)).body);
      const all = await get('');
      expect(all.truncated).toBe(false);
      expect(all.items.map((l) => l.id)).toEqual([later, now, old]);
      expect(all.items.map((l) => l.status)).toEqual(['scheduled', 'ready', 'ready']);
      expect((await get('&month=2026-09-01')).items.map((l) => l.id)).toEqual([old]);
      expect((await get('&source=youtube')).items).toHaveLength(3);
      expect((await get('&source=video')).items).toEqual([]);
      expectProblem(await staff.admin.api.get(`${ADMIN}?source=other`), 400, 'VALIDATION_FAILED');
      // `%` is a character here, not a wildcard.
      expect((await get(`&q=${encodeURIComponent('100%')}`)).items.map((l) => l.id)).toEqual([old]);
      expect((await get(`&q=${encodeURIComponent('%')}`)).items).toHaveLength(1);
      expectProblem(await staff.admin.api.get(`${ADMIN}?status=ready`), 400, 'VALIDATION_FAILED');
    });

    it('edits and soft-deletes with an audit trail; a deleted lesson is gone', async () => {
      const id = await video(tenant, physics, staff.owner.user, { title: 'Edit me' });
      const res = await staff.owner.api.patch(`${ADMIN}/${id}`, { title: 'Edited', access: 'free', notes: null });
      expect(lessonSchema.strict().parse(res.body)).toMatchObject({ title: 'Edited', access: 'free', notes: null });
      const audit = (await f.audits(tenant, 'lesson.update')).find((x) => x.entityId === id);
      expect(audit).toMatchObject({ before: { access: 'paid' }, after: { access: 'free' } });
      expectProblem(await staff.owner.api.patch(`${ADMIN}/${id}`, {}), 400, 'VALIDATION_FAILED');
      expectProblem(await staff.owner.api.patch(`${ADMIN}/${id}`, { classId: chemistry }), 400, 'VALIDATION_FAILED');
      expect((await staff.owner.api.delete(`${ADMIN}/${id}`)).status).toBe(204);
      expectProblem(await staff.owner.api.delete(`${ADMIN}/${id}`), 404, 'NOT_FOUND');
      expectProblem(await staff.owner.api.patch(`${ADMIN}/${id}`, { title: 'Back' }), 404, 'NOT_FOUND');
      const list = await staff.owner.api.get(`${ADMIN}?classId=${physics}`);
      expect((list.body.items as { id: string }[]).some((l) => l.id === id)).toBe(false);
      const who = await learner(physics);
      expectProblem(await who.api.get(mine(id)), 404, 'NOT_FOUND');
    });

    it('per role: owners, admins and teachers only; never students or anonymous callers', async () => {
      const id = await youtube(physics);
      const calls = (a: Api) => [
        () => a.get(ADMIN),
        () => a.post(YOUTUBE, link(physics)),
        () => a.patch(`${ADMIN}/${id}`, { title: 'x' }),
        () => a.delete(`${ADMIN}/${id}`),
      ];
      const student = (await learner(physics)).api;
      for (const denied of [staff.cashier.api, staff.gatekeeper.api, student])
        for (const call of calls(denied)) expectProblem(await call(), 403, 'FORBIDDEN');
      for (const call of calls(api(t, tenant.host))) expectProblem(await call(), 401, 'UNAUTHENTICATED');
      for (const role of ['owner', 'admin', 'teacher'] as const) {
        expect((await staff[role].api.get(ADMIN)).status, role).toBe(200);
        expect((await staff[role].api.patch(`${ADMIN}/${id}`, { title: `By ${role}` })).status, role).toBe(200);
      }
    });

    it('a teacher sees and changes only their own classes (STF-02)', async () => {
      const own = await youtube(physics);
      const theirs = await youtube(chemistry);
      const a = staff.teacher.api;
      const ids = ((await a.get(ADMIN)).body.items as { id: string }[]).map((l) => l.id);
      expect(ids).toContain(own);
      expect(ids).not.toContain(theirs);
      expect((await a.get(`${ADMIN}?classId=${chemistry}`)).body.items).toEqual([]);
      expectProblem(await a.post(YOUTUBE, link(chemistry)), 404, 'NOT_FOUND');
      expectProblem(await a.patch(`${ADMIN}/${theirs}`, { title: 'Mine now' }), 404, 'NOT_FOUND');
      expectProblem(await a.delete(`${ADMIN}/${theirs}`), 404, 'NOT_FOUND');
      // A second role without lesson rights does not open the other classes.
      const both = await f.staff(tenant, ['teacher', 'cashier']);
      const b = api(t, tenant.host, await signInStaff(t, tenant, both));
      expect((await b.get(ADMIN)).body).toEqual({ items: [], truncated: false });
      expectProblem(await b.post(YOUTUBE, link(chemistry)), 404, 'NOT_FOUND');
      expectProblem(await b.delete(`${ADMIN}/${theirs}`), 404, 'NOT_FOUND');
      // A teacher without any class gets nothing, not everything.
      const none = await f.staff(tenant, ['teacher']);
      const res = await api(t, tenant.host, await signInStaff(t, tenant, none)).get(ADMIN);
      expect(res.body).toEqual({ items: [], truncated: false });
    });
  });

  describe('student access (LES-07/08, ADR 0010 §2)', () => {
    it('a paid lesson opens after payment and locks again on reversal; a locked answer leaks nothing', async () => {
      const k = await f.klass(tenant, { name: 'Unlock class', feeCents: FEE });
      const id = await video(tenant, k, staff.owner.user, { title: 'Newton' });
      const me = await learner(k);
      const page = async () => {
        const res = await me.api.get(classUrl(k));
        expect(res.status, res.text).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        return myClassLessonsResponseSchema.strict().parse(res.body);
      };

      const locked = expectProblem(await me.api.get(mine(id)), 403, 'PAYMENT_REQUIRED');
      expect(JSON.stringify(locked)).not.toMatch(/Newton|page 12/);
      const before = await page();
      expect(before).toMatchObject({ month: '2026-10-01', months: [{ month: '2026-10-01', unlocked: false, openCents: FEE }] });
      expect(before.items).toEqual([
        { id, title: 'Newton', source: 'video', access: 'paid', durationSec: 2820, releaseAt: before.items[0]!.releaseAt, locked: true, tute: null, progress: null },
      ]);

      const payment = await pay(me.student, '2026-10-01');
      expect(await feesOf(t).canAccess(tenant.id, me.student.id, k, '2026-10-01')).toBe(true);
      const open = await me.api.get(mine(id));
      expect(open.status).toBe(200);
      expect(open.headers['cache-control']).toBe('no-store');
      expect(myLessonSchema.strict().parse(open.body)).toMatchObject({ title: 'Newton', notes: 'Read page 12', enrolled: true, youtubeId: null });
      const after = await page();
      expect(after.months[0]).toEqual({ month: '2026-10-01', unlocked: true, openCents: 0 });
      expect(after.items[0]?.locked).toBe(false);

      await feesOf(t).reversePayment(tenant.id, owner(), payment.payment.id, 'Wrong student');
      expectProblem(await me.api.get(mine(id)), 403, 'PAYMENT_REQUIRED');
      expect((await page()).items[0]?.locked).toBe(true);
    });

    it('paying one month opens that month only', async () => {
      const k = await f.klass(tenant, { name: 'Two months', feeCents: FEE });
      const september = await video(tenant, k, staff.owner.user, { month: '2026-09-01' });
      const october = await video(tenant, k, staff.owner.user);
      const me = await learner(k, '2026-09-01');
      await pay(me.student, '2026-09-01');
      expect((await me.api.get(mine(september))).status).toBe(200);
      expectProblem(await me.api.get(mine(october)), 403, 'PAYMENT_REQUIRED');
      const page = myClassLessonsResponseSchema.parse((await me.api.get(classUrl(k, '2026-09-01'))).body);
      expect(page.items).toMatchObject([{ id: september, locked: false }]);
      expect(page.months).toEqual([
        { month: '2026-10-01', unlocked: false, openCents: FEE },
        { month: '2026-09-01', unlocked: true, openCents: 0 },
      ]);
    });

    it('answers the same 404 for unreleased, unfinished, other-class, other-month and missing lessons', async () => {
      const k = await f.klass(tenant, { name: 'Quiet class', feeCents: FEE });
      const by = staff.owner.user;
      const me = await learner(k);
      await pay(me.student, '2026-10-01');
      const soon = new Date(t.clock.now().getTime() + 60_000);
      const hidden = [
        await video(tenant, k, by, { title: 'Hidden', release: soon }),
        await video(tenant, k, by, { title: 'Hidden', status: 'processing' }),
        await video(tenant, k, by, { title: 'Hidden', status: 'failed' }),
        await video(tenant, k, by, { title: 'Hidden', month: '2026-08-01' }),
        await video(tenant, chemistry, by, { title: 'Hidden' }),
        await video(other, foreignClass, otherOwner.user, { title: 'Hidden' }),
        '0193f1c2-7b1d-7c3e-9a4f-000000000999',
      ];
      const bodies = new Set<string>();
      for (const id of hidden) {
        const problem = expectProblem(await me.api.get(mine(id)), 404, 'NOT_FOUND');
        bodies.add(problem.title);
      }
      expect(bodies.size).toBe(1);
      expect((await me.api.get(classUrl(k))).text).not.toContain('Hidden');
      // Release time passes: no job is needed to publish it.
      t.clock.advance(61_000);
      expect((await me.api.get(mine(hidden[0]!))).status).toBe(200);
    });

    it('a free YouTube lesson is open to every signed-in student, with a join hint', async () => {
      const id = await youtube(chemistry, { title: 'Free preview' });
      const guest = await learner(null);
      const res = myLessonSchema.strict().parse((await guest.api.get(mine(id))).body);
      expect(res).toMatchObject({ youtubeId: VIDEO, access: 'free', enrolled: false });
      // "Join this class" names the monthly fee of that class, not of another one.
      const [row] = await withTenant(db, tenant.id, (tx) =>
        tx.execute<{ fee: number }>(sql`select fee_cents::int as fee from classes where id = ${chemistry}::uuid`).then((r) => r.rows));
      expect(res.feeCents).toBe(row!.fee);
      const cheap = await f.klass(tenant, { name: 'Cheap class', feeCents: 123_450 });
      const cheapLesson = await youtube(cheap, { title: 'Other preview' });
      expect((await guest.api.get(mine(cheapLesson))).body.feeCents).toBe(123_450);
      const member = await learner(chemistry);
      expect((await member.api.get(mine(id))).body.enrolled).toBe(true);
      const page = await member.api.get(classUrl(chemistry));
      expect((page.body.items as { id: string; locked: boolean }[]).find((l) => l.id === id)?.locked).toBe(false);
      expectProblem(await guest.api.get(classUrl(chemistry)), 404, 'NOT_FOUND');
    });

    it('after leaving, a student keeps the months they paid for and nothing newer', async () => {
      const k = await f.klass(tenant, { name: 'Leavers', feeCents: FEE });
      const september = await video(tenant, k, staff.owner.user, { month: '2026-09-01' });
      const october = await video(tenant, k, staff.owner.user, { title: 'After leaving' });
      const me = await learner(k, '2026-09-01', '2026-09-01');
      await pay(me.student, '2026-09-01');
      expect((await me.api.get(mine(september))).body).toMatchObject({ enrolled: false });
      expectProblem(await me.api.get(mine(october)), 404, 'NOT_FOUND');
      const page = myClassLessonsResponseSchema.parse((await me.api.get(classUrl(k))).body);
      expect(page.month).toBe('2026-09-01');
      expect(page.months.map((m) => m.month)).toEqual(['2026-09-01']);
      expectProblem(await me.api.get(classUrl(k, '2026-10-01')), 404, 'NOT_FOUND');
      expectProblem(await me.api.get(classUrl(k, '2026-10-05')), 400, 'VALIDATION_FAILED');
    });

    it('a free lesson stays inside its institute: no title, class or fee for a student of another one', async () => {
      const id = await youtube(chemistry, { title: 'Free here only' });
      const stranger = await f.student(other);
      const theirs = api(t, other.host, await signInStudent(t, other, stranger));
      const problem = expectProblem(await theirs.get(mine(id)), 404, 'NOT_FOUND');
      expect(JSON.stringify(problem)).not.toMatch(/Free here only|feeCents|className/);
      expectProblem(await theirs.get(classUrl(chemistry)), 404, 'NOT_FOUND');
    });

    it('students only, and only on their own host', async () => {
      const id = await youtube(physics);
      for (const role of ['owner', 'teacher', 'cashier'] as const) {
        expectProblem(await staff[role].api.get(mine(id)), 403, 'FORBIDDEN');
        expectProblem(await staff[role].api.get(classUrl(physics)), 403, 'FORBIDDEN');
      }
      expectProblem(await api(t, tenant.host).get(mine(id)), 401, 'UNAUTHENTICATED');
      const cookie = await signInStudent(t, tenant, (await learner(physics)).student);
      expectProblem(await api(t, other.host, cookie).get(mine(id)), 401, 'UNAUTHENTICATED');
    });
  });

  it("another tenant's staff cannot list, change or delete these lessons", async () => {
    const id = await youtube(physics);
    expect((await otherOwner.api.get(`${ADMIN}?classId=${physics}`)).body.items).toEqual([]);
    expectProblem(await otherOwner.api.patch(`${ADMIN}/${id}`, { title: 'Taken' }), 404, 'NOT_FOUND');
    expectProblem(await otherOwner.api.delete(`${ADMIN}/${id}`), 404, 'NOT_FOUND');
    expectProblem(await otherOwner.api.post(YOUTUBE, link(physics)), 404, 'NOT_FOUND');
    expect((await staff.owner.api.patch(`${ADMIN}/${id}`, { title: 'Still ours' })).status).toBe(200);
  });

  const owner = () => ({
    kind: 'staff' as const,
    userId: staff.owner.user.id,
    tenantId: tenant.id,
    sessionId: 'test-session',
    roles: ['owner' as const],
  });
});
