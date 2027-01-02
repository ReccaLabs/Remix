import request from 'supertest';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { withTenant, type Db } from '@remix/db';
import {
  startZoomConnectResponseSchema,
  zoomConnectionSchema,
  type StaffRole,
  type ZoomConnection,
} from '@remix/types/api';
import type { MockMeetingProvider } from '../../src/integrations/meeting/meeting.mock';
import { MOCK_MEETING_WEBHOOK_SECRET } from '../../src/integrations/meeting/meeting.mock';
import {
  MEETING_PROVIDER,
  MeetingProviderError,
  type MeetingTokens,
} from '../../src/integrations/meeting/meeting.provider';
import { zoomWebhookSignature } from '../../src/integrations/meeting/zoom-webhook';
import type { JobProducer } from '../../src/jobs/job-producer';
import { DB } from '../../src/modules/db/db.module';
import { ZoomConnectionService } from '../../src/modules/zoom/zoom-connection.service';
import { ZoomJobRunner } from '../../src/modules/zoom/zoom-jobs';
import { ZoomTokenService } from '../../src/modules/zoom/zoom-tokens.service';
import { expectProblem } from '../fixtures/problem';
import {
  createDbTestApp,
  Factory,
  ownerDb,
  type DbTestApp,
  type TenantFixture,
  type UserFixture,
} from './support/db-app';
import { api, signInStaff, signInStudent, staffByRole, type Api } from './support/people';

const BASE = '/api/v1/admin/settings/zoom';
const CONNECT = `${BASE}/connect`;
const COMPLETE = `${BASE}/complete`;
const DISCONNECT = `${BASE}/disconnect`;
const CALLBACK = '/api/v1/integrations/zoom/callback';
const WEBHOOK = '/api/v1/webhooks/zoom';
const PLATFORM = 'admin.remix.lk';
const CODE = 'zoom-code-7Hq2';
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;

describe('Zoom connection LIV-01/09 SET-04, real Postgres RLS', () => {
  let t: DbTestApp;
  let db: Db;
  let f: Factory;
  let zoom: MockMeetingProvider;
  let tenant: TenantFixture;
  let other: TenantFixture;
  let staff: Record<StaffRole, { user: UserFixture; api: Api }>;
  let otherOwner: { user: UserFixture; api: Api };
  let serial = 0;
  /** Every state and token seen, to search the logs and audit rows for. */
  const secrets = new Set<string>([CODE]);

  const parsed = (res: { status: number; text: string; body: unknown }): ZoomConnection => {
    expect(res.status, res.text).toBe(200);
    return zoomConnectionSchema.parse(res.body);
  };
  const state = async (who: Api = staff.owner.api) => {
    const res = await who.post(CONNECT);
    expect(res.status, res.text).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    const url = new URL(startZoomConnectResponseSchema.parse(res.body).authorizeUrl);
    const value = url.searchParams.get('state')!;
    secrets.add(value);
    return value;
  };
  const complete = (value: string, who: Api = staff.owner.api) =>
    who.post(COMPLETE, { state: value, code: CODE });
  const connect = async (who: Api = staff.owner.api) => parsed(await complete(await state(who), who));
  const read = async (who: Api = staff.owner.api) => parsed(await who.get(BASE));
  const disconnect = (who: Api = staff.owner.api, upcomingClasses = 0) =>
    who.post(DISCONNECT, { upcomingClasses });
  /** A Zoom user nobody has connected yet. */
  const newUser = () => {
    serial += 1;
    zoom.account = {
      userId: `zoom-user-${serial}`,
      accountId: `zoom-account-${serial}`,
      email: `teacher${serial}@example.invalid`,
      licensed: true,
      capacity: 100,
    };
    return zoom.account;
  };
  const stored = (tn: TenantFixture = tenant) =>
    withTenant(db, tn.id, async (tx) => {
      const connections = await tx.execute<Record<string, string | null>>(
        // `zoom_connections` is not forced: the owner role sees every institute's rows.
        sql`select id, status, zoom_user_id, account_id, email, capacity from zoom_connections
          where tenant_id = ${tn.id} order by id`,
      );
      const secret = await tx.execute<{ secret_ciphertext: Buffer | null; config: object }>(
        sql`select secret_ciphertext, config from tenant_integrations where kind = 'zoom'`,
      );
      return { connections: connections.rows, secret: secret.rows[0] };
    });
  const tokens = () => t.app.get(ZoomTokenService);
  const calls = (method: 'refresh' | 'revoke' | 'exchangeCode') => zoom.callsTo(method).length;

  /** A request signed like Zoom signs it. */
  const webhook = (
    body: object,
    options: { at?: number; secret?: string; type?: string; body?: string } = {},
  ) => {
    const text = options.body ?? JSON.stringify(body);
    const timestamp = String(Math.floor((options.at ?? t.clock.now().getTime()) / 1000));
    return request(t.server)
      .post(WEBHOOK)
      .set('Host', 'anything.example')
      .set('Content-Type', options.type ?? 'application/json')
      .set('x-zm-request-timestamp', timestamp)
      .set(
        'x-zm-signature',
        zoomWebhookSignature(
          Buffer.from(JSON.stringify(body)),
          timestamp,
          options.secret ?? MOCK_MEETING_WEBHOOK_SECRET,
        ),
      )
      .send(text);
  };
  const deauthorized = (userId: string, at = t.clock.now()) => ({
    event: 'app_deauthorized',
    payload: { user_id: userId, account_id: 'any', deauthorization_time: at.toISOString() },
  });
  const callback = (query: string, host = PLATFORM) =>
    api(t, host).get(`${CALLBACK}?${query}`);

  beforeAll(async () => {
    t = await createDbTestApp({ INTEGRATIONS_KEY: Buffer.alloc(32, 7).toString('base64') });
    db = ownerDb();
    f = new Factory(db);
    zoom = t.app.get<MockMeetingProvider>(MEETING_PROVIDER);
    tenant = await f.tenant();
    other = await f.tenant();
    staff = await staffByRole(t, f, tenant);
    otherOwner = (await staffByRole(t, f, other, ['owner'])).owner;
  });
  afterAll(async () => {
    await t.close();
    await db.$client.end();
  });
  beforeEach(async () => {
    for (const who of [staff.owner, otherOwner]) expect((await disconnect(who.api)).status).toBe(200);
    newUser();
    // A new rate-limit window for each test.
    t.clock.advance(HOUR + 1000);
  });

  describe('who may (settings.manage)', () => {
    const attempts = (who: Api) => [
      who.get(BASE),
      who.post(CONNECT),
      who.post(COMPLETE, { state: 'A'.repeat(43), code: CODE }),
      who.post(DISCONNECT, { upcomingClasses: 0 }),
    ];

    it.each(['admin', 'teacher', 'cashier', 'gatekeeper'] as const)('refuses a %s', async (role) => {
      for (const res of await Promise.all(attempts(staff[role].api)))
        expectProblem(res, 403, 'FORBIDDEN');
    });

    it('refuses a student and an anonymous visitor', async () => {
      const student = await f.student(tenant);
      const who = api(t, tenant.host, await signInStudent(t, tenant, student));
      for (const res of await Promise.all(attempts(who))) expectProblem(res, 403, 'FORBIDDEN');
      for (const res of await Promise.all(attempts(api(t, tenant.host))))
        expectProblem(res, 401, 'UNAUTHENTICATED');
    });

    it('refuses the session of one institute on another', async () => {
      const cookie = await signInStaff(t, tenant, staff.owner.user);
      for (const res of await Promise.all(attempts(api(t, other.host, cookie))))
        expect(res.status).toBe(401);
    });

    it('refuses platform staff who are looking around as the owner', async () => {
      const service = t.app.get(ZoomConnectionService);
      const session = {
        sessionId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b',
        userId: staff.owner.user.id,
        tenantId: tenant.id,
        kind: 'staff' as const,
        roles: ['owner' as const],
        impersonatedBy: 'platform-user',
      };
      await expect(service.start(tenant.id, session, tenant.host)).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.disconnect(tenant.id, session, 0)).rejects.toMatchObject({
        status: 403,
      });
    });

    it('takes no unknown fields', async () => {
      const value = await state();
      for (const body of [
        { state: value, code: CODE, tenantId: other.id },
        { state: value, code: CODE, redirectUri: 'https://evil.example' },
      ])
        expectProblem(await staff.owner.api.post(COMPLETE, body), 400, 'VALIDATION_FAILED');
    });
  });

  describe('connecting (LIV-01)', () => {
    it('saves the account with sealed tokens and shows no secret', async () => {
      expect(await read()).toEqual({ state: 'not_connected', available: true });
      const account = zoom.account;
      const connected = await connect();
      expect(connected).toEqual({
        state: 'connected',
        email: account.email,
        capacity: 100,
        connectedAt: t.clock.now().toISOString(),
        upcomingClasses: 0,
      });
      expect(await read()).toEqual(connected);
      const { connections, secret } = await stored();
      expect(connections.at(-1)).toMatchObject({ status: 'connected', zoom_user_id: account.userId });
      expect(secret!.config).toEqual({});
      expect(secret!.secret_ciphertext!.toString('utf8')).not.toContain('mock-');
      expect(await read(otherOwner.api)).toEqual({ state: 'not_connected', available: true });
    });

    it('refuses a second connect while connected', async () => {
      await connect();
      expectProblem(await staff.owner.api.post(CONNECT), 409, 'CONFLICT');
    });

    it('uses a state once, also when two arrive at once', async () => {
      const value = await state();
      const before = calls('exchangeCode');
      const results = await Promise.all([complete(value), complete(value)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 400]);
      expectProblem(await complete(value), 400, 'VALIDATION_FAILED');
      expect(calls('exchangeCode')).toBe(before + 1);
    });

    it('refuses an expired state', async () => {
      const value = await state();
      t.clock.advance(10 * 60 * 1000);
      const problem = expectProblem(await complete(value), 400, 'VALIDATION_FAILED');
      expect(problem.errors?.[0]?.path).toBe('state');
      expect((await read()).state).toBe('not_connected');
    });

    it('refuses the state of another institute, another owner and another session', async () => {
      const value = await state();
      const before = calls('exchangeCode');
      expectProblem(await complete(value, otherOwner.api), 400, 'VALIDATION_FAILED');
      const second = await f.staff(tenant, ['owner'], { name: 'second owner' });
      const secondApi = api(t, tenant.host, await signInStaff(t, tenant, second));
      expectProblem(await complete(value, secondApi), 400, 'VALIDATION_FAILED');
      const sameOwner = api(t, tenant.host, await signInStaff(t, tenant, staff.owner.user));
      expectProblem(await complete(value, sameOwner), 400, 'VALIDATION_FAILED');
      expect(calls('exchangeCode')).toBe(before);
      // None of that used it up.
      expect((await complete(value)).status).toBe(200);
    });

    it('refuses a free account and saves nothing', async () => {
      zoom.account = { ...zoom.account, licensed: false };
      const before = calls('revoke');
      const problem = expectProblem(await complete(await state()), 400, 'VALIDATION_FAILED');
      expect(problem.errors?.[0]?.path).toBe('account');
      expect(calls('revoke')).toBe(before + 1);
      expect((await stored()).secret!.secret_ciphertext).toBeNull();
      expect((await read()).state).toBe('not_connected');
    });

    it('answers 409 to a second institute and leaves the first one alone', async () => {
      await connect();
      const revokes = calls('revoke');
      expectProblem(await complete(await state(otherOwner.api), otherOwner.api), 409, 'CONFLICT');
      expect(calls('revoke')).toBe(revokes);
      expect((await read()).state).toBe('connected');
      expect((await read(otherOwner.api)).state).toBe('not_connected');
    });

    it('lets only one of two institutes that finish together have the Zoom user', async () => {
      const [a, b] = [await state(), await state(otherOwner.api)];
      const results = await Promise.all([complete(a), complete(b, otherOwner.api)]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      const states = [(await read()).state, (await read(otherOwner.api)).state].sort();
      expect(states).toEqual(['connected', 'not_connected']);
    });

    it('says 503 or 400 when Zoom fails, without saying why', async () => {
      for (const [reason, status, code] of [
        ['unavailable', 503, 'MEETING_PROVIDER_UNAVAILABLE'],
        ['rate_limited', 503, 'MEETING_PROVIDER_UNAVAILABLE'],
        ['refused', 400, 'VALIDATION_FAILED'],
      ] as const) {
        const spy = vi
          .spyOn(zoom, 'exchangeCode')
          .mockRejectedValueOnce(new MeetingProviderError('exchangeCode', reason));
        expectProblem(await complete(await state()), status, code);
        spy.mockRestore();
      }
      expect((await read()).state).toBe('not_connected');
    });
  });

  describe('the callback address', () => {
    it('sends the browser to the institute with code and state in the fragment', async () => {
      const value = await state();
      const res = await callback(`code=${CODE}&state=${value}`);
      expect(res.status).toBe(302);
      expect(res.headers.location).toBe(
        `http://${tenant.host}:3001/admin/settings/integrations#state=${value}&code=${CODE}`,
      );
      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.headers['referrer-policy']).toBe('no-referrer');
      // It decided nothing: the state still works.
      expect((await complete(value)).status).toBe(200);
    });

    it('says only that there is no code when the owner cancelled', async () => {
      const value = await state();
      const res = await callback(`error=access_denied&state=${value}`);
      expect(res.headers.location).toBe(
        `http://${tenant.host}:3001/admin/settings/integrations#refused=1`,
      );
    });

    it('sends an unknown or malformed state to a plain page', async () => {
      for (const query of [
        '',
        `code=${CODE}`,
        `code=${CODE}&state=${'z'.repeat(43)}`,
        `code=${CODE}&state=https://evil.example`,
        `code=${CODE}&state=${'z'.repeat(43)}&state=${'y'.repeat(43)}`,
      ]) {
        const res = await callback(query);
        expect([res.status, res.headers.location], query).toEqual([302, '/zoom']);
      }
    });

    it('does not exist on an institute address', async () => {
      expect((await callback(`state=${'z'.repeat(43)}`, tenant.host)).status).toBe(404);
    });
  });

  describe('tokens', () => {
    beforeEach(async () => {
      await connect();
    });

    it('are renewed once when two ask at the same time', async () => {
      const first = await tokens().access(tenant.id);
      t.clock.advance(HOUR);
      const original = zoom.refresh.bind(zoom);
      const spy = vi.spyOn(zoom, 'refresh').mockImplementation(async (input) => {
        await new Promise((resolve) => setTimeout(resolve, 100));
        return original(input);
      });
      const [a, b] = await Promise.all([tokens().access(tenant.id), tokens().access(tenant.id)]);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(a).toEqual(b);
      expect(a).not.toEqual(first);
      expect(a.kind).toBe('ok');
      spy.mockRestore();
    });

    it('become "reconnect" when Zoom no longer accepts them', async () => {
      t.clock.advance(HOUR);
      const spy = vi
        .spyOn(zoom, 'refresh')
        .mockRejectedValueOnce(new MeetingProviderError('refresh', 'reconnect'));
      expect(await tokens().access(tenant.id)).toEqual({ kind: 'reconnect' });
      // Kept: the next call does not ask again.
      expect(await tokens().access(tenant.id)).toEqual({ kind: 'reconnect' });
      expect(spy).toHaveBeenCalledTimes(1);
      spy.mockRestore();
      expect((await read()).state).toBe('needs_reconnect');
      expect(await f.audits(tenant, 'settings.zoom_needs_reconnect')).not.toHaveLength(0);
    });

    it('stay as they are when Zoom is only down', async () => {
      t.clock.advance(HOUR);
      const spy = vi
        .spyOn(zoom, 'refresh')
        .mockRejectedValueOnce(new MeetingProviderError('refresh', 'unavailable'));
      await expect(tokens().access(tenant.id)).rejects.toMatchObject({ reason: 'unavailable' });
      spy.mockRestore();
      expect((await read()).state).toBe('connected');
      expect((await tokens().access(tenant.id)).kind).toBe('ok');
    });

    it('can be connected again with the same user, keeping the connection id', async () => {
      const id = (await stored()).connections.at(-1)!.id;
      t.clock.advance(HOUR);
      const spy = vi
        .spyOn(zoom, 'refresh')
        .mockRejectedValueOnce(new MeetingProviderError('refresh', 'reconnect'));
      await tokens().access(tenant.id);
      spy.mockRestore();
      expect((await connect()).state).toBe('connected');
      expect((await stored()).connections.at(-1)!.id).toBe(id);

      // Another Zoom user replaces it, and the old one is erased.
      t.clock.advance(HOUR);
      vi.spyOn(zoom, 'refresh').mockRejectedValueOnce(
        new MeetingProviderError('refresh', 'reconnect'),
      );
      await tokens().access(tenant.id);
      vi.restoreAllMocks();
      const next = newUser();
      expect((await connect()).state).toBe('connected');
      const { connections } = await stored();
      expect(connections.find((c) => c.id === id)).toMatchObject({
        status: 'disconnected',
        zoom_user_id: null,
        email: null,
      });
      expect(connections.at(-1)).toMatchObject({ zoom_user_id: next.userId });
    });

    it('cannot be moved into another connection or institute', async () => {
      const copy = (await stored()).secret!;
      await disconnect();
      newUser();
      await connect();
      await withTenant(db, tenant.id, (tx) =>
        tx.execute(sql`update tenant_integrations set secret_ciphertext = ${copy.secret_ciphertext},
          secret_nonce = secret_nonce where kind = 'zoom'`),
      );
      await expect(tokens().access(tenant.id)).rejects.toThrow();
    });

    it('are renewed by the daily job only when they are 30 days old', async () => {
      const runner = new ZoomJobRunner(t.app.get<Db>(DB), t.clock, tokens());
      const added: unknown[] = [];
      const jobs: JobProducer = {
        add: (queue, payload) => {
          // The database is shared: other test files connect institutes of their own.
          if ([tenant.id, other.id].includes(payload.tenantId)) added.push([queue, payload]);
          return Promise.resolve({ jobId: 'j' });
        },
        hasJob: () => Promise.resolve(false),
      };
      const tick = { kind: 'refresh_tick', tenantId: '00000000-0000-0000-0000-000000000000' } as const;
      t.clock.advance(29 * DAY);
      await runner.run(tick, jobs);
      expect(added).toEqual([]);
      t.clock.advance(2 * DAY);
      await runner.run(tick, jobs);
      expect(added).toEqual([
        ['zoom', { kind: 'refresh', tenantId: tenant.id, date: expect.any(String) as string }],
      ]);
      const before = calls('refresh');
      const job = { kind: 'refresh', tenantId: tenant.id, date: '2026-11-15' } as const;
      await runner.run(job);
      await runner.run(job);
      expect(calls('refresh')).toBe(before + 1);
      // The clock is now past the sessions of the other tests.
      for (const who of ['owner', 'admin', 'teacher', 'cashier', 'gatekeeper'] as const)
        staff[who].api = api(t, tenant.host, await signInStaff(t, tenant, staff[who].user));
      otherOwner.api = api(t, other.host, await signInStaff(t, other, otherOwner.user));
    });
  });

  describe('disconnect (LIV-09)', () => {
    it('erases tokens, email and Zoom ids, and keeps the institute’s records', async () => {
      const klass = await f.klass(tenant, { name: 'Physics', feeCents: 100 });
      await withTenant(db, tenant.id, (tx) =>
        tx.execute(sql`insert into class_sessions (tenant_id, class_id, starts_at, duration_minutes, place)
          values (${tenant.id}, ${klass}, ${t.clock.now().toISOString()}, 60, 'online')`),
      );
      await connect();
      const revokes = calls('revoke');
      expect(parsed(await disconnect())).toEqual({ state: 'not_connected', available: true });
      expect(calls('revoke')).toBe(revokes + 1);
      const { connections, secret } = await stored();
      expect(secret!.secret_ciphertext).toBeNull();
      for (const row of connections)
        expect(row).toMatchObject({
          status: 'disconnected',
          zoom_user_id: null,
          account_id: null,
          email: null,
          capacity: null,
        });
      const sessions = await withTenant(db, tenant.id, (tx) =>
        tx.execute<{ n: number }>(sql`select count(*)::int as n from class_sessions`),
      );
      expect(sessions.rows[0]!.n).toBeGreaterThan(0);
      expect(await f.audits(tenant, 'settings.zoom_disconnect')).not.toHaveLength(0);
    });

    it('erases also when Zoom does not answer', async () => {
      await connect();
      t.clock.advance(HOUR);
      vi.spyOn(zoom, 'refresh').mockRejectedValueOnce(
        new MeetingProviderError('refresh', 'unavailable'),
      );
      expect(parsed(await disconnect()).state).toBe('not_connected');
      vi.restoreAllMocks();
      await connect();
      vi.spyOn(zoom, 'revoke').mockRejectedValueOnce(
        new MeetingProviderError('revoke', 'unavailable'),
      );
      expect(parsed(await disconnect()).state).toBe('not_connected');
      vi.restoreAllMocks();
      expect((await stored()).secret!.secret_ciphertext).toBeNull();
    });

    it('answers 409 when the number of classes the owner saw is not the number now', async () => {
      await connect();
      expectProblem(await disconnect(staff.owner.api, 3), 409, 'CONFLICT');
      expect((await read()).state).toBe('connected');
    });

    it('does not touch another institute', async () => {
      await connect();
      expect((await disconnect(otherOwner.api)).status).toBe(200);
      expect((await read()).state).toBe('connected');
    });
  });

  describe('webhook (ADR 0011 §8)', () => {
    it('answers Zoom’s address check', async () => {
      const res = await webhook({
        event: 'endpoint.url_validation',
        payload: { plainToken: 'plain-token-1' },
      });
      expect(res.status, res.text).toBe(200);
      expect(res.body).toEqual({
        plainToken: 'plain-token-1',
        encryptedToken: expect.stringMatching(/^[0-9a-f]{64}$/) as string,
      });
      expect(res.headers['cache-control']).toBe('no-store');
    });

    it('refuses a wrong signature, a changed body, an old copy and another content type', async () => {
      await connect();
      const event = deauthorized(zoom.account.userId);
      const now = t.clock.now().getTime();
      for (const req of [
        webhook(event, { secret: 'not-the-secret' }),
        webhook(event, { body: JSON.stringify(event).replace('any', 'anz') }),
        webhook(event, { at: now - DAY - HOUR }),
        webhook(event, { at: now + HOUR }),
        webhook(event, { type: 'text/plain' }),
        webhook({ event: 'meeting.started', payload: {} }, { at: now - 10 * 60 * 1000 }),
        request(t.server).post(WEBHOOK).set('Content-Type', 'application/json').send(event),
      ])
        expectProblem(await req, 401, 'UNAUTHENTICATED');
      expect((await read()).state).toBe('connected');
    });

    it('erases on deauthorization, once, also when repeated', async () => {
      await connect();
      const event = deauthorized(zoom.account.userId);
      const audits = (await f.audits(tenant, 'settings.zoom_deauthorized')).length;
      const revokes = calls('revoke');
      const results = await Promise.all([webhook(event), webhook(event)]);
      expect(results.map((r) => r.status)).toEqual([200, 200]);
      expect((await webhook(event)).status).toBe(200);
      expect((await read()).state).toBe('not_connected');
      expect((await stored()).secret!.secret_ciphertext).toBeNull();
      expect(calls('revoke')).toBe(revokes);
      expect(await f.audits(tenant, 'settings.zoom_deauthorized')).toHaveLength(audits + 1);
    });

    it('accepts a late retry of a deauthorization', async () => {
      await connect();
      t.clock.advance(5 * HOUR);
      const event = deauthorized(zoom.account.userId, new Date(t.clock.now().getTime() - HOUR));
      expect((await webhook(event, { at: t.clock.now().getTime() - HOUR })).status).toBe(200);
      expect((await read()).state).toBe('not_connected');
    });

    it('ignores a deauthorization that is older than the connection', async () => {
      const before = new Date(t.clock.now().getTime() - 1000);
      await connect();
      expect((await webhook(deauthorized(zoom.account.userId, before))).status).toBe(200);
      expect((await read()).state).toBe('connected');
    });

    it('changes nothing for a user, event or body it does not know', async () => {
      await connect();
      for (const body of [
        deauthorized('somebody-else'),
        { event: 'meeting.participant_joined', payload: { object: {} } },
        { event: 'something.new', payload: {} },
        { event: 'app_deauthorized', payload: { user_id: zoom.account.userId } },
      ]) {
        const res = await webhook(body);
        expect([res.status, res.body], res.text).toEqual([200, {}]);
      }
      expect((await read()).state).toBe('connected');
    });
  });

  it('leaves no state, code, token or Zoom id in logs or audit rows', async () => {
    const value = await state();
    await callback(`code=${CODE}&state=${value}`);
    await complete(value);
    const held: MeetingTokens[] = [];
    const original = zoom.refresh.bind(zoom);
    vi.spyOn(zoom, 'refresh').mockImplementation(async (input) => {
      const next = await original(input);
      held.push(next);
      return next;
    });
    t.clock.advance(HOUR);
    await tokens().access(tenant.id);
    vi.restoreAllMocks();
    await disconnect();
    const audit = await withTenant(db, tenant.id, async (tx) =>
      JSON.stringify((await tx.execute(sql`select * from audit_logs`)).rows),
    );
    expect(t.logs.text).toContain('integrations/zoom/callback');
    for (const secret of [
      ...secrets,
      ...held.flatMap((h) => [h.accessToken, h.refreshToken]),
      'mock-access',
      'mock-refresh',
      'zoom-user-',
      'zoom-account-',
      '@example.invalid',
    ]) {
      expect(t.logs.text).not.toContain(secret);
      expect(audit).not.toContain(secret);
    }
  });
});
