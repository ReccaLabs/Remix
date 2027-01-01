import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import {
  cancelLiveSchema,
  joinLiveResponseSchema,
  joinOpensAt,
  listLiveQuerySchema,
  myLiveResponseSchema,
  scheduleLiveSchema,
  startLiveResponseSchema,
  updateLiveSchema,
} from './live';
import { API, type EndpointDef } from './routes';

const ID = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';

/** Every property name in a schema, however deep. */
function fields(schema: z.ZodType): Set<string> {
  const found = new Set<string>();
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node !== 'object' || node === null) return;
    const { properties } = node as { properties?: unknown };
    if (typeof properties === 'object' && properties !== null)
      for (const name of Object.keys(properties)) found.add(name);
    Object.values(node).forEach(walk);
  };
  walk(z.toJSONSchema(schema, { io: 'output', unrepresentable: 'any' }));
  return found;
}

const endpoints: [string, EndpointDef][] = Object.entries(API);
const withField = (pattern: RegExp, among = endpoints) =>
  among
    .filter(([, def]) => def.response && [...fields(def.response)].some((f) => pattern.test(f)))
    .map(([name]) => name);

describe('links (ADR 0011 §7)', () => {
  it('a join link leaves the API in one place, a host link in one other', () => {
    expect(withField(/^join_?(url|link)$/i)).toEqual(['joinLive']);
    expect(withField(/^(host|start)_?(url|link)$/i)).toEqual(['startLive']);
  });

  it('no student endpoint but joinLive has any link, registrant, alias or meeting id to give', () => {
    const live = endpoints.filter(
      ([, def]) => def.path.startsWith('/api/v1/me/') && def.path.includes('/live'),
    );
    expect(live.map(([name]) => name)).toEqual(['myLive', 'joinLive']);
    expect(withField(/url|link|host|registrant|alias|email|meeting|passcode|token/i, live)).toEqual(
      ['joinLive'],
    );
    expect([...fields(joinLiveResponseSchema)].sort()).toEqual([
      'joinUrl',
      'retryAfterSec',
      'state',
    ]);
  });

  it('a link that slips into the list is dropped when it is parsed', () => {
    const item = {
      id: ID,
      classId: ID,
      className: 'Physics 2027',
      teacherName: null,
      place: 'online',
      hallName: null,
      startsAt: '2026-10-03T13:30:00Z',
      durationMinutes: 120,
      joinOpensAt: '2026-10-03T13:20:00Z',
      state: 'open',
      inside: 148,
      month: '2026-10-01',
      cancelReason: null,
    };
    const body = { joinName: 'Nimali Perera · BR-1042', items: [item] };
    expect(
      myLiveResponseSchema.parse({
        ...body,
        items: [{ ...item, joinUrl: 'https://zoom.us/w/1', hostUrl: 'https://zoom.us/s/1' }],
      }),
    ).toEqual(body);
  });

  it('is asked for with POST, so nothing prefetches or caches it', () => {
    expect(API.joinLive.method).toBe('POST');
    expect(API.startLive.method).toBe('POST');
  });

  it('is https or nothing', () => {
    for (const url of ['http://zoom.us/w/1', 'javascript:alert(1)', 'zoommtg://zoom.us/join', '']) {
      expect(joinLiveResponseSchema.safeParse({ state: 'ready', joinUrl: url }).success).toBe(
        false,
      );
      expect(startLiveResponseSchema.safeParse({ hostUrl: url }).success).toBe(false);
    }
    expect(joinLiveResponseSchema.safeParse({ state: 'ready' }).success).toBe(false);
    expect(
      joinLiveResponseSchema.parse({
        state: 'preparing',
        retryAfterSec: 3,
        joinUrl: 'https://x.lk',
      }),
    ).toEqual({ state: 'preparing', retryAfterSec: 3 });
  });
});

describe('joinOpensAt', () => {
  it('is 10 minutes before the start', () => {
    expect(joinOpensAt(new Date('2026-10-03T13:30:00Z')).toISOString()).toBe(
      '2026-10-03T13:20:00.000Z',
    );
  });
});

describe('scheduleLiveSchema (LIV-03)', () => {
  const body = { classId: ID, date: '2026-10-03', startTime: '19:00', durationMinutes: 120 };

  it('is one class unless it repeats', () => {
    expect(scheduleLiveSchema.parse(body)).toEqual({
      ...body,
      repeatWeekly: false,
      repeatUntil: null,
    });
    expect(
      scheduleLiveSchema.safeParse({ ...body, repeatWeekly: true, repeatUntil: '2026-12-26' })
        .success,
    ).toBe(true);
  });

  it('offers no way to invite everybody, to unlock names or to choose a Zoom meeting', () => {
    for (const extra of [
      { autoRegister: false },
      { lockNames: false },
      { studentIds: [ID] },
      { meetingId: '85512345678' },
      { joinUrl: 'https://zoom.us/j/1' },
      { tenantId: ID },
    ])
      expect(
        scheduleLiveSchema.safeParse({ ...body, ...extra }).success,
        JSON.stringify(extra),
      ).toBe(false);
  });

  it('refuses impossible dates, times and lengths', () => {
    for (const bad of [
      { date: '2026-02-30' },
      { date: '1999-12-31' },
      { startTime: '19:60' },
      { durationMinutes: 14 },
      { durationMinutes: 601 },
      { durationMinutes: 60.5 },
      { repeatUntil: '2026-12-26' },
      { repeatWeekly: true, repeatUntil: '2026-10-02' },
    ])
      expect(scheduleLiveSchema.safeParse({ ...body, ...bad }).success, JSON.stringify(bad)).toBe(
        false,
      );
  });
});

describe('changing and cancelling', () => {
  it('changes the time only, never the class', () => {
    expect(updateLiveSchema.safeParse({ startTime: '20:00' }).success).toBe(true);
    for (const bad of [{}, { date: undefined }, { classId: ID }, { startTime: '8pm' }])
      expect(updateLiveSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });

  it('cancels one date unless asked for the rest', () => {
    expect(cancelLiveSchema.parse({})).toEqual({ scope: 'this', reason: null });
    for (const bad of [{ scope: 'all' }, { reason: ' ' }, { reason: 'a\u0000b' }])
      expect(cancelLiveSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
  });
});

describe('listLiveQuerySchema', () => {
  it('shows this week first and refuses unknown filters', () => {
    expect(listLiveQuerySchema.parse({})).toEqual({ range: 'this_week', page: 1, pageSize: 25 });
    expect(listLiveQuerySchema.safeParse({ range: 'all' }).success).toBe(false);
    expect(listLiveQuerySchema.safeParse({ tenantId: ID }).success).toBe(false);
  });
});

describe('registry', () => {
  it('uses every method and path once', () => {
    const keys = endpoints.map(([, def]) => `${def.method} ${def.path}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
