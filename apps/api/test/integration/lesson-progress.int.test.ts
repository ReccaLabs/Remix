import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb, withTenant, type Db } from '@remix/db';
import {
  continueWatchingSchema,
  lessonProgressSchema,
  listLessonsResponseSchema,
  myClassLessonsResponseSchema,
  myLessonSchema,
  videoUsageSchema,
  type StaffRole,
} from '@remix/types/api';
import { MockVideoProvider } from '../../src/integrations/video/video.mock';
import { VIDEO_PROVIDER } from '../../src/integrations/video/video.provider';
import { FEES_SYSTEM_TENANT } from '../../src/jobs/queues';
import { VideoJobRunner } from '../../src/modules/lessons/video-jobs';
import { countVideoUsage } from '../../src/modules/lessons/video-usage';
import { expectProblem } from '../fixtures/problem';
import { createDbTestApp, Factory, ownerDb, type DbTestApp, type TenantFixture, type UserFixture } from './support/db-app';
import { feesOf, lines } from './support/fees';
import { api, signInStudent, staffByRole, type Api } from './support/people';

const ADMIN = '/api/v1/admin/lessons';
const USAGE = '/api/v1/admin/usage/video';
const CONTINUE = '/api/v1/me/continue-watching';
const progress = (id: string) => `/api/v1/me/lessons/${id}/progress`;
const FEE = 250_000;
const LENGTH = 3120;

/** LES-09 and LES-11 (ADR 0010 §5) on real Postgres RLS. The clock starts in mid October 2026. */
describe('watch progress and video usage', () => {
  let t: DbTestApp;
  let db: Db;
  let appDb: Db;
  let f: Factory;
  let tenant: TenantFixture;
  let other: TenantFixture;
  let staff: Record<StaffRole, { user: UserFixture; api: Api }>;
  let foreign: Record<StaffRole, { user: UserFixture; api: Api }>;
  let physics: string;
  let foreignClass: string;

  interface Made {
    id: string;
    videoId: string;
  }
  async function video(
    tn: TenantFixture,
    classId: string,
    by: UserFixture,
    o: { access?: string; status?: string; month?: string; release?: Date; title?: string; sizeBytes?: number } = {},
  ): Promise<Made> {
    const videoId = randomUUID();
    return withTenant(db, tn.id, async (tx) => {
      const { rows } = await tx.execute<{ id: string }>(sql`insert into lessons
        (tenant_id, class_id, month, title, source, access, status, release_at, video_id, duration_sec, created_by)
        values (${tn.id}::uuid, ${classId}::uuid, ${o.month ?? '2026-10-01'}::date, ${o.title ?? 'Waves'}, 'video', ${o.access ?? 'paid'}::lesson_access,
          ${o.status ?? 'ready'}::lesson_status, ${o.release ?? new Date(t.clock.now().getTime() - 1000)}, ${videoId}::uuid, ${LENGTH}, ${by.id}::uuid) returning id`);
      await tx.execute(sql`insert into lesson_videos (tenant_id, video_id, size_bytes)
        values (${tn.id}::uuid, ${videoId}::uuid, ${o.sizeBytes ?? 1000})`);
      return { id: rows[0]!.id, videoId };
    });
  }
  async function learner(tn = tenant, classId = physics) {
    const student = await f.student(tn);
    await f.enroll(tn, student.id, classId, { from: '2026-10-01' });
    await feesOf(t).generateInvoices(tn.id, '2026-10');
    return { student, api: api(t, tn.host, await signInStudent(t, tn, student)) };
  }
  async function pay(student: UserFixture, tn = tenant) {
    const line = (await lines(db, tn.id)).find((l) => l.student_id === student.id && !l.voided)!;
    return feesOf(t).recordPayment(tn.id, {
      method: 'cash',
      amountCents: line.amount_cents,
      lines: [line.id],
      idempotencyKey: `progress-${student.id}`,
      receivedBy: null,
    });
  }
  const paidLearner = async (tn = tenant, classId = physics) => {
    const who = await learner(tn, classId);
    const payment = await pay(who.student, tn);
    return { ...who, payment };
  };
  const views = async (id: string) =>
    listLessonsResponseSchema.parse((await staff.owner.api.get(ADMIN)).body).items.find((l) => l.id === id)?.views;
  const stored = async (tn: TenantFixture, id: string) =>
    (
      await withTenant(db, tn.id, (tx) =>
        tx.execute<{ student_id: string }>(sql`select student_id from lesson_progress where lesson_id = ${id}::uuid`),
      )
    ).rows;

  beforeAll(async () => {
    t = await createDbTestApp();
    db = ownerDb();
    appDb = createDb(inject('dbUrls').app, { max: 2 });
    f = new Factory(db);
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    foreign = await staffByRole(t, f, other, ['owner']);
    physics = await f.klass(tenant, { name: 'Physics', feeCents: FEE, teacherId: staff.teacher.user.id });
    foreignClass = await f.klass(other, { name: 'Foreign', feeCents: FEE });
  });
  beforeEach(() => {
    t.clock.advance(60 * 60_000);
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
    await appDb.$client.end();
  });

  describe('progress (LES-09)', () => {
    it('remembers the position, keeps the furthest point, and shows both in the lesson and the class', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const { api: me } = await paidLearner();
      expect(myLessonSchema.strict().parse((await me.get(`/api/v1/me/lessons/${id}`)).body).progress).toBeNull();

      const first = await me.put(progress(id), { positionSec: 1084 });
      expect(first.status, first.text).toBe(200);
      expect(first.headers['cache-control']).toBe('no-store');
      expect(lessonProgressSchema.strict().parse(first.body)).toEqual({ positionSec: 1084, furthestSec: 1084, completedAt: null });
      const back = await me.put(progress(id), { positionSec: 60 });
      expect(back.body).toEqual({ positionSec: 60, furthestSec: 1084, completedAt: null });

      const lesson = myLessonSchema.strict().parse((await me.get(`/api/v1/me/lessons/${id}`)).body);
      expect(lesson.progress).toEqual(back.body);
      const list = myClassLessonsResponseSchema.strict().parse((await me.get(`/api/v1/me/classes/${physics}/lessons`)).body);
      expect(list.items.find((l) => l.id === id)?.progress).toEqual(back.body);
    });

    it('marks as done and undoes it, without losing the position', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const { api: me } = await paidLearner();
      await me.put(progress(id), { positionSec: 500 });
      const done = await me.put(progress(id), { done: true });
      expect(done.body).toEqual({ positionSec: 500, furthestSec: 500, completedAt: t.clock.now().toISOString() });
      t.clock.advance(60_000);
      // Watching again, or pressing twice, keeps the first time.
      expect((await me.put(progress(id), { positionSec: 510, done: true })).body.completedAt).toBe(done.body.completedAt);
      expect((await me.put(progress(id), { positionSec: 20 })).body.completedAt).toBe(done.body.completedAt);
      expect((await me.put(progress(id), { done: false })).body).toEqual({ positionSec: 20, furthestSec: 510, completedAt: null });
    });

    it('never stores a position past the end, and refuses nonsense', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const { api: me } = await paidLearner();
      expect((await me.put(progress(id), { positionSec: 86_400 })).body.positionSec).toBe(LENGTH);
      for (const bad of [{}, { positionSec: -1 }, { positionSec: 1.5 }, { positionSec: 86_401 }, { positionSec: '5' }, { done: 'yes' }, { done: true, studentId: randomUUID() }])
        expectProblem(await me.put(progress(id), bad), 400, 'VALIDATION_FAILED');
    });

    it('a YouTube lesson can be started and finished, but has no position', async () => {
      const made = await staff.owner.api.post(`${ADMIN}/youtube`, {
        classId: physics,
        month: '2026-10-01',
        title: 'Intro',
        url: 'https://youtu.be/dQw4w9WgXcQ',
        releaseAt: new Date(t.clock.now().getTime() - 1000).toISOString(),
      });
      const id = (made.body as { id: string }).id;
      const { api: me } = await learner();
      expect((await me.put(progress(id), { positionSec: 40 })).body).toEqual({ positionSec: 0, furthestSec: 0, completedAt: null });
      expect((await me.put(progress(id), { done: true })).body.completedAt).not.toBeNull();
      expect((await me.get(CONTINUE)).body).toEqual({ item: null });
      expect(await views(id)).toBe(1);
    });

    it('passes the same access check as watching, and writes nothing when it fails', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const later = await video(tenant, physics, staff.owner.user, { release: new Date(t.clock.now().getTime() + 60_000) });
      const processing = await video(tenant, physics, staff.owner.user, { status: 'processing' });
      const theirs = await video(other, foreignClass, foreign.owner.user, { access: 'free' });
      const unpaid = await learner();
      const paid = await paidLearner();
      const stranger = await paidLearner(other, foreignClass);

      expectProblem(await unpaid.api.put(progress(id), { positionSec: 5 }), 403, 'PAYMENT_REQUIRED');
      expectProblem(await unpaid.api.put(progress(id), { done: true }), 403, 'PAYMENT_REQUIRED');
      for (const hidden of [later.id, processing.id, theirs.id, randomUUID()])
        expectProblem(await paid.api.put(progress(hidden), { positionSec: 5 }), 404, 'NOT_FOUND');
      expectProblem(await stranger.api.put(progress(id), { positionSec: 5 }), 404, 'NOT_FOUND');
      for (const role of ['owner', 'teacher', 'cashier'] as const)
        expect((await staff[role].api.put(progress(id), { positionSec: 5 })).status, role).toBe(403);
      expect((await api(t, tenant.host).put(progress(id), { positionSec: 5 })).status).toBe(401);
      for (const [tn, lesson] of [[tenant, id], [tenant, later.id], [tenant, processing.id], [other, theirs.id]] as const)
        expect(await stored(tn, lesson)).toEqual([]);
    });

    it('is private to the student, and counts one view per student', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const a = await paidLearner();
      const b = await paidLearner();
      expect(await views(id)).toBe(0);
      for (const positionSec of [10, 20, 30]) await a.api.put(progress(id), { positionSec });
      expect(await views(id)).toBe(1);
      expect((await b.api.get(`/api/v1/me/lessons/${id}`)).body.progress).toBeNull();
      expect((await b.api.get(CONTINUE)).body.item).toBeNull();
      await b.api.put(progress(id), { positionSec: 999 });
      expect((await a.api.get(`/api/v1/me/lessons/${id}`)).body.progress.positionSec).toBe(30);
      expect(await views(id)).toBe(2);
    });

    it('two reports at the same moment make one row', async () => {
      const { id } = await video(tenant, physics, staff.owner.user);
      const { api: me } = await paidLearner();
      const all = await Promise.all([10, 20, 30, 40].map((positionSec) => me.put(progress(id), { positionSec })));
      expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      expect(await stored(tenant, id)).toHaveLength(1);
      expect((await me.get(`/api/v1/me/lessons/${id}`)).body.progress.furthestSec).toBe(40);
    });
  });

  describe('continue watching (LES-09)', () => {
    it('offers the latest unfinished video, and drops it when done', async () => {
      const [one, two] = [
        await video(tenant, physics, staff.owner.user, { title: 'One' }),
        await video(tenant, physics, staff.owner.user, { title: 'Two' }),
      ];
      const { api: me } = await paidLearner();
      expect((await me.get(CONTINUE)).body).toEqual({ item: null });
      await me.put(progress(one.id), { positionSec: 100 });
      await me.put(progress(two.id), { positionSec: 200 });
      const res = await me.get(CONTINUE);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(continueWatchingSchema.strict().parse(res.body).item).toEqual({
        lessonId: two.id,
        title: 'Two',
        classId: physics,
        className: 'Physics',
        month: '2026-10-01',
        positionSec: 200,
        durationSec: LENGTH,
      });
      await me.put(progress(one.id), { positionSec: 110 });
      expect((await me.get(CONTINUE)).body.item.title).toBe('One');
      await me.put(progress(one.id), { done: true });
      expect((await me.get(CONTINUE)).body.item.title).toBe('Two');
      // Opened and closed at once: nothing to continue.
      await me.put(progress(two.id), { positionSec: 0 });
      expect((await me.get(CONTINUE)).body.item).toBeNull();
    });

    it('hides a lesson that a reversal locked again or that was deleted', async () => {
      const paid = await video(tenant, physics, staff.owner.user, { title: 'Paid' });
      const free = await video(tenant, physics, staff.owner.user, { title: 'Free', access: 'free' });
      const { api: me, payment } = await paidLearner();
      await me.put(progress(free.id), { positionSec: 5 });
      await me.put(progress(paid.id), { positionSec: 5 });
      expect((await me.get(CONTINUE)).body.item.title).toBe('Paid');
      const undo = await staff.owner.api.post(`/api/v1/admin/payments/${payment.payment.id}/reverse`, { reason: 'Wrong student' });
      expect(undo.status, undo.text).toBe(200);
      expect((await me.get(CONTINUE)).body.item.title).toBe('Free');
      const list = (await me.get(`/api/v1/me/classes/${physics}/lessons`)).body.items as { id: string }[];
      expect(list.find((l) => l.id === paid.id)).toMatchObject({ locked: true, progress: null });
      expect((await staff.owner.api.delete(`${ADMIN}/${free.id}`)).status).toBe(204);
      expect((await me.get(CONTINUE)).body).toEqual({ item: null });
    });

    it('is for students', async () => {
      expect((await staff.owner.api.get(CONTINUE)).status).toBe(403);
      expect((await api(t, tenant.host).get(CONTINUE)).status).toBe(401);
    });
  });

  describe('video usage (LES-11)', () => {
    const DAY = '2026-10-14';
    const rowsOf = async (tn: TenantFixture) =>
      (
        await withTenant(db, tn.id, (tx) =>
          tx.execute<{ day: string; delivered: string | null; stored: string | null }>(
            sql`select day::text, video_delivered_bytes::text as delivered, video_stored_bytes::text as stored from usage_daily order by day`,
          ),
        )
      ).rows;
    const measure = (bytes: Record<string, number> | null) => {
      const mock = new MockVideoProvider();
      mock.delivered = bytes && new Map(Object.entries(bytes));
      return mock;
    };

    it('gives each tenant its own bytes, removed videos included, and a second run changes nothing', async () => {
      const [a, b] = [await f.tenant(), await f.tenant()];
      const [sa, sb] = [await staffByRole(t, f, a, ['owner']), await staffByRole(t, f, b, ['owner'])];
      const kept = await video(a, await f.klass(a, { name: 'Usage', feeCents: FEE }), sa.owner.user, { sizeBytes: 700 });
      const gone = await video(a, await f.klass(a, { name: 'Usage', feeCents: FEE }), sa.owner.user, { sizeBytes: 50 });
      const theirs = await video(b, await f.klass(b, { name: 'Usage', feeCents: FEE }), sb.owner.user, { sizeBytes: 9 });
      await withTenant(db, a.id, (tx) =>
        tx.execute(sql`update lesson_videos set removed_at = now() where video_id = ${gone.videoId}::uuid`),
      );
      const provider = measure({ [kept.videoId]: 3_000_000_000, [gone.videoId]: 25, [theirs.videoId]: 4, [randomUUID()]: 1e12 });

      expect(await countVideoUsage(appDb, provider, [a.id, b.id], DAY)).toEqual({ written: 2, measured: true });
      const expected = [{ day: DAY, delivered: '3000000025', stored: '700' }];
      expect(await rowsOf(a)).toEqual(expected);
      expect(await rowsOf(b)).toEqual([{ day: DAY, delivered: '4', stored: '9' }]);
      expect(provider.callsTo('deliveredBytes')).toEqual([
        { from: new Date('2026-10-13T18:30:00Z'), to: new Date('2026-10-14T18:30:00Z') },
      ]);

      // Measured already: not even a request.
      const again = measure({ [kept.videoId]: 1 });
      expect(await countVideoUsage(appDb, again, [a.id, b.id], DAY)).toEqual({ written: 0, measured: true });
      expect(again.callsTo('deliveredBytes')).toEqual([]);
      expect(await rowsOf(a)).toEqual(expected);
    });

    it('stays empty when nothing measured it, and fills in later', async () => {
      const a = await f.tenant();
      const own = await staffByRole(t, f, a, ['owner']);
      const v = await video(a, await f.klass(a, { name: 'Usage', feeCents: FEE }), own.owner.user, { sizeBytes: 700 });
      expect(await countVideoUsage(appDb, measure(null), [a.id], DAY)).toEqual({ written: 1, measured: false });
      expect(await rowsOf(a)).toEqual([{ day: DAY, delivered: null, stored: '700' }]);
      expect(videoUsageSchema.strict().parse((await own.owner.api.get(USAGE)).body)).toEqual({
        month: '2026-10-01',
        deliveredBytes: null,
        storedBytes: 700,
        measuredThrough: null,
      });
      await countVideoUsage(appDb, measure({ [v.videoId]: 0 }), [a.id], DAY);
      expect((await own.owner.api.get(USAGE)).body).toMatchObject({ deliveredBytes: 0, measuredThrough: DAY });
    });

    it('adds up this month only, for owners and admins of that institute only', async () => {
      for (const [day, bytes] of [['2026-09-30', 5], ['2026-10-01', 10], ['2026-10-13', 20]] as const)
        await withTenant(db, tenant.id, (tx) =>
          tx.execute(sql`insert into usage_daily (tenant_id, day, video_delivered_bytes) values (${tenant.id}::uuid, ${day}::date, ${bytes})`),
        );
      for (const role of ['owner', 'admin'] as const) {
        const res = await staff[role].api.get(USAGE);
        expect(res.headers['cache-control']).toBe('no-store');
        expect(res.body).toEqual({ month: '2026-10-01', deliveredBytes: 30, storedBytes: null, measuredThrough: '2026-10-13' });
      }
      expect((await foreign.owner.api.get(USAGE)).body).toMatchObject({ deliveredBytes: null });
      for (const role of ['teacher', 'cashier', 'gatekeeper'] as const)
        expectProblem(await staff[role].api.get(USAGE), 403, 'FORBIDDEN');
      const { api: me } = await learner();
      expect((await me.get(USAGE)).status).toBe(403);
      expect((await api(t, tenant.host).get(USAGE)).status).toBe(401);
    });

    it('every night counts yesterday and tries the day before again', async () => {
      const mock = t.app.get<MockVideoProvider>(VIDEO_PROVIDER);
      const a = await f.tenant();
      const own = await staffByRole(t, f, a, ['owner']);
      const v = await video(a, await f.klass(a, { name: 'Usage', feeCents: FEE }), own.owner.user);
      mock.delivered = new Map([[v.videoId, 42]]);
      await t.app.get(VideoJobRunner).run({ kind: 'usage_tick', tenantId: FEES_SYSTEM_TENANT }, t.jobs);
      await t.jobs.drain();
      mock.delivered = null;
      const today = new Date(t.clock.now().getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
      const days = (await rowsOf(a)).map((r) => [r.day, r.delivered]);
      expect(days).toHaveLength(2);
      expect(days.every(([day, bytes]) => day! < today && bytes === '42')).toBe(true);
    });
  });
});
