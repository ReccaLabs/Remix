import { describe, expect, it } from 'vitest';
import { ManualClock } from '../../common/time/clock';
import { loadConfig } from '../../config/config';
import { MockMeetingProvider } from './meeting.mock';
import { meetingBinding, UnconfiguredMeetingProvider, zoomAvailable } from './meeting.module';
import { MeetingProviderError } from './meeting.provider';
import { ZoomProvider } from './zoom.provider';
import { zoomWebhookSignature } from './zoom-webhook';

const APP = {
  clientId: 'client-id-1234',
  clientSecret: 'client-secret-0123456789',
  webhookSecretToken: 'webhook-secret-0123456789',
};
const REDIRECT = 'https://admin.remix.lk/api/v1/integrations/zoom/callback';
const NOW = Date.parse('2026-10-15T04:30:00Z');

interface Seen {
  url: string;
  init: RequestInit;
}

/** A provider whose `fetch` answers from a list, in order. */
function provider(...answers: (Response | Error)[]) {
  const seen: Seen[] = [];
  const zoom = new ZoomProvider(APP, REDIRECT, () => NOW, (url, init) => {
    seen.push({ url: url as string, init: init! });
    const next = answers.shift();
    if (!next) throw new Error('unexpected request');
    return next instanceof Error ? Promise.reject(next) : Promise.resolve(next);
  });
  return { zoom, seen };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const TOKENS = { access_token: 'AT-1', refresh_token: 'RT-1', expires_in: 3599, scope: 'x' };
const USER = { id: 'u1', account_id: 'a1', email: 't@example.lk', type: 2, extra: 1 };
const body = (s: Seen) => Object.fromEntries(new URLSearchParams(s.init.body as string));

describe('ZoomProvider (ADR 0011 §1–2)', () => {
  it('sends the owner to Zoom with the fixed redirect address', () => {
    const url = new URL(provider().zoom.authorizeUrl({ state: 'S' }));
    expect(url.origin + url.pathname).toBe('https://zoom.us/oauth/authorize');
    expect(Object.fromEntries(url.searchParams)).toEqual({
      response_type: 'code',
      client_id: APP.clientId,
      redirect_uri: REDIRECT,
      state: 'S',
    });
    expect(url.href).not.toContain(APP.clientSecret);
  });

  it('puts the code and refresh token in the form body, never in a URL', async () => {
    const { zoom, seen } = provider(json(TOKENS), json(TOKENS));
    expect(await zoom.exchangeCode({ code: 'CODE' })).toEqual({
      accessToken: 'AT-1',
      refreshToken: 'RT-1',
      expiresAt: new Date(NOW + 3_599_000),
    });
    await zoom.refresh({ refreshToken: 'RT-1' });
    expect(seen.map((s) => s.url)).toEqual(Array(2).fill('https://zoom.us/oauth/token'));
    expect(body(seen[0]!)).toEqual({
      grant_type: 'authorization_code',
      code: 'CODE',
      redirect_uri: REDIRECT,
    });
    expect(body(seen[1]!)).toEqual({ grant_type: 'refresh_token', refresh_token: 'RT-1' });
    const basic = Buffer.from(`${APP.clientId}:${APP.clientSecret}`).toString('base64');
    expect(seen[0]!.init).toMatchObject({
      redirect: 'error',
      headers: { authorization: `Basic ${basic}` },
    });
    expect(seen[0]!.init.signal).toBeInstanceOf(AbortSignal);
  });

  it('says reconnect only for a dead grant, not for our own mistakes', async () => {
    for (const [answer, reason] of [
      [json({ error: 'invalid_grant', reason: 'SECRET' }, 400), 'reconnect'],
      [json({ error: 'invalid_client' }, 401), 'refused'],
      [json({ error: 'invalid_request' }, 400), 'refused'],
      [json({}, 429), 'rate_limited'],
      [json({}, 502), 'unavailable'],
      [new Response('<html>', { status: 200 }), 'unavailable'],
      [new Error('socket RT-1'), 'unavailable'],
    ] as const) {
      const error = await provider(answer)
        .zoom.refresh({ refreshToken: 'RT-1' })
        .catch((e: unknown) => e);
      expect(error).toBeInstanceOf(MeetingProviderError);
      expect((error as MeetingProviderError).reason).toBe(reason);
      // Nothing of the request or of Zoom's answer travels with the error.
      expect(JSON.stringify(error, Object.getOwnPropertyNames(error))).not.toMatch(/RT-1|SECRET/);
      expect((error as Error).cause).toBeUndefined();
    }
    const exchange = provider(json({ error: 'invalid_grant' }, 400)).zoom.exchangeCode({
      code: 'used',
    });
    await expect(exchange).rejects.toMatchObject({ reason: 'refused' });
  });

  it('revokes with the token in the body, and accepts a token that is already dead', async () => {
    const { zoom, seen } = provider(json({}), json({}, 400), json({}, 500));
    await zoom.revoke({ accessToken: 'AT-1' });
    await zoom.revoke({ accessToken: 'AT-1' });
    await expect(zoom.revoke({ accessToken: 'AT-1' })).rejects.toMatchObject({
      reason: 'unavailable',
    });
    expect(seen[0]!.url).toBe('https://zoom.us/oauth/revoke');
    expect(body(seen[0]!)).toEqual({ token: 'AT-1' });
  });

  it('reads the user and the seats, with the token in the header', async () => {
    for (const [feature, capacity] of [
      [{ meeting_capacity: 100, large_meeting: false, large_meeting_capacity: 500 }, 100],
      [{ meeting_capacity: 100, large_meeting: true, large_meeting_capacity: 500 }, 500],
      [{}, null],
    ] as const) {
      const { zoom, seen } = provider(json(USER), json({ feature }));
      expect(await zoom.getAccount({ accessToken: 'AT-1' })).toEqual({
        userId: 'u1',
        accountId: 'a1',
        email: 't@example.lk',
        licensed: true,
        capacity,
      });
      expect(seen.map((s) => s.url)).toEqual([
        'https://api.zoom.us/v2/users/me',
        'https://api.zoom.us/v2/users/me/settings',
      ]);
      expect(seen[0]!.init.headers).toEqual({ authorization: 'Bearer AT-1' });
    }
  });

  it('knows a free user, and connects without a seat figure', async () => {
    const { zoom } = provider(json({ ...USER, type: 1 }), json({}, 500));
    expect(await zoom.getAccount({ accessToken: 'AT-1' })).toMatchObject({
      licensed: false,
      capacity: null,
    });
    await expect(provider(json({}, 401)).zoom.getAccount({ accessToken: 'x' })).rejects.toMatchObject(
      { reason: 'reconnect' },
    );
    await expect(provider(json({ id: 'u1' })).zoom.getAccount({ accessToken: 'x' })).rejects
      .toMatchObject({ reason: 'unavailable' });
  });

  it('checks webhooks with the app’s secret token', () => {
    const rawBody = Buffer.from(JSON.stringify({ event: 'x', payload: {} }));
    const timestamp = String(NOW / 1000);
    const headers = (secret: string) => ({
      'x-zm-request-timestamp': timestamp,
      'x-zm-signature': zoomWebhookSignature(rawBody, timestamp, secret),
    });
    const { zoom } = provider();
    expect(zoom.readWebhook({ rawBody, headers: headers(APP.webhookSecretToken) }).kind).toBe(
      'ignored',
    );
    expect(zoom.readWebhook({ rawBody, headers: headers('mock-webhook-secret-token') }).kind).toBe(
      'invalid',
    );
  });
});

describe('Zoom configuration', () => {
  const KEY = Buffer.alloc(32, 1).toString('base64');
  const app = {
    ZOOM_CLIENT_ID: APP.clientId,
    ZOOM_CLIENT_SECRET: APP.clientSecret,
    ZOOM_WEBHOOK_SECRET_TOKEN: APP.webhookSecretToken,
    ZOOM_REDIRECT_URL: REDIRECT,
  };
  const production = {
    NODE_ENV: 'production',
    INTEGRATIONS_KEY: KEY,
    COOKIE_SECURE: 'true',
    TRUST_PROXY: '10.0.0.1',
    VALKEY_URL: 'redis://valkey:6379',
    TENANT_BASE_DOMAINS: 'remix.lk',
    PLATFORM_HOSTS: 'admin.remix.lk',
  };
  const load = (env: Record<string, string>) => loadConfig(env);
  const clock = new ManualClock(new Date(NOW));

  it('uses Zoom when configured, the mock only outside production', () => {
    const real = load({ ...production, ...app });
    expect(meetingBinding(real, clock)).toBeInstanceOf(ZoomProvider);
    expect(zoomAvailable(real)).toBe(true);

    const none = load(production);
    expect(meetingBinding(none, clock)).toBeInstanceOf(UnconfiguredMeetingProvider);
    expect(zoomAvailable(none)).toBe(false);

    const dev = load({ INTEGRATIONS_KEY: KEY });
    expect(meetingBinding(dev, clock)).toBeInstanceOf(MockMeetingProvider);
    expect(zoomAvailable(dev)).toBe(true);
    // Nothing to seal the tokens with, nothing to connect.
    expect(zoomAvailable(load({}))).toBe(false);
  });

  it('needs all of the app settings and a redirect on a platform host', () => {
    expect(() => load({ ZOOM_CLIENT_ID: APP.clientId })).toThrow(/ZOOM_CLIENT_SECRET/);
    expect(() => load({ ...production, ...app, ZOOM_REDIRECT_URL: '' })).toThrow(
      /ZOOM_REDIRECT_URL/,
    );
    for (const url of [
      'https://kamal.remix.lk/api/v1/integrations/zoom/callback',
      'https://admin.remix.lk/somewhere-else',
      `${REDIRECT}?a=1`,
      'http://admin.remix.lk/api/v1/integrations/zoom/callback',
    ])
      expect(() => load({ ...production, ...app, ZOOM_REDIRECT_URL: url }), url).toThrow(
        /ZOOM_REDIRECT_URL/,
      );
  });

  it('never puts a value into the error', () => {
    const error = () => load({ ZOOM_CLIENT_SECRET: APP.clientSecret });
    expect(error).toThrow();
    try {
      error();
    } catch (e) {
      expect((e as Error).message).not.toContain(APP.clientSecret);
    }
  });
});
