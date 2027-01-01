import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  completeZoomConnectSchema,
  disconnectZoomSchema,
  startZoomConnectResponseSchema,
  zoomConnectionSchema,
} from './zoom';

const STATE = 'A'.repeat(43);

describe('completeZoomConnectSchema (LIV-01)', () => {
  it('takes the state and the code, and no other institute or address', () => {
    const body = { state: STATE, code: 'obBEe8ewaL_KdYKjnimT4KPd8KKdQt9FQ' };
    expect(completeZoomConnectSchema.parse(body)).toEqual(body);
    for (const bad of [
      { state: 'A'.repeat(42) },
      { state: `${'A'.repeat(42)}!` },
      { code: '' },
      { code: 'a b' },
      { code: 'a\r\nX: y' },
      { code: 'a'.repeat(2049) },
      { tenantId: '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b' },
      { redirectUri: 'https://evil.example' },
    ])
      expect(
        completeZoomConnectSchema.safeParse({ ...body, ...bad }).success,
        JSON.stringify(bad),
      ).toBe(false);
  });
});

describe('zoomConnectionSchema (SET-04)', () => {
  const connected = {
    state: 'connected',
    email: 'teacher@example.lk',
    capacity: 100,
    connectedAt: '2026-10-03T10:00:00Z',
    upcomingClasses: 3,
  };

  it('has no account details while nothing is connected', () => {
    const none = { state: 'not_connected', available: true };
    expect(zoomConnectionSchema.parse({ ...connected, ...none })).toEqual(none);
  });

  it('drops a secret that is passed in by mistake, and has no field for one', () => {
    for (const state of ['connected', 'needs_reconnect'] as const)
      expect(
        zoomConnectionSchema.parse({ ...connected, state, accessToken: 'x', refreshToken: 'y' }),
      ).toEqual({ ...connected, state });
    expect(JSON.stringify(z.toJSONSchema(zoomConnectionSchema))).not.toMatch(/token|secret|code"/i);
  });

  it('sends the browser to https only', () => {
    for (const authorizeUrl of ['http://zoom.us/oauth/authorize', 'javascript:alert(1)'])
      expect(startZoomConnectResponseSchema.safeParse({ authorizeUrl }).success).toBe(false);
  });
});

describe('disconnectZoomSchema (LIV-09)', () => {
  it('needs the number of classes the owner was warned about', () => {
    expect(disconnectZoomSchema.safeParse({ upcomingClasses: 0 }).success).toBe(true);
    for (const bad of [{}, { upcomingClasses: -1 }, { upcomingClasses: 1, force: true }])
      expect(disconnectZoomSchema.safeParse(bad).success).toBe(false);
  });
});
