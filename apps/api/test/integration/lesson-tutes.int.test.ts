import { decodePDFRawStream, PDFArray, PDFDocument, PDFName, PDFRawStream } from '@cantoo/pdf-lib';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, inject, it } from 'vitest';
import { createDb, withTenant, type Db } from '@remix/db';
import {
  lessonSchema,
  myClassLessonsResponseSchema,
  myLessonSchema,
  myTuteDownloadSchema,
  signedUrlSchema,
  startTuteResponseSchema,
  TUTE_MAX_BYTES,
  type StaffRole,
} from '@remix/types/api';
import { ManualClock } from '../../src/common/time/clock';
import type { MockStorageProvider } from '../../src/integrations/storage/storage.mock';
import { STORAGE_PROVIDER } from '../../src/integrations/storage/storage.provider';
import { TuteJobRunner } from '../../src/modules/lessons/tute-jobs';
import { expectProblem } from '../fixtures/problem';
import {
  createDbTestApp,
  Factory,
  ownerDb,
  type DbTestApp,
  type TenantFixture,
  type UserFixture,
} from './support/db-app';
import { feesOf, lines } from './support/fees';
import { api, signInStudent, staffByRole, type Api } from './support/people';

const ADMIN = '/api/v1/admin/lessons';
const FEE = 250_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
/** The text drawn on the first page (pdf-lib writes it as hex strings). */
async function textOf(pdf: Buffer): Promise<string[]> {
  const doc = await PDFDocument.load(pdf);
  const contents = doc.getPage(0).node.Contents();
  const streams =
    contents instanceof PDFArray
      ? contents.asArray().map((ref) => doc.context.lookup(ref))
      : [contents];
  const code = streams
    .map((s) =>
      s instanceof PDFRawStream
        ? Buffer.from(decodePDFRawStream(s).decode()).toString('latin1')
        : '',
    )
    .join('\n');
  return [...code.matchAll(/<([0-9A-Fa-f]+)>\s*Tj/g)].map((m) =>
    Buffer.from(m[1] ?? '', 'hex').toString('latin1'),
  );
}
const mine = (id: string) => `/api/v1/me/lessons/${id}/tute`;

/** LES-04 and LES-10 (ADR 0010 §6) on the in-memory storage and real Postgres RLS. */
describe('lesson tutes', () => {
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
  let storage: MockStorageProvider;
  let pdf: Buffer;

  const file = (extra: object = {}) => ({
    name: 'Tute 07 · Waves.pdf',
    sizeBytes: pdf.length,
    ...extra,
  });
  const lessonBody = (classId: string, extra: object = {}) => ({
    classId,
    month: '2026-10-01',
    title: 'Tute 07 · Waves',
    file: file(),
    ...extra,
  });
  /** Key (relative to the tenant) that a signed URL points at. */
  const keyOf = (url: string) => new URL(url).pathname.slice(1).split('/').slice(1).join('/');
  const keys = (tn: TenantFixture) => [...storage.objects].filter((k) => k.startsWith(`${tn.id}/`));

  async function begin(classId = physics, extra: object = {}, a = staff.owner.api, tn = tenant) {
    const res = await a.post(`${ADMIN}/pdf`, lessonBody(classId, extra));
    expect(res.status, res.text).toBe(201);
    const { lesson, upload } = startTuteResponseSchema.strict().parse(res.body);
    return { id: lesson.id, lesson, key: keyOf(upload.url), tn, a };
  }
  /** A PDF lesson that was uploaded and checked. */
  async function ready(
    classId = physics,
    extra: object = {},
    a = staff.owner.api,
    tn = tenant,
    content = pdf,
  ) {
    const made = await begin(classId, extra, a, tn);
    storage.put(tn.id, made.key, content, 'application/pdf');
    expect((await a.post(`${ADMIN}/${made.id}/tute/submit`)).status).toBe(200);
    await t.jobs.drain();
    return made;
  }
  const lessonOf = async (id: string, a = staff.owner.api) =>
    lessonSchema
      .strict()
      .parse(((await a.get(ADMIN)).body.items as { id: string }[]).find((l) => l.id === id));
  async function learner(classId: string | null) {
    const student = await f.student(tenant);
    if (classId) await f.enroll(tenant, student.id, classId, { from: '2026-10-01' });
    await feesOf(t).generateInvoices(tenant.id, '2026-10');
    return { student, api: api(t, tenant.host, await signInStudent(t, tenant, student)) };
  }
  async function pay(student: UserFixture) {
    const line = (await lines(db, tenant.id)).find(
      (l) => l.student_id === student.id && !l.voided,
    )!;
    return feesOf(t).recordPayment(tenant.id, {
      method: 'cash',
      amountCents: line.amount_cents,
      lines: [line.id],
      idempotencyKey: `tute-${student.id}`,
      receivedBy: null,
    });
  }
  /** Ask, let the worker run, ask again. */
  async function download(a: Api, id: string) {
    expect(myTuteDownloadSchema.parse((await a.post(mine(id))).body)).toEqual({
      state: 'preparing',
      retryAfterSec: 2,
    });
    await t.jobs.drain();
    const res = await a.post(mine(id));
    const body = myTuteDownloadSchema.parse(res.body);
    if (body.state !== 'ready') throw new Error(`not ready: ${res.text}`);
    return { url: body.url, key: keyOf(body.url), res };
  }
  const runnerAt = (ms: number) =>
    new TuteJobRunner(appDb, storage, new ManualClock(new Date(t.clock.now().getTime() + ms)));

  beforeAll(async () => {
    t = await createDbTestApp();
    db = ownerDb();
    appDb = createDb(inject('dbUrls').app, { max: 2 });
    f = new Factory(db);
    storage = t.app.get<MockStorageProvider>(STORAGE_PROVIDER);
    const doc = await PDFDocument.create();
    doc.addPage([595, 842]);
    pdf = Buffer.from(await doc.save());
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    otherOwner = (await staffByRole(t, f, other, ['owner'])).owner.api;
    physics = await f.klass(tenant, {
      name: 'Physics',
      feeCents: FEE,
      teacherId: staff.teacher.user.id,
    });
    chemistry = await f.klass(tenant, { name: 'Chemistry', feeCents: FEE });
  });
  beforeEach(() => {
    storage.reset();
    // Far from any rate limit.
    t.clock.advance(HOUR);
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
    await appDb.$client.end();
  });

  describe('upload (LES-04)', () => {
    it('a PDF lesson goes from uploading to ready, and only the checked file is handed out', async () => {
      const made = await begin(physics, { notes: 'Q3–Q8' });
      expect(made.lesson).toMatchObject({
        source: 'pdf',
        access: 'paid',
        status: 'uploading',
        tute: {
          name: 'Tute 07 · Waves.pdf',
          sizeBytes: pdf.length,
          status: 'uploading',
          failure: null,
        },
      });
      expect(made.key).toMatch(/^tutes\/2026\/10\/[0-9a-f-]{36}\.pdf$/);
      // The signature binds the type and the exact size.
      expect(storage.callsTo('createUploadUrl')[0]).toMatchObject({
        tenantId: tenant.id,
        contentType: 'application/pdf',
        sizeBytes: pdf.length,
        expiresInSec: 600,
      });
      expectProblem(
        await staff.owner.api.post(`${ADMIN}/${made.id}/tute/download`),
        409,
        'CONFLICT',
      );

      storage.put(tenant.id, made.key, pdf, 'application/pdf');
      expect((await staff.owner.api.post(`${ADMIN}/${made.id}/tute/submit`)).body.status).toBe(
        'processing',
      );
      // Pressing twice is harmless.
      expect((await staff.owner.api.post(`${ADMIN}/${made.id}/tute/submit`)).status).toBe(200);
      await t.jobs.drain();
      expect(await lessonOf(made.id)).toMatchObject({
        status: 'ready',
        tute: { status: 'ready', failure: null },
      });

      const res = await staff.teacher.api.post(`${ADMIN}/${made.id}/tute/download`);
      const { url } = signedUrlSchema.strict().parse(res.body);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(keyOf(url)).not.toBe(made.key);
      const audits = (await f.audits(tenant, 'lesson.tute_add')).filter(
        (a) => a.entityId === made.id,
      );
      expect(audits.map((a) => a.after)).toEqual([
        { name: 'Tute 07 · Waves.pdf', sizeBytes: pdf.length },
      ]);
      expect(JSON.stringify(audits)).not.toContain(made.key);
      expect(t.logs.text).not.toContain('sig=mock');
    });

    it('refuses a file that is not a PDF, whatever it is called, and lets the teacher try again', async () => {
      const { id } = await ready(
        physics,
        {},
        staff.owner.api,
        tenant,
        Buffer.from('<html><script>alert(1)</script></html>'),
      );
      expect(await lessonOf(id)).toMatchObject({
        status: 'failed',
        tute: { status: 'failed', failure: 'unreadable' },
      });
      const again = await staff.owner.api.post(`${ADMIN}/${id}/tute`, file({ name: 'Better.pdf' }));
      expect(again.status).toBe(201);
      const { lesson, upload } = startTuteResponseSchema.parse(again.body);
      expect(lesson).toMatchObject({
        status: 'uploading',
        tute: { name: 'Better.pdf', status: 'uploading' },
      });
      storage.put(tenant.id, keyOf(upload.url), pdf, 'application/pdf');
      await staff.owner.api.post(`${ADMIN}/${id}/tute/submit`);
      await t.jobs.drain();
      expect((await lessonOf(id)).status).toBe('ready');
    });

    it('refuses a PDF that could never be marked, instead of leaving students waiting', async () => {
      // A page without a size opens, but nothing can be drawn on it.
      const doc = await PDFDocument.load(pdf);
      doc.getPage(0).node.delete(PDFName.of('MediaBox'));
      const { id } = await ready(
        physics,
        {},
        staff.owner.api,
        tenant,
        Buffer.from(await doc.save()),
      );
      expect(await lessonOf(id)).toMatchObject({
        status: 'failed',
        tute: { status: 'failed', failure: 'unreadable' },
      });
    });

    it('says so when nothing was uploaded', async () => {
      const made = await begin();
      await staff.owner.api.post(`${ADMIN}/${made.id}/tute/submit`);
      await t.jobs.drain();
      expect((await lessonOf(made.id)).tute).toMatchObject({
        status: 'failed',
        failure: 'not_uploaded',
      });
    });

    it('attaches a tute to a video lesson; one at a time, removable, and never changing the video', async () => {
      const video = lessonSchema.parse(
        (
          await staff.owner.api.post(`${ADMIN}/video`, {
            classId: physics,
            month: '2026-10-01',
            title: 'Lesson 14',
          })
        ).body.lesson,
      );
      const attach = () => staff.teacher.api.post(`${ADMIN}/${video.id}/tute`, file());
      const { lesson, upload } = startTuteResponseSchema.parse((await attach()).body);
      expect(lesson).toMatchObject({
        source: 'video',
        status: 'uploading',
        tute: { status: 'uploading' },
      });
      storage.put(tenant.id, keyOf(upload.url), pdf, 'application/pdf');
      await staff.teacher.api.post(`${ADMIN}/${video.id}/tute/submit`);
      expectProblem(await attach(), 409, 'CONFLICT');
      await t.jobs.drain();
      expect(await lessonOf(video.id)).toMatchObject({
        status: 'uploading',
        tute: { status: 'ready' },
      });
      expectProblem(await attach(), 409, 'CONFLICT');

      const before = keys(tenant).length;
      expect((await staff.teacher.api.delete(`${ADMIN}/${video.id}/tute`)).status).toBe(204);
      await t.jobs.drain();
      expect(keys(tenant)).toHaveLength(before - 2);
      expect((await lessonOf(video.id)).tute).toBeNull();
      expectProblem(await staff.teacher.api.delete(`${ADMIN}/${video.id}/tute`), 404, 'NOT_FOUND');
      expect((await attach()).status).toBe(201);
    });

    it('a PDF lesson cannot lose its PDF; deleting the lesson deletes the files', async () => {
      const { id } = await ready();
      expectProblem(await staff.owner.api.delete(`${ADMIN}/${id}/tute`), 409, 'CONFLICT');
      const before = keys(tenant).length;
      expect((await staff.owner.api.delete(`${ADMIN}/${id}`)).status).toBe(204);
      await t.jobs.drain();
      expect(keys(tenant)).toHaveLength(before - 2);
    });

    it('refuses other types, sizes and unknown fields', async () => {
      for (const bad of [
        { sizeBytes: TUTE_MAX_BYTES + 1 },
        { name: 'x.docx' },
        { key: 'other/x.pdf' },
      ])
        expectProblem(
          await staff.owner.api.post(`${ADMIN}/pdf`, lessonBody(physics, { file: file(bad) })),
          400,
          'VALIDATION_FAILED',
        );
      expectProblem(
        await staff.owner.api.post(`${ADMIN}/pdf`, lessonBody(physics, { status: 'ready' })),
        400,
        'VALIDATION_FAILED',
      );
    });

    it('per role and scope: no other staff, student, tenant or foreign class', async () => {
      const ours = (await ready()).id;
      const theirs = (await ready(chemistry)).id;
      const calls = (id: string, classId: string) => (a: Api) => [
        () => a.post(`${ADMIN}/pdf`, lessonBody(classId)),
        () => a.post(`${ADMIN}/${id}/tute`, file()),
        () => a.post(`${ADMIN}/${id}/tute/submit`),
        () => a.post(`${ADMIN}/${id}/tute/download`),
        () => a.delete(`${ADMIN}/${id}/tute`),
      ];
      const student = (await learner(physics)).api;
      storage.reset();
      for (const denied of [staff.cashier.api, staff.gatekeeper.api, student])
        for (const call of calls(ours, physics)(denied))
          expectProblem(await call(), 403, 'FORBIDDEN');
      for (const call of calls(ours, physics)(api(t, tenant.host)))
        expectProblem(await call(), 401, 'UNAUTHENTICATED');
      for (const call of calls(ours, physics)(otherOwner))
        expectProblem(await call(), 404, 'NOT_FOUND');
      for (const call of calls(theirs, chemistry)(staff.teacher.api))
        expectProblem(await call(), 404, 'NOT_FOUND');
      expect(storage.calls).toEqual([]);
    });
  });

  describe('student copy (LES-10)', () => {
    it('no copy before payment, an own one after it, and none again after a reversal', async () => {
      const k = await f.klass(tenant, { name: 'Paid tutes', feeCents: FEE });
      const { id } = await ready(k);
      const me = await learner(k);
      const locked = await me.api.post(mine(id));
      expectProblem(locked, 403, 'PAYMENT_REQUIRED');
      const page = async () =>
        myClassLessonsResponseSchema.parse(
          (await me.api.get(`/api/v1/me/classes/${k}/lessons`)).body,
        ).items[0];
      expect(await page()).toMatchObject({ locked: true, tute: null });
      expect(
        t.jobs.of('tutes').filter((j) => j.payload.kind === 'stamp' && j.status === 'pending'),
      ).toEqual([]);

      const payment = await pay(me.student);
      const tute = { name: 'Tute 07 · Waves.pdf', sizeBytes: pdf.length };
      expect(await page()).toMatchObject({ locked: false, tute });
      expect(
        myLessonSchema.parse((await me.api.get(`/api/v1/me/lessons/${id}`)).body).tute,
      ).toEqual(tute);

      const got = await download(me.api, id);
      expect(got.res.headers['cache-control']).toBe('no-store');
      expect(got.key).toMatch(/^tute-copies\/2026\/10\/[0-9a-f-]{36}\.pdf$/);
      expect(storage.callsTo('createDownloadUrl').at(-1)).toMatchObject({
        expiresInSec: 600,
        downloadName: tute.name,
      });
      // The second download is the same file, without new work.
      const stamped = storage.callsTo('putObject').length;
      expect(keyOf((await me.api.post(mine(id))).body.url as string)).toBe(got.key);
      expect(storage.callsTo('putObject')).toHaveLength(stamped);

      const owner = {
        kind: 'staff' as const,
        userId: staff.owner.user.id,
        tenantId: tenant.id,
        sessionId: 's',
        roles: ['owner' as const],
      };
      await feesOf(t).reversePayment(tenant.id, owner, payment.payment.id, 'Wrong student');
      expectProblem(await me.api.post(mine(id)), 403, 'PAYMENT_REQUIRED');
    });

    it('gives every student a different file, marked with their number and masked phone', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const [a, b] = [await learner(null), await learner(null)];
      const [first, second] = [await download(a.api, id), await download(b.api, id)];
      expect(first.key).not.toBe(second.key);
      const content = (key: string) => storage.contents.get(`${tenant.id}/${key}`)!.body;
      for (const [copy, who] of [
        [first, a],
        [second, b],
      ] as const) {
        const studentNo = await withTenant(
          db,
          tenant.id,
          async (tx) =>
            (
              await tx.execute<{ no: string }>(
                sql`select student_no as no from students where user_id = ${who.student.id}::uuid`,
              )
            ).rows[0]!.no,
        );
        const marks = await textOf(content(copy.key));
        expect(marks).toHaveLength(2);
        for (const mark of marks) {
          expect(mark).toContain(studentNo);
          expect(mark).toContain(who.student.phone.slice(-4));
          expect(mark).not.toContain(who.student.phone.slice(3));
        }
      }
      // The full phone number is in neither the file, the job nor the logs.
      const phone = a.student.phone.slice(3);
      expect(JSON.stringify(t.jobs.of('tutes').map((j) => j.payload))).not.toContain(phone);
      expect(t.logs.text).not.toContain(phone);
    });

    it('answers 404 for lessons without a ready tute, unreleased, deleted, other-class and foreign ones', async () => {
      const k = await f.klass(tenant, { name: 'Quiet tutes', feeCents: FEE });
      const me = await learner(k);
      await pay(me.student);
      const deleted = await ready(k);
      await staff.owner.api.delete(`${ADMIN}/${deleted.id}`);
      const foreignClass = await f.klass(other, { name: 'Foreign', feeCents: FEE });
      const foreign = await ready(foreignClass, { access: 'free' }, otherOwner, other);
      const youtube = await staff.owner.api.post(`${ADMIN}/youtube`, {
        classId: k,
        month: '2026-10-01',
        title: 'No tute',
        url: 'https://youtu.be/dQw4w9WgXcQ',
      });
      const hidden = [
        (await begin(k)).id,
        (await ready(k, { releaseAt: '2027-01-01T00:00:00Z' })).id,
        deleted.id,
        (await ready(chemistry)).id,
        foreign.id,
        youtube.body.id as string,
      ];
      for (const id of hidden) expectProblem(await me.api.post(mine(id)), 404, 'NOT_FOUND');
      expectProblem(await staff.owner.api.post(mine(foreign.id)), 403, 'FORBIDDEN');
      expectProblem(await api(t, tenant.host).post(mine(foreign.id)), 401, 'UNAUTHENTICATED');
    });

    it('limits how often one student may ask, without holding up another', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const [a, b] = [await learner(null), await learner(null)];
      await download(a.api, id);
      let limited = 0;
      for (let i = 0; i < 245; i += 1)
        if ((await a.api.post(mine(id))).status === 429) limited += 1;
      expect(limited).toBeGreaterThan(0);
      await download(b.api, id);
    });

    it('a storage outage leaves the student waiting, and the next request tries again', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const me = await learner(null);
      await me.api.post(mine(id));
      for (let i = 0; i < 20; i += 1) storage.failNext(new Error('storage down'));
      await t.jobs.drain().catch(() => undefined);
      storage.reset();
      await download(me.api, id);
    });
  });

  describe('clean-up', () => {
    it('deletes the upload once its URL has expired, and copies after a day', async () => {
      const tn = await f.tenant();
      const own = (await staffByRole(t, f, tn, ['owner'])).owner.api;
      const k = await f.klass(tn, { name: 'Clean', feeCents: FEE });
      const made = await ready(k, { access: 'free' }, own, tn);
      const student = await f.student(tn);
      const me = api(t, tn.host, await signInStudent(t, tn, student));
      const copy = await download(me, made.id);
      expect(keys(tn)).toHaveLength(3);

      await runnerAt(5 * MINUTE).sweep(tn.id);
      expect(keys(tn)).toHaveLength(3);
      await runnerAt(16 * MINUTE).sweep(tn.id);
      expect(keys(tn)).toHaveLength(2);
      expect(keys(tn)).not.toContain(`${tn.id}/${made.key}`);
      expect((await runnerAt(25 * HOUR).sweep(tn.id)).copies).toBe(1);
      expect(keys(tn)).toHaveLength(1);
      expect(keys(tn)).not.toContain(`${tn.id}/${copy.key}`);
      // Gone, but one request away.
      await download(me, made.id);
    });

    it('does not hand out a copy that is about to be deleted', async () => {
      const { id } = await ready(physics, { access: 'free' });
      const { student, api: before } = await learner(null);
      await download(before, id);
      t.clock.advance(24 * HOUR - 10 * MINUTE);
      const later = api(t, tenant.host, await signInStudent(t, tenant, student));
      const res = await later.post(mine(id));
      expect(res.body).toEqual({ state: 'preparing', retryAfterSec: 2 });
      await t.jobs.drain();
      expect((await later.post(mine(id))).body.state).toBe('ready');
    });

    it('repairs a lost check and a lost removal, and gives up on an upload that never came', async () => {
      const tn = await f.tenant();
      const own = (await staffByRole(t, f, tn, ['owner'])).owner.api;
      const k = await f.klass(tn, { name: 'Lost', feeCents: FEE });
      const lost = await begin(k, {}, own, tn);
      storage.put(tn.id, lost.key, pdf, 'application/pdf');
      const never = await begin(k, {}, own, tn);
      const doomed = await ready(k, {}, own, tn);
      const add = t.jobs.add.bind(t.jobs);
      t.jobs.add = () => Promise.reject(new Error('queue down'));
      try {
        expect((await own.post(`${ADMIN}/${lost.id}/tute/submit`)).status).toBe(200);
        expect((await own.delete(`${ADMIN}/${doomed.id}`)).status).toBe(204);
      } finally {
        t.jobs.add = add;
      }
      const swept = await runnerAt(16 * MINUTE).sweep(tn.id, t.jobs);
      expect(swept).toMatchObject({ requeued: 1, removed: 1, abandoned: 0 });
      await t.jobs.drain();
      expect((await lessonOf(lost.id, own)).status).toBe('ready');
      expect(keys(tn).some((key) => key.includes(doomed.key))).toBe(false);
      expect((await runnerAt(25 * HOUR).sweep(tn.id, t.jobs)).abandoned).toBe(1);
      expect(await lessonOf(never.id, own)).toMatchObject({
        status: 'failed',
        tute: { failure: 'not_uploaded' },
      });
      expect(await runnerAt(25 * HOUR).sweep(tn.id, t.jobs)).toEqual({
        requeued: 0,
        abandoned: 0,
        removed: 0,
        copies: 0,
      });
    });

    it('never deletes files of a tute that is attached, and ticks once per institute and slot', async () => {
      const { id } = await ready();
      const tuteId = await withTenant(
        db,
        tenant.id,
        async (tx) =>
          (
            await tx.execute<{ id: string }>(
              sql`select id from lesson_tutes where lesson_id = ${id}::uuid`,
            )
          ).rows[0]!.id,
      );
      const before = keys(tenant).length;
      const runner = t.app.get(TuteJobRunner);
      await runner.remove(tenant.id, tuteId);
      await runner.remove(other.id, tuteId);
      expect(keys(tenant)).toHaveLength(before);
      const tick = {
        kind: 'sweep_tick',
        tenantId: '00000000-0000-0000-0000-000000000000',
      } as const;
      await runner.run(tick, t.jobs);
      await runner.run(tick, t.jobs);
      expect(
        t.jobs
          .of('tutes')
          .filter((j) => j.payload.kind === 'sweep' && j.payload.tenantId === tenant.id),
      ).toHaveLength(1);
      await t.jobs.drain();
    });

    it('also cleans up after institutes that are suspended or cancelled', async () => {
      for (const status of ['suspended', 'cancelled'] as const) {
        const tn = await f.tenant();
        await db.execute(sql`update tenants set status = ${status} where id = ${tn.id}::uuid`);
        const runner = t.app.get(TuteJobRunner);
        await runner.run(
          { kind: 'sweep_tick', tenantId: '00000000-0000-0000-0000-000000000000' },
          t.jobs,
        );
        expect(
          t.jobs
            .of('tutes')
            .filter((j) => j.payload.kind === 'sweep' && j.payload.tenantId === tn.id),
        ).toHaveLength(1);
        t.clock.advance(HOUR);
      }
      await t.jobs.drain();
    });
  });
});
