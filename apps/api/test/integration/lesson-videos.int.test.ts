import { randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb, withTenant, type Db } from '@remix/db';
import {
  createVideoLessonResponseSchema,
  lessonPlaybackSchema,
  lessonSchema,
  videoUploadSchema,
  type StaffRole,
} from '@remix/types/api';
import { RateLimiterUnavailableError } from '../../src/common/rate-limit/rate-limiter';
import { ManualClock } from '../../src/common/time/clock';
import { bunnyWebhookSignature } from '../../src/integrations/video/bunny-signing';
import { MOCK_VIDEO_LIBRARY, type MockVideoProvider } from '../../src/integrations/video/video.mock';
import { VIDEO_PROVIDER, VideoProviderError } from '../../src/integrations/video/video.provider';
import { UPLOAD_ABANDONED_AFTER_MS, VideoJobRunner } from '../../src/modules/lessons/video-jobs';
import { expectProblem } from '../fixtures/problem';
import { createDbTestApp, Factory, ownerDb, type DbTestApp, type TenantFixture, type UserFixture } from './support/db-app';
import { feesOf, lines } from './support/fees';
import { api, signInStaff, signInStudent, staffByRole, type Api } from './support/people';

const ADMIN = '/api/v1/admin/lessons';
const HOOK = '/api/v1/webhooks/bunny';
const FEE = 250_000;
const MINUTE = 60_000;
const play = (id: string) => `/api/v1/me/lessons/${id}/playback`;

/** LES-02 and the API of LES-06 (ADR 0010 §3–4) on the mock provider and real Postgres RLS. */
describe('protected lesson videos', () => {
  let t: DbTestApp;
  let db: Db;
  let appDb: Db;
  let f: Factory;
  let tenant: TenantFixture;
  let other: TenantFixture;
  let staff: Record<StaffRole, { user: UserFixture; api: Api }>;
  let otherOwner: Api;
  let physics: string;
  let chemistry: string;
  let videos: MockVideoProvider;

  const body = (classId: string, extra: object = {}) => ({ classId, month: '2026-10-01', title: 'Doppler', ...extra });
  async function upload(classId = physics, extra: object = {}) {
    const res = await staff.owner.api.post(`${ADMIN}/video`, body(classId, extra));
    expect(res.status, res.text).toBe(201);
    const { lesson, upload: target } = createVideoLessonResponseSchema.strict().parse(res.body);
    return { id: lesson.id, lesson, target, videoId: target.headers.VideoId! };
  }
  /** Uploaded, encoded and re-read. */
  async function ready(classId = physics, extra: object = {}, durationSec: number | null = 3480) {
    const made = await upload(classId, extra);
    videos.set(made.videoId, { status: 'ready', durationSec, sizeBytes: 1_800_000_000 });
    expect((await staff.owner.api.post(`${ADMIN}/${made.id}/video/refresh`)).body.status).toMatch(/^(ready|scheduled)$/);
    return made;
  }
  const row = async (tn: TenantFixture, id: string) =>
    (
      await withTenant(db, tn.id, (tx) =>
        tx.execute<{ status: string; duration_sec: number | null; size_bytes: string | null; removed_at: Date | null }>(
          sql`select l.status, l.duration_sec, v.size_bytes, v.removed_at from lessons l
            join lesson_videos v on v.tenant_id = l.tenant_id and v.video_id = l.video_id where l.id = ${id}::uuid`,
        ),
      )
    ).rows[0]!;
  const webhook = (payload: object | string, change: Record<string, string> = {}, host = 'admin.remix.lk') => {
    const raw = typeof payload === 'string' ? payload : JSON.stringify(payload);
    return request(t.server)
      .post(HOOK)
      .set({
        Host: host,
        'Content-Type': 'application/json',
        'X-BunnyStream-Signature-Version': 'v1',
        'X-BunnyStream-Signature-Algorithm': 'hmac-sha256',
        'X-BunnyStream-Signature': bunnyWebhookSignature(Buffer.from(raw), MOCK_VIDEO_LIBRARY.readOnlyKey),
        ...change,
      })
      .send(raw);
  };
  const event = (videoId: string, extra: object = {}) => ({
    VideoLibraryId: Number(MOCK_VIDEO_LIBRARY.libraryId),
    VideoGuid: videoId,
    Status: 3,
    EventId: randomUUID(),
    ...extra,
  });
  async function learner(classId: string | null) {
    const student = await f.student(tenant);
    if (classId) await f.enroll(tenant, student.id, classId, { from: '2026-10-01' });
    await feesOf(t).generateInvoices(tenant.id, '2026-10');
    return { student, api: api(t, tenant.host, await signInStudent(t, tenant, student)) };
  }
  async function pay(student: UserFixture) {
    const line = (await lines(db, tenant.id)).find((l) => l.student_id === student.id && !l.voided)!;
    return feesOf(t).recordPayment(tenant.id, {
      method: 'cash',
      amountCents: line.amount_cents,
      lines: [line.id],
      idempotencyKey: `video-${student.id}`,
      receivedBy: null,
    });
  }
  /** The sweep compares with row times written by the database, so it gets its own clock. */
  const runnerAt = (ms: number) => new VideoJobRunner(appDb, videos, new ManualClock(new Date(Date.now() + ms)));

  beforeAll(async () => {
    t = await createDbTestApp();
    db = ownerDb();
    appDb = createDb(inject('dbUrls').app, { max: 2 });
    f = new Factory(db);
    videos = t.app.get<MockVideoProvider>(VIDEO_PROVIDER);
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    otherOwner = (await staffByRole(t, f, other, ['owner'])).owner.api;
    physics = await f.klass(tenant, { name: 'Physics', feeCents: FEE, teacherId: staff.teacher.user.id });
    chemistry = await f.klass(tenant, { name: 'Chemistry', feeCents: FEE });
  });
  beforeEach(() => {
    videos.reset();
    // Far from any rate limit, except in the test that looks for one.
    t.clock.advance(60 * MINUTE);
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
    await appDb.$client.end();
  });

  describe('upload (LES-02)', () => {
    it('creates the lesson and signs an upload for that one video', async () => {
      const { lesson, target, videoId, id } = await upload(physics, { notes: 'Try Q1–Q6' });
      expect(lesson).toMatchObject({ source: 'video', access: 'paid', status: 'uploading', notes: 'Try Q1–Q6', durationSec: null });
      expect(target.headers.VideoId).toBe(videoId);
      expect(new Date(target.expiresAt).getTime()).toBeLessThanOrEqual(Date.now() + 3600_000);
      expect(videos.videos.get(videoId)?.tenantId).toBe(tenant.id);
      const audit = (await f.audits(tenant, 'lesson.create')).find((a) => a.entityId === id);
      expect(audit?.after).toMatchObject({ classId: physics, source: 'video', access: 'paid' });
      expect(JSON.stringify(audit)).not.toContain(target.headers.AuthorizationSignature!);
    });

    it('makes one folder per institute and reuses it', async () => {
      const tn = await f.tenant();
      const own = (await staffByRole(t, f, tn, ['owner'])).owner.api;
      const klass = await f.klass(tn, { name: 'Folder', feeCents: FEE });
      for (let i = 0; i < 2; i += 1) expect((await own.post(`${ADMIN}/video`, body(klass))).status).toBe(201);
      expect(videos.callsTo('createCollection')).toEqual([{ tenantId: tn.id }]);
      const folders = videos.callsTo<{ collectionId: string }>('createVideo').map((c) => c.collectionId);
      expect(new Set(folders).size).toBe(1);
    });

    it('leaves neither a lesson nor a video behind when something fails half way', async () => {
      const klass = await f.klass(tenant, { name: 'Broken', feeCents: FEE });
      const count = async () => (await staff.owner.api.get(`${ADMIN}?classId=${klass}`)).body.items.length as number;
      const existing = videos.videos.size;
      videos.failNext(new VideoProviderError('create video', 'HTTP 500'));
      const problem = expectProblem(await staff.owner.api.post(`${ADMIN}/video`, body(klass)), 503, 'VIDEO_PROVIDER_UNAVAILABLE');
      expect(JSON.stringify(problem)).not.toContain('HTTP 500');
      expect(await count()).toBe(0);
      const sign = videos.signUpload.bind(videos);
      videos.signUpload = () => Promise.reject(new VideoProviderError('sign', 'x'));
      try {
        expectProblem(await staff.owner.api.post(`${ADMIN}/video`, body(klass)), 503, 'VIDEO_PROVIDER_UNAVAILABLE');
      } finally {
        videos.signUpload = sign;
      }
      expect(videos.callsTo('deleteVideo')).toHaveLength(1);
      expect(videos.videos.size).toBe(existing);
      expect(await count()).toBe(0);
    });

    it('signs again for the same lesson while it uploads, and never after it finished', async () => {
      const { id, videoId } = await upload();
      const again = await staff.teacher.api.post(`${ADMIN}/${id}/video/upload`);
      expect(videoUploadSchema.strict().parse(again.body).headers.VideoId).toBe(videoId);
      expect(again.headers['cache-control']).toBe('no-store');
      videos.set(videoId, { status: 'processing' });
      expect((await staff.owner.api.post(`${ADMIN}/${id}/video/refresh`)).body.status).toBe('processing');
      expectProblem(await staff.owner.api.post(`${ADMIN}/${id}/video/upload`), 409, 'CONFLICT');
    });

    it('per role and scope: no other staff, student, tenant or foreign class', async () => {
      const mineId = (await upload()).id;
      const theirs = (await upload(chemistry)).id;
      const calls = (id: string, classId: string) => (a: Api) => [
        () => a.post(`${ADMIN}/video`, body(classId)),
        () => a.post(`${ADMIN}/${id}/video/upload`),
        () => a.post(`${ADMIN}/${id}/video/refresh`),
        () => a.post(`${ADMIN}/${id}/playback`),
      ];
      const student = (await learner(physics)).api;
      videos.reset();
      for (const denied of [staff.cashier.api, staff.gatekeeper.api, student])
        for (const call of calls(mineId, physics)(denied)) expectProblem(await call(), 403, 'FORBIDDEN');
      for (const call of calls(mineId, physics)(api(t, tenant.host))) expectProblem(await call(), 401, 'UNAUTHENTICATED');
      for (const call of calls(mineId, physics)(otherOwner)) expectProblem(await call(), 404, 'NOT_FOUND');
      for (const call of calls(theirs, chemistry)(staff.teacher.api)) expectProblem(await call(), 404, 'NOT_FOUND');
      // Refused before the provider heard anything.
      expect(videos.calls).toEqual([]);
    });
  });

  describe('webhook (ADR 0010 §3)', () => {
    it('is only a hint: the lesson follows what the provider says when asked', async () => {
      const { id, videoId } = await upload();
      // The webhook claims "finished", but the provider still has no file.
      const early = await webhook(event(videoId));
      expect([early.status, early.text]).toEqual([200, 'OK']);
      await t.jobs.drain();
      expect(await row(tenant, id)).toMatchObject({ status: 'uploading' });

      videos.set(videoId, { status: 'ready', durationSec: 3480, sizeBytes: 1_800_000_000 });
      expect((await webhook(event(videoId), {}, tenant.host)).status).toBe(200);
      await t.jobs.drain();
      expect(await row(tenant, id)).toMatchObject({ status: 'ready', duration_sec: 3480, size_bytes: '1800000000' });
    });

    it('does nothing for a repeated delivery', async () => {
      const { videoId } = await ready();
      const payload = event(videoId);
      await webhook(payload);
      await t.jobs.drain();
      const asked = videos.callsTo('getVideo').length;
      expect((await webhook(payload)).status).toBe(200);
      await t.jobs.drain();
      expect(videos.callsTo('getVideo')).toHaveLength(asked);
    });

    it('refuses forged, unsigned and form-encoded requests, before any lookup', async () => {
      const { id, videoId } = await upload();
      videos.set(videoId, { status: 'ready' });
      const jobs = t.jobs.jobs.length;
      const forged = bunnyWebhookSignature(Buffer.from('{}'), MOCK_VIDEO_LIBRARY.readOnlyKey);
      const changes: Record<string, string>[] = [
        { 'X-BunnyStream-Signature': forged },
        { 'X-BunnyStream-Signature': '' },
        { 'X-BunnyStream-Signature-Version': 'v0' },
        { 'Content-Type': 'application/x-www-form-urlencoded' },
      ];
      for (const change of changes)
        expectProblem(await webhook(event(videoId), change), 401, 'UNAUTHENTICATED');
      expect(t.jobs.jobs).toHaveLength(jobs);
      expect((await row(tenant, id)).status).toBe('uploading');
    });

    it('accepts and ignores unknown videos, other libraries and nonsense', async () => {
      const { videoId } = await upload();
      const jobs = t.jobs.jobs.length;
      for (const payload of [event(randomUUID()), event(videoId, { VideoLibraryId: 99 }), 'not json', '[]'])
        expect((await webhook(payload)).status).toBe(200);
      expect(t.jobs.jobs).toHaveLength(jobs);
      expect((await webhook('x'.repeat(17_000))).status).toBe(413);
    });

    it("changes the owner's lesson only", async () => {
      const klass = await f.klass(other, { name: 'Other physics', feeCents: FEE });
      const res = await otherOwner.post(`${ADMIN}/video`, body(klass));
      const theirs = createVideoLessonResponseSchema.parse(res.body);
      const ours = await upload();
      videos.set(theirs.upload.headers.VideoId!, { status: 'ready' });
      videos.set(ours.videoId, { status: 'ready' });
      // Sent to our host, about their video.
      await webhook(event(theirs.upload.headers.VideoId!), {}, tenant.host);
      await t.jobs.drain();
      expect((await row(other, theirs.lesson.id)).status).toBe('ready');
      expect((await row(tenant, ours.id)).status).toBe('uploading');
    });

    it('asks for another delivery when the queue is down', async () => {
      const { videoId } = await upload();
      const add = t.jobs.add.bind(t.jobs);
      t.jobs.add = () => Promise.reject(new Error('queue down'));
      try {
        expect((await webhook(event(videoId))).status).toBe(500);
      } finally {
        t.jobs.add = add;
      }
    });
  });

  describe('jobs', () => {
    it('the sweep finds a lost webhook, but leaves fresh uploads alone', async () => {
      const tn = await f.tenant();
      const own = (await staffByRole(t, f, tn, ['owner'])).owner.api;
      const klass = await f.klass(tn, { name: 'Sweep', feeCents: FEE });
      const made = createVideoLessonResponseSchema.parse((await own.post(`${ADMIN}/video`, body(klass))).body);
      videos.set(made.upload.headers.VideoId!, { status: 'ready', durationSec: 90 });
      expect(await runnerAt(5 * MINUTE).sweep(tn.id)).toEqual({ synced: 0, removed: 0, failed: 0 });
      expect(await runnerAt(11 * MINUTE).sweep(tn.id)).toEqual({ synced: 1, removed: 0, failed: 0 });
      expect(await row(tn, made.lesson.id)).toMatchObject({ status: 'ready', duration_sec: 90 });
      expect(await runnerAt(11 * MINUTE).sweep(tn.id)).toEqual({ synced: 0, removed: 0, failed: 0 });
    });

    it('gives up on an upload that never arrived after two days', async () => {
      const { id } = await upload();
      await runnerAt(UPLOAD_ABANDONED_AFTER_MS - MINUTE).sync(tenant.id, id);
      expect((await row(tenant, id)).status).toBe('uploading');
      await runnerAt(UPLOAD_ABANDONED_AFTER_MS + MINUTE).sync(tenant.id, id);
      expect((await row(tenant, id)).status).toBe('failed');
    });

    it('an outage changes nothing and stops the sweep early', async () => {
      const tn = await f.tenant();
      const own = (await staffByRole(t, f, tn, ['owner'])).owner.api;
      const klass = await f.klass(tn, { name: 'Outage', feeCents: FEE });
      for (let i = 0; i < 5; i += 1) await own.post(`${ADMIN}/video`, body(klass));
      videos.reset();
      for (let i = 0; i < 3; i += 1) videos.failNext();
      expect(await runnerAt(11 * MINUTE).sweep(tn.id)).toEqual({ synced: 0, removed: 0, failed: 3 });
      expect(videos.callsTo('getVideo')).toHaveLength(3);
      const statuses = (await own.get(ADMIN)).body.items as { status: string }[];
      expect(new Set(statuses.map((l) => l.status))).toEqual(new Set(['uploading']));
    });

    it('the tick adds one sweep per institute and slot, ids only', async () => {
      const runner = t.app.get(VideoJobRunner);
      const tick = { kind: 'sweep_tick', tenantId: '00000000-0000-0000-0000-000000000000' } as const;
      await runner.run(tick, t.jobs);
      await runner.run(tick, t.jobs);
      const mine = t.jobs.of('videos').filter((j) => j.payload.kind === 'sweep' && j.payload.tenantId === tenant.id);
      expect(mine).toHaveLength(1);
      await t.jobs.drain();
      expect(mine[0]?.status).toBe('completed');
    });

    it('also sweeps institutes that are suspended or cancelled', async () => {
      for (const status of ['suspended', 'cancelled'] as const) {
        const tn = await f.tenant();
        await db.execute(sql`update tenants set status = ${status} where id = ${tn.id}::uuid`);
        await t.app
          .get(VideoJobRunner)
          .run({ kind: 'sweep_tick', tenantId: '00000000-0000-0000-0000-000000000000' }, t.jobs);
        expect(
          t.jobs.of('videos').filter((j) => j.payload.kind === 'sweep' && j.payload.tenantId === tn.id),
        ).toHaveLength(1);
        t.clock.advance(60 * 60 * 1000);
      }
      await t.jobs.drain();
    });

    it('deleting a lesson removes its video, also when the job was lost', async () => {
      const first = await ready();
      expect((await staff.owner.api.delete(`${ADMIN}/${first.id}`)).status).toBe(204);
      await t.jobs.drain();
      expect(videos.videos.has(first.videoId)).toBe(false);
      expect((await row(tenant, first.id)).removed_at).not.toBeNull();

      const second = await ready();
      const add = t.jobs.add.bind(t.jobs);
      t.jobs.add = () => Promise.reject(new Error('queue down'));
      try {
        expect((await staff.owner.api.delete(`${ADMIN}/${second.id}`)).status).toBe(204);
      } finally {
        t.jobs.add = add;
      }
      expect(videos.videos.has(second.videoId)).toBe(true);
      expect((await runnerAt(0).sweep(tenant.id)).removed).toBe(1);
      expect(videos.videos.has(second.videoId)).toBe(false);
      expect((await runnerAt(0).sweep(tenant.id)).removed).toBe(0);
    });

    it('never removes the video of a lesson that still exists', async () => {
      const { id, videoId } = await ready();
      await t.app.get(VideoJobRunner).remove(tenant.id, id);
      await t.app.get(VideoJobRunner).remove(other.id, id);
      expect(videos.callsTo('deleteVideo')).toEqual([]);
      expect(videos.videos.has(videoId)).toBe(true);
    });
  });

  describe('playback (LES-06, ADR 0010 §4)', () => {
    it('no token before payment, a short one after it, and none again after a reversal', async () => {
      const k = await f.klass(tenant, { name: 'Paid class', feeCents: FEE });
      const { id, videoId } = await ready(k);
      const me = await learner(k);
      const locked = await me.api.post(play(id));
      expectProblem(locked, 403, 'PAYMENT_REQUIRED');
      expect(locked.text).not.toContain(videoId);
      expect(videos.callsTo('createPlaybackUrl')).toEqual([]);

      const payment = await pay(me.student);
      const res = await me.api.post(play(id));
      expect(res.status, res.text).toBe(200);
      expect(res.headers['cache-control']).toBe('no-store');
      const pass = lessonPlaybackSchema.strict().parse(res.body);
      expect(pass.url).toContain(`/embed/${videoId}?token=`);
      const phone = me.student.phone;
      expect(pass.watermark).toMatch(new RegExp(`^TT-[0-9a-f]{6} · 0${phone.slice(3, 5)} xxx ${phone.slice(-4)}$`));
      expect(res.text).not.toContain(phone.slice(3));
      expect(videos.callsTo('createPlaybackUrl')).toEqual([{ tenantId: tenant.id, videoId, expiresInSec: 3480 + 1800 }]);
      expect(t.logs.text).not.toContain('mock-token');

      const owner = { kind: 'staff' as const, userId: staff.owner.user.id, tenantId: tenant.id, sessionId: 's', roles: ['owner' as const] };
      await feesOf(t).reversePayment(tenant.id, owner, payment.payment.id, 'Wrong student');
      expectProblem(await me.api.post(play(id)), 403, 'PAYMENT_REQUIRED');
    });

    it('never lives longer than two hours, however long the lesson is', async () => {
      const { id } = await ready(physics, { access: 'free' }, 4 * 3600);
      const guest = await learner(null);
      expect((await guest.api.post(play(id))).status).toBe(200);
      expect(videos.callsTo<{ expiresInSec: number }>('createPlaybackUrl')[0]?.expiresInSec).toBe(7200);
    });

    it('answers 404 for unfinished, unreleased, deleted, other-class and foreign lessons', async () => {
      const k = await f.klass(tenant, { name: 'Quiet', feeCents: FEE });
      const me = await learner(k);
      await pay(me.student);
      const deleted = await ready(k);
      await staff.owner.api.delete(`${ADMIN}/${deleted.id}`);
      const foreignClass = await f.klass(other, { name: 'Foreign', feeCents: FEE });
      const foreign = createVideoLessonResponseSchema.parse(
        (await otherOwner.post(`${ADMIN}/video`, body(foreignClass, { access: 'free' }))).body,
      );
      videos.set(foreign.upload.headers.VideoId!, { status: 'ready' });
      await otherOwner.post(`${ADMIN}/${foreign.lesson.id}/video/refresh`);
      const hidden = [
        (await upload(k)).id,
        (await ready(k, { releaseAt: '2027-01-01T00:00:00Z' })).id,
        deleted.id,
        (await ready(chemistry)).id,
        foreign.lesson.id,
        randomUUID(),
      ];
      videos.reset();
      for (const id of hidden) expectProblem(await me.api.post(play(id)), 404, 'NOT_FOUND');
      expect(videos.calls).toEqual([]);
    });

    it('students only, and a YouTube lesson has no token', async () => {
      const { id } = await ready(physics, { access: 'free' });
      expectProblem(await staff.owner.api.post(play(id)), 403, 'FORBIDDEN');
      expectProblem(await api(t, tenant.host).post(play(id)), 401, 'UNAUTHENTICATED');
      const link = await staff.owner.api.post(`${ADMIN}/youtube`, body(physics, { url: 'https://youtu.be/dQw4w9WgXcQ' }));
      const youtube = lessonSchema.parse(link.body).id;
      expectProblem(await (await learner(physics)).api.post(play(youtube)), 409, 'CONFLICT');
      expectProblem(await staff.owner.api.post(`${ADMIN}/${youtube}/playback`), 409, 'CONFLICT');
      expectProblem(await staff.owner.api.post(`${ADMIN}/${youtube}/video/upload`), 409, 'CONFLICT');
    });

    it('fails closed when the provider or the limiter is not available', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const me = await learner(physics);
      videos.failNext(new VideoProviderError('sign', 'not configured'));
      expectProblem(await me.api.post(play(id)), 503, 'VIDEO_PROVIDER_UNAVAILABLE');
      const count = t.limiter.consume.bind(t.limiter);
      t.limiter.consume = () => Promise.reject(new RateLimiterUnavailableError('down'));
      try {
        expect((await me.api.post(play(id))).status).toBe(503);
      } finally {
        t.limiter.consume = count;
      }
    });

    it('limits how many tokens one student can collect', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const me = await learner(physics);
      let last = 200;
      for (let i = 0; i < 121 && last === 200; i += 1) last = (await me.api.post(play(id))).status;
      expect(last).toBe(429);
    });

    it('staff preview works before release, for their own classes, once the video is ready', async () => {
      const soon = await ready(physics, { releaseAt: '2027-01-01T00:00:00Z' });
      const res = await staff.teacher.api.post(`${ADMIN}/${soon.id}/playback`);
      expect(lessonPlaybackSchema.strict().parse(res.body).watermark).toBe('teacher user');
      expect(res.headers['cache-control']).toBe('no-store');
      expectProblem(await staff.owner.api.post(`${ADMIN}/${(await upload()).id}/playback`), 409, 'CONFLICT');
      const stranger = api(t, tenant.host, await signInStaff(t, tenant, await f.staff(tenant, ['teacher'])));
      expectProblem(await stranger.post(`${ADMIN}/${soon.id}/playback`), 404, 'NOT_FOUND');
    });
  });
});
