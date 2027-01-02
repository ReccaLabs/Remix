import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { withTenant, type Db } from '@remix/db';
import {
  classSessionSchema,
  joinLiveResponseSchema,
  listLiveResponseSchema,
  liveSessionSchema,
  myLiveResponseSchema,
  startLiveResponseSchema,
  startZoomConnectResponseSchema,
  zoomConnectionSchema,
  type LiveSession,
  type StaffRole,
} from '@remix/types/api';
import type { MockMeetingProvider } from '../../src/integrations/meeting/meeting.mock';
import {
  MEETING_PROVIDER,
  MeetingProviderError,
  type MeetingErrorReason,
} from '../../src/integrations/meeting/meeting.provider';
import { LiveJobRunner } from '../../src/modules/live/live-jobs';
import { LiveSyncService } from '../../src/modules/live/live-sync.service';
import { LiveService } from '../../src/modules/live/live.service';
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
import { api, scopeTeacher, signInStaff, signInStudent, type Api } from './support/people';

const LIVE = '/api/v1/admin/live';
const MINE = '/api/v1/me/live';
const OPEN = '/api/v1/admin/sessions';
const ZOOM = '/api/v1/admin/settings/zoom';
const FEE = 250_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
/** START is Thursday 15 October 2026, 10:00 in Colombo. */
const TODAY = '2026-10-15';
const SATURDAY = '2026-10-17';
const NIL = '00000000-0000-0000-0000-000000000000';

interface Person {
  user: UserFixture;
  api: Api;
}

interface Institute {
  tenant: TenantFixture;
  owner: Person;
}

describe('Live classes LIV-02..05, real Postgres RLS', () => {
  let t: DbTestApp;
  let db: Db;
  let f: Factory;
  let zoom: MockMeetingProvider;
  let serial = 0;
  const institutes: TenantFixture[] = [];
  /** Every link seen, to search logs, audit rows and jobs for. */
  const links = new Set<string>();

  const staff = async (tenant: TenantFixture, roles: StaffRole[]): Promise<Person> => {
    const user = await f.staff(tenant, roles, { name: `${roles.join('+')} user` });
    return { user, api: api(t, tenant.host, await signInStaff(t, tenant, user)) };
  };

  const connect = async (owner: Api) => {
    serial += 1;
    zoom.account = {
      userId: `live-user-${serial}`,
      accountId: `live-account-${serial}`,
      email: `teacher${serial}@example.invalid`,
      licensed: true,
      capacity: 100,
    };
    const start = await owner.post(`${ZOOM}/connect`);
    expect(start.status, start.text).toBe(200);
    const url = new URL(startZoomConnectResponseSchema.parse(start.body).authorizeUrl);
    const res = await owner.post(`${ZOOM}/complete`, {
      state: url.searchParams.get('state'),
      code: 'code',
    });
    expect(res.status, res.text).toBe(200);
    return zoomConnectionSchema.parse(res.body);
  };

  /** A fresh institute: overlaps are per institute, so tests do not meet each other. */
  const institute = async (connected = true): Promise<Institute> => {
    const tenant = await f.tenant();
    institutes.push(tenant);
    const owner = await staff(tenant, ['owner']);
    if (connected) await connect(owner.api);
    await t.jobs.drain();
    return { tenant, owner };
  };

  const klass = (i: Institute, extra: Partial<Parameters<Factory['klass']>[1]> = {}) =>
    f.klass(i.tenant, {
      name: `Live ${(serial += 1)}`,
      feeCents: FEE,
      place: 'online',
      ...extra,
    });

  const student = async (
    i: Institute,
    classId: string,
    opts: { name?: string; free?: boolean } = {},
  ) => {
    const user = await f.student(i.tenant, { name: opts.name ?? 'Nimali Perera' });
    await f.enroll(i.tenant, user.id, classId, {
      from: '2026-10-01',
      ...(opts.free ? { feeOverrideCents: 0 } : {}),
    });
    return user;
  };
  const signedIn = async (i: Institute, user: UserFixture) =>
    api(t, i.tenant.host, await signInStudent(t, i.tenant, user));

  const pay = async (i: Institute, user: UserFixture, classId: string, month = '2026-10') => {
    await feesOf(t).generateInvoices(i.tenant.id, month);
    const line = (await lines(db, i.tenant.id)).find(
      (l) =>
        l.student_id === user.id &&
        l.class_id === classId &&
        l.month === `${month}-01` &&
        !l.voided,
    );
    const { payment } = await feesOf(t).recordPayment(i.tenant.id, {
      method: 'cash',
      amountCents: line!.amount_cents,
      lines: [line!.id],
      idempotencyKey: `live-${user.id}-${classId}-${month}`,
      receivedBy: null,
    });
    return payment.id;
  };

  const parsed = (res: { status: number; text: string; body: unknown }): LiveSession => {
    expect(res.status, res.text).toBe(200);
    return liveSessionSchema.strict().parse(res.body);
  };
  const body = (classId: string, extra: object = {}) => ({
    classId,
    date: TODAY,
    startTime: '10:30',
    durationMinutes: 90,
    ...extra,
  });
  const schedule = async (who: Api, classId: string, extra: object = {}) => {
    const live = parsed(await who.post(LIVE, body(classId, extra)));
    await t.jobs.drain();
    return live;
  };

  interface Row extends Record<string, unknown> {
    id: string;
    session_id: string;
    meeting_id: string | null;
    meeting_state: string;
    starts_at: string;
    status: string;
    series_id: string | null;
    cancel_reason: string | null;
  }
  const liveRows = (i: Institute) =>
    withTenant(db, i.tenant.id, async (tx) => {
      const res =
        await tx.execute<Row>(sql`select l.id, l.session_id, l.meeting_id, l.meeting_state,
        l.cancel_reason, s.starts_at, s.status, s.series_id
        from live_sessions l join class_sessions s on s.id = l.session_id order by s.starts_at`);
      return res.rows;
    });
  const liveRow = async (i: Institute, sessionId: string) =>
    (await liveRows(i)).find((r) => r.session_id === sessionId)!;
  const registrants = (i: Institute) =>
    withTenant(db, i.tenant.id, async (tx) => {
      const res = await tx.execute<{
        student_id: string;
        state: string;
        registrant_id: string | null;
        alias: string | null;
        has_link: boolean;
      }>(sql`select student_id, state, registrant_id, alias, link_ciphertext is not null as has_link
        from live_registrants order by student_id`);
      return res.rows;
    });
  const meetingOf = async (i: Institute, sessionId: string) => {
    const row = await liveRow(i, sessionId);
    return row.meeting_id ? zoom.meetings.get(row.meeting_id) : undefined;
  };
  const sync = (i: Institute, reach: 'near' | 'all' = 'near') =>
    t.app.get(LiveSyncService).tenant(i.tenant.id, reach);
  const join = async (who: Api, sessionId: string) => {
    const res = await who.post(`${MINE}/${sessionId}/join`);
    expect(res.status, res.text).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const answer = joinLiveResponseSchema.parse(res.body);
    if (answer.state === 'ready') links.add(answer.joinUrl);
    return answer;
  };
  const mine = async (who: Api, range = 'today') => {
    const res = await who.get(`${MINE}?range=${range}`);
    expect(res.status, res.text).toBe(200);
    expect(res.text).not.toContain('meeting.mock');
    return myLiveResponseSchema.strict().parse(res.body);
  };
  const fail = (reason: MeetingErrorReason, times = 1) => {
    for (let n = 0; n < times; n++) zoom.failNext(new MeetingProviderError('test', reason));
  };

  beforeAll(async () => {
    t = await createDbTestApp({ INTEGRATIONS_KEY: Buffer.alloc(32, 7).toString('base64') });
    db = ownerDb();
    f = new Factory(db);
    zoom = t.app.get<MockMeetingProvider>(MEETING_PROVIDER);
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
  });
  beforeEach(() => {
    t.clock.set(START);
    zoom.reset();
  });

  describe('who may', () => {
    let a: Institute;
    let b: Institute;
    let session: LiveSession;
    let classA: string;

    beforeAll(async () => {
      t.clock.set(START);
      a = await institute();
      b = await institute();
      classA = await klass(a);
      session = await schedule(a.owner.api, classA);
    });

    const attempts = (who: Api) => [
      who.get(LIVE),
      who.post(LIVE, body(classA, { startTime: '15:00' })),
      who.get(`${LIVE}/${session.id}`),
      who.patch(`${LIVE}/${session.id}`, { startTime: '16:00' }),
      who.post(`${LIVE}/${session.id}/cancel`, {}),
      who.post(`${LIVE}/${session.id}/start`),
    ];

    it.each(['cashier', 'gatekeeper'] as const)('refuses a %s everywhere', async (role) => {
      const who = await staff(a.tenant, [role]);
      for (const res of await Promise.all(attempts(who.api))) expectProblem(res, 403, 'FORBIDDEN');
    });

    it('refuses students and strangers on the staff routes, and staff on the student ones', async () => {
      const learner = await signedIn(a, await student(a, classA));
      for (const res of await Promise.all(attempts(learner))) expectProblem(res, 403, 'FORBIDDEN');
      for (const res of await Promise.all(attempts(api(t, a.tenant.host))))
        expectProblem(res, 401, 'UNAUTHENTICATED');
      expectProblem(await a.owner.api.get(MINE), 403, 'FORBIDDEN');
      expectProblem(await a.owner.api.post(`${MINE}/${session.id}/join`), 403, 'FORBIDDEN');
      expectProblem(await api(t, a.tenant.host).get(MINE), 401, 'UNAUTHENTICATED');
    });

    it('lets an admin in', async () => {
      const admin = await staff(a.tenant, ['admin']);
      expect(parsed(await admin.api.get(`${LIVE}/${session.id}`)).id).toBe(session.id);
    });

    it('shows another institute nothing of this one', async () => {
      const list = listLiveResponseSchema.parse((await b.owner.api.get(LIVE)).body);
      expect(list.items).toEqual([]);
      for (const res of await Promise.all(attempts(b.owner.api).slice(2)))
        expectProblem(res, 404, 'NOT_FOUND');
      expectProblem(
        await b.owner.api.post(LIVE, body(classA, { startTime: '15:00' })),
        404,
        'NOT_FOUND',
      );
      const outsider = await signedIn(b, await f.student(b.tenant));
      expectProblem(await outsider.post(`${MINE}/${session.id}/join`), 404, 'NOT_FOUND');
      expect((await mine(outsider)).items).toEqual([]);
      const cookie = await signInStaff(t, a.tenant, a.owner.user);
      expect((await api(t, b.tenant.host, cookie).get(LIVE)).status).toBe(401);
    });

    it('keeps a teacher inside their own classes, also one who is a cashier too', async () => {
      for (const roles of [['teacher'], ['teacher', 'cashier']] as StaffRole[][]) {
        const teacher = await staff(a.tenant, roles);
        const own = await klass(a);
        await scopeTeacher(f, teacher.user, [own]);
        for (const res of await Promise.all(attempts(teacher.api).slice(1)))
          expectProblem(res, 404, 'NOT_FOUND');
        const time = roles.length === 1 ? '13:00' : '16:00';
        const theirs = await schedule(teacher.api, own, { startTime: time });
        const list = listLiveResponseSchema.parse((await teacher.api.get(LIVE)).body);
        expect(list.items.map((x) => x.id)).toEqual([theirs.id]);
        expect(
          listLiveResponseSchema.parse((await teacher.api.get(`${LIVE}?classId=${classA}`)).body)
            .items,
        ).toEqual([]);
        parsed(await teacher.api.post(`${LIVE}/${theirs.id}/cancel`, {}));
      }
    });

    it('takes no unknown fields and no student id', async () => {
      const bad = await a.owner.api.post(LIVE, { ...body(classA), tenantId: b.tenant.id });
      expectProblem(bad, 400, 'VALIDATION_FAILED');
    });
  });

  describe('scheduling (LIV-03)', () => {
    it('makes one meeting and registers only those who paid or hold a free card', async () => {
      const i = await institute();
      const classId = await klass(i);
      const paid = await student(i, classId, { name: 'Nimali Perera' });
      const free = await student(i, classId, { name: 'Free Card', free: true });
      const unpaid = await student(i, classId, { name: 'Not Paid' });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      await pay(i, paid, classId);
      const live = await schedule(i.owner.api, classId);

      expect(live).toMatchObject({ state: 'scheduled', repeats: false, inside: null });
      const after = parsed(await i.owner.api.get(`${LIVE}/${live.id}`));
      expect(after).toMatchObject({ meeting: 'ready', invited: 2 });
      const meeting = (await meetingOf(i, live.id))!;
      expect(meeting.schedule).toMatchObject({ durationMinutes: 90, timezone: 'Asia/Colombo' });
      expect(meeting.schedule.startAt.toISOString()).toBe('2026-10-15T05:00:00.000Z');
      expect(meeting.registrants.size).toBe(2);
      for (const alias of meeting.registrants.values())
        expect(alias).toMatch(/^r-[0-9a-f]{26}@nomail\.remix\.lk$/);
      const rows = await registrants(i);
      expect(rows.map((r) => r.student_id).sort()).toEqual([paid.id, free.id].sort());
      expect(rows.every((r) => r.state === 'registered' && r.has_link)).toBe(true);
      expect(rows.some((r) => r.student_id === unpaid.id)).toBe(false);
      const names = zoom.callsTo<{ firstName: string; lastName: string }>('addRegistrant');
      expect(names.map((n) => n.firstName).sort()).toEqual(['Free Card', 'Nimali Perera']);
      expect(names.every((n) => /^· TT-/.test(n.lastName))).toBe(true);
    });

    it('refuses the past, a hall class, an archived one, too far ahead and a wrong time', async () => {
      const i = await institute();
      const online = await klass(i);
      const hall = await klass(i, { place: 'hall' });
      const gone = await klass(i, { archived: true });
      const later = await klass(i, { startsOn: '2026-11-01' });
      const post = (b: object) => i.owner.api.post(LIVE, b);
      for (const b of [
        body(online, { startTime: '09:00' }),
        body(online, { date: '2026-10-14' }),
        body(online, { date: '2026-12-11' }),
        body(online, { durationMinutes: 5 }),
        body(online, { repeatUntil: '2026-11-01' }),
        body(hall),
        body(gone),
        body(later),
      ])
        expectProblem(await post(b), 400, 'VALIDATION_FAILED');
      expectProblem(await post(body(NIL)), 404, 'NOT_FOUND');
      expect(await liveRows(i)).toEqual([]);
    });

    it('needs a Zoom connection', async () => {
      const i = await institute(false);
      expectProblem(await i.owner.api.post(LIVE, body(await klass(i))), 409, 'CONFLICT');
    });

    it('refuses an overlap with any live class of the institute, and allows back to back', async () => {
      const i = await institute();
      const a = await klass(i);
      const b = await klass(i);
      await schedule(i.owner.api, a);
      for (const startTime of ['10:30', '11:30', '10:15'])
        expectProblem(await i.owner.api.post(LIVE, body(b, { startTime })), 409, 'CONFLICT');
      await schedule(i.owner.api, b, { startTime: '12:00' });
      expect(await liveRows(i)).toHaveLength(2);
    });

    it('lets only one of two overlapping requests at once win', async () => {
      const i = await institute();
      const a = await klass(i);
      const b = await klass(i);
      const results = await Promise.all([
        i.owner.api.post(LIVE, body(a)),
        i.owner.api.post(LIVE, body(b)),
      ]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    });

    it('uses the session a register already opened', async () => {
      const i = await institute();
      const classId = await klass(i, { schedules: [[4, '10:30', 90]] });
      const res = await i.owner.api.post(OPEN, { classId, date: TODAY, startTime: '10:30' });
      expect(res.status, res.text).toBe(200);
      const opened = classSessionSchema.parse(res.body);
      expect((await schedule(i.owner.api, classId)).id).toBe(opened.id);
    });

    it('makes the meeting 14 days ahead, not earlier', async () => {
      const i = await institute();
      const live = await schedule(i.owner.api, await klass(i), { date: '2026-11-05' });
      expect(await liveRow(i, live.id)).toMatchObject({
        meeting_id: null,
        meeting_state: 'pending',
      });
      t.clock.set(new Date(START.getTime() + 8 * DAY));
      await sync(i, 'all');
      expect(await liveRow(i, live.id)).toMatchObject({ meeting_state: 'ready' });
    });

    it('repeats weekly for eight weeks, fills in the next week daily, and stops at the end date', async () => {
      const i = await institute();
      const open = await schedule(i.owner.api, await klass(i), {
        date: SATURDAY,
        repeatWeekly: true,
      });
      const ending = await schedule(i.owner.api, await klass(i), {
        date: SATURDAY,
        startTime: '15:00',
        repeatWeekly: true,
        repeatUntil: '2026-10-31',
      });
      expect(open.repeats).toBe(true);
      let rows = await liveRows(i);
      const of = (id: string) => {
        const series = rows.find((r) => r.session_id === id)!.series_id;
        return rows.filter((r) => r.series_id === series);
      };
      expect(of(open.id)).toHaveLength(8);
      expect(of(ending.id)).toHaveLength(3);
      await t.app.get(LiveJobRunner).run({ kind: 'daily', tenantId: i.tenant.id, ref: 'a' });
      rows = await liveRows(i);
      expect(of(open.id)).toHaveLength(8);
      t.clock.set(new Date(START.getTime() + 7 * DAY));
      await Promise.all([
        t.app.get(LiveSyncService).daily(i.tenant.id),
        t.app.get(LiveSyncService).daily(i.tenant.id),
      ]);
      rows = await liveRows(i);
      expect(of(open.id)).toHaveLength(9);
      expect(of(ending.id)).toHaveLength(3);
    });

    it('refuses a repeat when a later date overlaps', async () => {
      const i = await institute();
      await schedule(i.owner.api, await klass(i), { date: '2026-10-31' });
      expectProblem(
        await i.owner.api.post(LIVE, body(await klass(i), { date: SATURDAY, repeatWeekly: true })),
        409,
        'CONFLICT',
      );
      expect(await liveRows(i)).toHaveLength(1);
    });

    it('lists this week, next week and the past', async () => {
      const i = await institute();
      const classId = await klass(i);
      const now = await schedule(i.owner.api, classId);
      const next = await schedule(i.owner.api, classId, { date: '2026-10-20' });
      const list = async (range: string) =>
        listLiveResponseSchema
          .strict()
          .parse((await i.owner.api.get(`${LIVE}?range=${range}`)).body);
      expect((await list('this_week')).items.map((x) => x.id)).toEqual([now.id]);
      expect(await list('next_week')).toMatchObject({
        total: 1,
        capacity: 100,
        connection: 'connected',
      });
      expect((await list('next_week')).items[0]!.id).toBe(next.id);
      expect((await list('past')).items).toEqual([]);
      t.clock.set(new Date(START.getTime() + HOUR));
      expect((await list('this_week')).items[0]!.state).toBe('live');
      t.clock.set(new Date(START.getTime() + 5 * HOUR));
      const later = await staff(i.tenant, ['admin']);
      const past = listLiveResponseSchema.parse((await later.api.get(`${LIVE}?range=past`)).body);
      expect(past.items.map((x) => [x.id, x.state, x.totals])).toEqual([[now.id, 'ended', null]]);
    });
  });

  describe('changing and cancelling', () => {
    it('moves a class, keeps the links, and leaves the old slot taken', async () => {
      const i = await institute();
      const classId = await klass(i, { schedules: [[6, '08:00', 90]] });
      const paid = await student(i, classId);
      await pay(i, paid, classId);
      const live = await schedule(i.owner.api, classId, {
        date: SATURDAY,
        startTime: '08:00',
        repeatWeekly: true,
        repeatUntil: '2026-10-24',
      });
      const before = await registrants(i);
      const moved = parsed(await i.owner.api.patch(`${LIVE}/${live.id}`, { startTime: '14:00' }));
      expect(moved.startsAt).toBe('2026-10-17T08:30:00.000Z');
      await t.jobs.drain();
      expect((await meetingOf(i, live.id))!.schedule.startAt.toISOString()).toBe(moved.startsAt);
      expect(await registrants(i)).toEqual(before);

      // The timetable's 08:00 still means this class.
      const opened = await i.owner.api.post(OPEN, { classId, date: SATURDAY, startTime: '08:00' });
      expect(classSessionSchema.parse(opened.body).id).toBe(live.id);
      await t.app.get(LiveSyncService).daily(i.tenant.id);
      expect(await liveRows(i)).toHaveLength(2);

      // Back to where it was.
      parsed(await i.owner.api.patch(`${LIVE}/${live.id}`, { startTime: '08:00' }));
      const stored = await withTenant(db, i.tenant.id, async (tx) =>
        tx.execute<{ moved_from: string | null }>(
          sql`select moved_from from class_sessions where id = ${live.id}`,
        ),
      );
      expect(stored.rows[0]!.moved_from).toBeNull();
    });

    it('refuses a move onto another live class, into the past, or after the start', async () => {
      const i = await institute();
      const live = await schedule(i.owner.api, await klass(i));
      await schedule(i.owner.api, await klass(i), { startTime: '15:00' });
      const patch = (b: object) => i.owner.api.patch(`${LIVE}/${live.id}`, b);
      expectProblem(await patch({ startTime: '15:30' }), 409, 'CONFLICT');
      expectProblem(await patch({ startTime: '09:00' }), 400, 'VALIDATION_FAILED');
      expectProblem(await patch({}), 400, 'VALIDATION_FAILED');
      t.clock.set(new Date(START.getTime() + 31 * MINUTE));
      expectProblem(await patch({ durationMinutes: 120 }), 409, 'CONFLICT');
    });

    it('cancels: meeting deleted, links erased, joining refused, reason shown, safe to repeat', async () => {
      const i = await institute();
      const classId = await klass(i);
      const paid = await student(i, classId);
      await pay(i, paid, classId);
      const live = await schedule(i.owner.api, classId);
      const learner = await signedIn(i, paid);
      const meetingId = (await liveRow(i, live.id)).meeting_id!;
      const cancel = () =>
        i.owner.api.post(`${LIVE}/${live.id}/cancel`, { reason: 'Teacher is unwell' });
      expect(parsed(await cancel()).state).toBe('cancelled');
      expect(parsed(await cancel()).state).toBe('cancelled');
      await t.jobs.drain();
      expect(zoom.meetings.has(meetingId)).toBe(false);
      expect(await registrants(i)).toMatchObject([
        { state: 'removed', has_link: false, alias: null },
      ]);
      expect(await liveRow(i, live.id)).toMatchObject({ meeting_id: null });
      expectProblem(await learner.post(`${MINE}/${live.id}/join`), 409, 'CONFLICT');
      expect((await mine(learner)).items).toMatchObject([
        { state: 'cancelled', cancelReason: 'Teacher is unwell' },
      ]);
      expect(await f.audits(i.tenant, 'live.cancel')).toHaveLength(1);
    });

    it('erases the link although Zoom is down, and deletes the meeting later', async () => {
      const i = await institute();
      const classId = await klass(i);
      await pay(i, await student(i, classId), classId);
      const live = await schedule(i.owner.api, classId);
      const meetingId = (await liveRow(i, live.id)).meeting_id!;
      fail('unavailable', 5);
      parsed(await i.owner.api.post(`${LIVE}/${live.id}/cancel`, {}));
      await t.jobs.drain();
      expect(await registrants(i)).toMatchObject([{ has_link: false }]);
      expect(zoom.meetings.has(meetingId)).toBe(true);
      zoom.reset();
      await sync(i);
      expect(zoom.meetings.has(meetingId)).toBe(false);
      expect(await registrants(i)).toMatchObject([{ state: 'removed' }]);
    });

    it('ends a weekly repeat from one date on', async () => {
      const i = await institute();
      const classId = await klass(i);
      const first = await schedule(i.owner.api, classId, { date: SATURDAY, repeatWeekly: true });
      const third = (await liveRows(i))[2]!;
      parsed(
        await i.owner.api.post(`${LIVE}/${third.session_id}/cancel`, { scope: 'this_and_later' }),
      );
      await t.jobs.drain();
      const rows = await liveRows(i);
      expect(rows.map((r) => r.status)).toEqual([
        'scheduled',
        'scheduled',
        ...Array<string>(6).fill('cancelled'),
      ]);
      t.clock.set(new Date(START.getTime() + 14 * DAY));
      await t.app.get(LiveSyncService).daily(i.tenant.id);
      expect(await liveRows(i)).toHaveLength(8);
      expect(first.repeats).toBe(true);
    });
  });

  describe('what a student gets on the Live tab (LIV-04/05)', () => {
    let i: Institute;
    let other: Institute;
    let classId: string;
    let live: LiveSession;
    let paid: UserFixture;
    const learners = {} as Record<'paid' | 'unpaid' | 'free' | 'reversed' | 'stranger', Api>;

    const states = async (who: Api) => (await mine(who)).items.map((x) => x.state);
    const refused = async (who: Api, status: number, code: 'PAYMENT_REQUIRED' | 'NOT_FOUND') => {
      const res = await who.post(`${MINE}/${live.id}/join`);
      expectProblem(res, status, code);
      expect(res.text).not.toContain('meeting.mock');
    };

    beforeAll(async () => {
      t.clock.set(START);
      i = await institute();
      other = await institute();
      classId = await klass(i);
      paid = await student(i, classId, { name: 'Paid Student' });
      const unpaid = await student(i, classId, { name: 'Unpaid Student' });
      const free = await student(i, classId, { name: 'Free Card', free: true });
      const reversed = await student(i, classId, { name: 'Reversed Payment' });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      await pay(i, paid, classId);
      const paymentId = await pay(i, reversed, classId);
      live = await schedule(i.owner.api, classId);
      const owner = await staff(i.tenant, ['owner']);
      const res = await owner.api.post(`/api/v1/admin/payments/${paymentId}/reverse`, {
        reason: 'Bounced',
      });
      expect(res.status, res.text).toBe(200);
      await t.jobs.drain();
      learners.paid = await signedIn(i, paid);
      learners.unpaid = await signedIn(i, unpaid);
      learners.free = await signedIn(i, free);
      learners.reversed = await signedIn(i, reversed);
      learners.stranger = await signedIn(i, await f.student(i.tenant));
    });
    // Joining is open: 10 minutes before 10:30.
    beforeEach(() => {
      t.clock.set(new Date(START.getTime() + 20 * MINUTE));
    });

    it.each(['paid', 'free'] as const)('lets a %s student join', async (who) => {
      expect(await states(learners[who])).toEqual(['open']);
      expect((await join(learners[who], live.id)).state).toBe('ready');
    });

    it('gives each student their own link, never a classmate’s', async () => {
      const links = [];
      for (const who of ['paid', 'free'] as const) {
        const answer = await join(learners[who], live.id);
        links.push(answer.state === 'ready' ? answer.joinUrl : who);
      }
      expect(new Set(links).size).toBe(2);
    });

    it.each(['unpaid', 'reversed'] as const)('refuses an %s student', async (who) => {
      expect(await states(learners[who])).toEqual(['not_paid']);
      await refused(learners[who], 403, 'PAYMENT_REQUIRED');
    });

    it('shows and gives nothing to a student who is not in the class', async () => {
      expect(await states(learners.stranger)).toEqual([]);
      await refused(learners.stranger, 404, 'NOT_FOUND');
    });

    it('shows and gives nothing to another institute, on either host', async () => {
      const user = await f.student(other.tenant);
      const theirs = await signedIn(other, user);
      expect(await states(theirs)).toEqual([]);
      await refused(theirs, 404, 'NOT_FOUND');
      // A paid student's session is worth nothing on the other institute's address.
      const cookie = await signInStudent(t, i.tenant, paid);
      const crossed = api(t, other.tenant.host, cookie);
      expect((await crossed.get(MINE)).status).toBe(401);
      expect((await crossed.post(`${MINE}/${live.id}/join`)).status).toBe(401);
    });

    it('says a class was cancelled, with the reason', async () => {
      parsed(await i.owner.api.post(`${LIVE}/${live.id}/cancel`, { reason: 'Teacher is ill' }));
      expect((await mine(learners.paid)).items).toMatchObject([
        { state: 'cancelled', cancelReason: 'Teacher is ill' },
      ]);
      expectProblem(await learners.paid.post(`${MINE}/${live.id}/join`), 409, 'CONFLICT');
    });
  });

  describe('registrations (LIV-05)', () => {
    const setup = async () => {
      const i = await institute();
      const classId = await klass(i);
      const user = await student(i, classId);
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      const live = await schedule(i.owner.api, classId);
      const learner = await signedIn(i, user);
      return { i, classId, user, live, learner };
    };

    it('registers after a payment, and takes the link away after a reversal', async () => {
      const { i, classId, user, live, learner } = await setup();
      expect(await registrants(i)).toEqual([]);
      const paymentId = await pay(i, user, classId);
      await t.jobs.drain();
      const [before] = await registrants(i);
      expect(before).toMatchObject({ student_id: user.id, state: 'registered' });
      t.clock.set(new Date(START.getTime() + 20 * MINUTE));
      expect((await join(learner, live.id)).state).toBe('ready');

      const owner = await staff(i.tenant, ['owner']);
      const reversed = await owner.api.post(`/api/v1/admin/payments/${paymentId}/reverse`, {
        reason: 'Wrong student',
      });
      expect(reversed.status, reversed.text).toBe(200);
      // No job has run: the join check alone refuses.
      expectProblem(await learner.post(`${MINE}/${live.id}/join`), 403, 'PAYMENT_REQUIRED');
      await sync(i);
      expect(await registrants(i)).toMatchObject([{ state: 'removed', has_link: false }]);
      expect((await meetingOf(i, live.id))!.registrants.size).toBe(0);

      // Paid again: a new address and a new link, never the old one.
      zoom.reset();
      await feesOf(t).recordPayment(i.tenant.id, {
        method: 'cash',
        amountCents: FEE,
        lines: [(await lines(db, i.tenant.id)).find((l) => !l.voided)!.id],
        idempotencyKey: `again-${user.id}`,
        receivedBy: null,
      });
      await t.jobs.drain();
      const [after] = await registrants(i);
      expect(after!.alias).not.toBe(before!.alias);
      expect(after!.registrant_id).not.toBe(before!.registrant_id);
    });

    it('answers "preparing" to somebody who paid just before class, then the link', async () => {
      const { i, classId, user, live, learner } = await setup();
      t.clock.set(new Date(START.getTime() + 25 * MINUTE));
      await pay(i, user, classId);
      // The payment job was lost.
      t.jobs.jobs.length = 0;
      expect(await join(learner, live.id)).toEqual({ state: 'preparing', retryAfterSec: 5 });
      await join(learner, live.id);
      expect(t.jobs.of('live').filter((j) => j.status === 'pending')).toHaveLength(1);
      await t.jobs.drain();
      expect((await join(learner, live.id)).state).toBe('ready');
      expect(zoom.callsTo('addRegistrant')).toHaveLength(1);
    });

    it('refuses in this order: not enrolled, unpaid, too early, over', async () => {
      const { i, classId, user, live, learner } = await setup();
      const stranger = await signedIn(i, await f.student(i.tenant));
      expectProblem(await stranger.post(`${MINE}/${live.id}/join`), 404, 'NOT_FOUND');
      expectProblem(await learner.post(`${MINE}/${NIL}/join`), 404, 'NOT_FOUND');
      expectProblem(await learner.post(`${MINE}/${live.id}/join`), 403, 'PAYMENT_REQUIRED');
      expect((await mine(learner)).items).toMatchObject([
        { state: 'not_paid', month: '2026-10-01' },
      ]);
      await pay(i, user, classId);
      await t.jobs.drain();
      // 10 minutes and one second before 10:30.
      t.clock.set(new Date(START.getTime() + 20 * MINUTE - 1000));
      expectProblem(await learner.post(`${MINE}/${live.id}/join`), 409, 'JOIN_NOT_OPEN');
      expect((await mine(learner)).items).toMatchObject([{ state: 'upcoming' }]);
      t.clock.set(new Date(START.getTime() + 20 * MINUTE));
      expect((await mine(learner)).items).toMatchObject([{ state: 'open' }]);
      expect((await join(learner, live.id)).state).toBe('ready');
      t.clock.set(new Date(START.getTime() + 2 * HOUR));
      expectProblem(await learner.post(`${MINE}/${live.id}/join`), 409, 'CONFLICT');
      expect((await mine(learner)).items).toMatchObject([{ state: 'ended' }]);
    });

    it('gives each student only their own link, named for them', async () => {
      const { i, classId, user, live, learner } = await setup();
      const second = await student(i, classId, { name: 'Kasun Silva' });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      await pay(i, user, classId);
      await pay(i, second, classId);
      await t.jobs.drain();
      const other = await signedIn(i, second);
      t.clock.set(new Date(START.getTime() + 20 * MINUTE));
      const a = await join(learner, live.id);
      const b = await join(other, live.id);
      expect(a.state === 'ready' && b.state === 'ready' && a.joinUrl !== b.joinUrl).toBe(true);
      expect((await mine(other)).joinName).toMatch(/^Kasun Silva · TT-/);
    });

    it('takes the link from a student who was archived', async () => {
      const { i, classId, user, live } = await setup();
      await pay(i, user, classId);
      await t.jobs.drain();
      await db.execute(sql`update students set archived_at = now() where user_id = ${user.id}`);
      await sync(i);
      expect(await registrants(i)).toMatchObject([{ state: 'removed', has_link: false }]);
      expect((await meetingOf(i, live.id))!.registrants.size).toBe(0);
    });

    it('makes one meeting and one registration when syncs run at once', async () => {
      const i = await institute();
      const classId = await klass(i);
      for (const name of ['One', 'Two', 'Three']) await student(i, classId, { name, free: true });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      parsed(await i.owner.api.post(LIVE, body(classId)));
      zoom.reset();
      t.jobs.jobs.length = 0;
      await Promise.all([sync(i), sync(i), sync(i, 'all')]);
      expect(zoom.callsTo('createMeeting')).toHaveLength(1);
      expect(zoom.callsTo('addRegistrant')).toHaveLength(3);
      expect(await registrants(i)).toHaveLength(3);
    });

    it('stores links sealed, never in a readable form', async () => {
      const { i, classId, user } = await setup();
      await pay(i, user, classId);
      await t.jobs.drain();
      const res = await withTenant(db, i.tenant.id, (tx) =>
        tx.execute<{ link: Buffer }>(
          sql`select link_ciphertext as link from live_registrants where student_id = ${user.id}`,
        ),
      );
      expect(res.rows[0]!.link.toString('latin1')).not.toContain('meeting.mock');
    });
  });

  describe('when Zoom does not cooperate', () => {
    const setup = async () => {
      const i = await institute();
      const classId = await klass(i);
      for (const name of ['One', 'Two']) await student(i, classId, { name, free: true });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      zoom.reset();
      return { i, classId };
    };
    const post = async (i: Institute, classId: string) =>
      parsed(await i.owner.api.post(LIVE, body(classId)));

    it.each(['unavailable', 'rate_limited'] as const)(
      'tries again when Zoom is %s',
      async (reason) => {
        const { i, classId } = await setup();
        fail(reason, 2);
        const live = await post(i, classId);
        await t.jobs.drain();
        expect(await liveRow(i, live.id)).toMatchObject({ meeting_state: 'ready' });
        expect(await registrants(i)).toHaveLength(2);
        expect(zoom.callsTo('createMeeting')).toHaveLength(3);
      },
    );

    it('still saves the class when Zoom stays down, and the sweep makes it up', async () => {
      const { i, classId } = await setup();
      fail('unavailable', 5);
      const live = await post(i, classId);
      await t.jobs.drain();
      expect(await liveRow(i, live.id)).toMatchObject({ meeting_state: 'pending' });
      zoom.reset();
      await sync(i);
      expect(await liveRow(i, live.id)).toMatchObject({ meeting_state: 'ready' });
    });

    it('marks a refused meeting as failed and keeps trying', async () => {
      const { i, classId } = await setup();
      fail('refused');
      const live = await post(i, classId);
      await t.jobs.drain();
      expect(parsed(await i.owner.api.get(`${LIVE}/${live.id}`)).meeting).toBe('failed');
      await sync(i);
      expect(parsed(await i.owner.api.get(`${LIVE}/${live.id}`)).meeting).toBe('ready');
    });

    it('registers the others when one student is refused', async () => {
      const { i, classId } = await setup();
      const live = await post(i, classId);
      await t.app.get(LiveSyncService).session(i.tenant.id, (await liveRow(i, live.id)).id, {
        studentId: NIL,
      });
      fail('refused');
      await sync(i);
      expect(await registrants(i)).toHaveLength(1);
      await sync(i);
      expect(await registrants(i)).toHaveLength(2);
    });

    it('makes the meeting again when it was deleted inside Zoom', async () => {
      const { i, classId } = await setup();
      const live = await post(i, classId);
      await t.jobs.drain();
      const old = (await liveRow(i, live.id)).meeting_id!;
      zoom.meetings.delete(old);
      await t.app.get(LiveService).update(i.tenant.id, sessionOf(i), live.id, {
        durationMinutes: 100,
      });
      await t.jobs.drain();
      const row = await liveRow(i, live.id);
      expect(row.meeting_id).not.toBe(old);
      expect((await meetingOf(i, live.id))!.registrants.size).toBe(2);
    });

    it('gives a stored link while Zoom is down, and 503 to somebody without one', async () => {
      const { i, classId } = await setup();
      const live = await post(i, classId);
      await t.jobs.drain();
      const late = await student(i, classId, { name: 'Late', free: true });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      const [first] = await registrants(i);
      const users = await db.execute<{ id: string; phone: string }>(
        sql`select id, phone from tenant_users where id = ${first!.student_id}`,
      );
      const learner = await signedIn(i, { ...users.rows[0]!, email: null });
      const lateApi = await signedIn(i, late);
      t.clock.set(new Date(START.getTime() + 20 * MINUTE));
      t.jobs.jobs.length = 0;
      await db.execute(
        sql`update zoom_connections set status = 'needs_reconnect' where tenant_id = ${i.tenant.id}`,
      );
      expect((await join(learner, live.id)).state).toBe('ready');
      expectProblem(
        await lateApi.post(`${MINE}/${live.id}/join`),
        503,
        'MEETING_PROVIDER_UNAVAILABLE',
      );
    });

    it('limits how often a student may ask', async () => {
      const { i, classId } = await setup();
      const live = await post(i, classId);
      const learner = await signedIn(i, await f.student(i.tenant));
      const statuses: number[] = [];
      for (let n = 0; n < 31; n++)
        statuses.push((await learner.post(`${MINE}/${live.id}/join`)).status);
      expect(statuses.slice(0, 30).every((s) => s === 404)).toBe(true);
      expect(statuses[30]).toBe(429);
    });
  });

  describe('host link', () => {
    it('is fetched per click, audited without the link, and refused when over or cancelled', async () => {
      const i = await institute();
      const live = await schedule(i.owner.api, await klass(i));
      const start = () => i.owner.api.post(`${LIVE}/${live.id}/start`);
      const urls: string[] = [];
      for (let n = 0; n < 2; n++) {
        const res = await start();
        expect(res.status, res.text).toBe(200);
        expect(res.headers['cache-control']).toBe('no-store');
        urls.push(startLiveResponseSchema.parse(res.body).hostUrl);
      }
      expect(urls[0]).not.toBe(urls[1]);
      for (const url of urls) links.add(url);
      expect(await f.audits(i.tenant, 'live.host_link')).toHaveLength(2);

      fail('unavailable');
      expectProblem(await start(), 503, 'MEETING_PROVIDER_UNAVAILABLE');
      parsed(await i.owner.api.post(`${LIVE}/${live.id}/cancel`, {}));
      expectProblem(await start(), 409, 'CONFLICT');
    });

    it('makes a missing meeting on the spot, but not weeks ahead', async () => {
      const i = await institute();
      const classId = await klass(i);
      const soon = parsed(await i.owner.api.post(LIVE, body(classId)));
      const far = parsed(await i.owner.api.post(LIVE, body(classId, { date: '2026-11-12' })));
      t.jobs.jobs.length = 0;
      expect((await i.owner.api.post(`${LIVE}/${soon.id}/start`)).status).toBe(200);
      expectProblem(await i.owner.api.post(`${LIVE}/${far.id}/start`), 409, 'CONFLICT');
    });

    it('is not for platform staff looking around', async () => {
      const i = await institute();
      const live = await schedule(i.owner.api, await klass(i));
      await expect(
        t.app
          .get(LiveService)
          .start(i.tenant.id, { ...sessionOf(i), impersonatedBy: 'platform-user' }, live.id),
      ).rejects.toMatchObject({ status: 403 });
    });
  });

  describe('losing the Zoom connection', () => {
    const setup = async () => {
      const i = await institute();
      const classId = await klass(i);
      await student(i, classId, { free: true });
      await feesOf(t).generateInvoices(i.tenant.id, '2026-10');
      const live = await schedule(i.owner.api, classId);
      return { i, classId, live };
    };
    const disconnect = (i: Institute, upcomingClasses: number) =>
      i.owner.api.post(`${ZOOM}/disconnect`, { upcomingClasses });

    it('counts the classes, deletes the meetings, erases Zoom data and keeps the classes', async () => {
      const { i, live } = await setup();
      const meetingId = (await liveRow(i, live.id)).meeting_id!;
      expect((await i.owner.api.get(ZOOM)).body).toMatchObject({ upcomingClasses: 1 });
      expectProblem(await disconnect(i, 0), 409, 'CONFLICT');
      expect((await disconnect(i, 1)).status).toBe(200);
      expect(zoom.meetings.has(meetingId)).toBe(false);
      expect(await liveRows(i)).toMatchObject([
        { meeting_id: null, meeting_state: 'pending', status: 'scheduled' },
      ]);
      expect(await registrants(i)).toMatchObject([
        { state: 'removed', has_link: false, alias: null, registrant_id: null },
      ]);
      expect(parsed(await i.owner.api.get(`${LIVE}/${live.id}`)).meeting).toBe('not_connected');

      // Connected again: the meeting and registration come back by themselves.
      await connect(i.owner.api);
      await t.jobs.drain();
      expect(await liveRow(i, live.id)).toMatchObject({ meeting_state: 'ready' });
      expect(await registrants(i)).toMatchObject([{ state: 'registered' }]);
    });

    it('disconnects although Zoom does not answer', async () => {
      const { i } = await setup();
      fail('unavailable', 3);
      expect((await disconnect(i, 1)).status).toBe(200);
      expect(await registrants(i)).toMatchObject([{ has_link: false }]);
    });

    it('erases the same way when the owner removes the app inside Zoom', async () => {
      const { i } = await setup();
      const res = await db.execute<{ zoom_user_id: string }>(
        sql`select zoom_user_id from zoom_connections where tenant_id = ${i.tenant.id}`,
      );
      const { ZoomConnectionService } =
        await import('../../src/modules/zoom/zoom-connection.service');
      zoom.reset();
      await t.app.get(ZoomConnectionService).deauthorize({
        type: 'deauthorized',
        userId: res.rows[0]!.zoom_user_id,
        accountId: 'x',
        at: t.clock.now(),
      });
      expect(await registrants(i)).toMatchObject([{ state: 'removed', has_link: false }]);
      expect(await liveRows(i)).toMatchObject([{ meeting_id: null }]);
      expect(zoom.calls).toEqual([]);
    });
  });

  it('sweeps every institute with a connection from one tick', async () => {
    const i = await institute();
    parsed(await i.owner.api.post(LIVE, body(await klass(i))));
    t.jobs.jobs.length = 0;
    await t.app.get(LiveJobRunner).run({ kind: 'sweep_tick', tenantId: NIL }, t.jobs);
    expect(t.jobs.of('live').map((j) => j.payload.tenantId)).toContain(i.tenant.id);
    await t.jobs.drain();
    expect((await liveRows(i))[0]).toMatchObject({ meeting_state: 'ready' });
  });

  it('never wrote a link into a log, an audit row or a job', async () => {
    expect(links.size).toBeGreaterThan(3);
    const audit = (await Promise.all(institutes.map((tenant) => f.audits(tenant)))).flat();
    expect(audit.map((a) => a.action)).toContain('live.host_link');
    const everything = [
      t.logs.text,
      JSON.stringify(audit),
      JSON.stringify(t.jobs.jobs.map((j) => [j.jobId, j.payload, j.error?.message])),
    ].join('\n');
    for (const link of links) expect(everything).not.toContain(link);
    expect(everything).not.toMatch(/meeting\.mock\.invalid\/[ws]\/|zak=|\?tk=/);
  });

  const sessionOf = (i: Institute) => ({
    sessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
    userId: i.owner.user.id,
    tenantId: i.tenant.id,
    kind: 'staff' as const,
    roles: ['owner' as const],
  });
});
