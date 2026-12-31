import { describe, expect, it } from 'vitest';
import { readDeliveredBytes } from './bunny-logs';
import { BunnyVideoProvider } from './bunny.provider';
import { VideoProviderError } from './video.provider';

const A = '32d140e2-e4f4-4eec-9d53-20371e9be607';
const B = 'b0a1c2d3-e4f4-4eec-9d53-20371e9be608';
const CONFIG = { pullZoneId: '1337', accountKey: 'account-key-0123456789' };
const FROM = new Date('2026-10-14T18:30:00Z');
const hours = (n: number) => ({ from: FROM, to: new Date(FROM.getTime() + n * 3_600_000) });

const entry = (path: string, bytesSent: number) => ({ path, bytesSent, remoteIp: '163.172.53.0', statusCode: 200 });
const page = (data: object[], hasMore = false, status = 200) =>
  new Response(JSON.stringify({ data, pagination: { offset: 0, limit: 10000, returned: data.length, hasMore } }), { status });

function logs(...answers: Array<Response | Error>) {
  const sent: { url: URL; init: RequestInit }[] = [];
  const waits: number[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    sent.push({ url: new URL(url), init });
    const answer = answers.shift() ?? page([]);
    return answer instanceof Response ? Promise.resolve(answer) : Promise.reject(answer);
  }) as typeof fetch;
  const read = (range = hours(1)) =>
    readDeliveredBytes(CONFIG, range, fetchImpl, (ms) => Promise.resolve(waits.push(ms)));
  return { sent, waits, read };
}

describe('Bunny delivery logs (LES-11)', () => {
  it('adds up the bytes of each video, over every page and hour', async () => {
    const { sent, waits, read } = logs(
      page([entry(`/${A}/playlist.m3u8`, 500), entry(`/${A}/720p/video0.ts`, 1_000_000)], true),
      page([entry(`/${B.toUpperCase()}/360p/video0.ts`, 300)]),
      page([entry(`/${A}/720p/video1.ts`, 7)]),
    );
    expect(await read(hours(2))).toEqual(new Map([[A, 1_000_507], [B, 300]]));
    expect(sent.map(({ url }) => Object.fromEntries(url.searchParams))).toEqual([
      { from: '2026-10-14T18:30:00.000Z', to: '2026-10-14T19:30:00.000Z', order: 'asc', limit: '10000', offset: '0' },
      { from: '2026-10-14T18:30:00.000Z', to: '2026-10-14T19:30:00.000Z', order: 'asc', limit: '10000', offset: '10000' },
      { from: '2026-10-14T19:30:00.000Z', to: '2026-10-14T20:30:00.000Z', order: 'asc', limit: '10000', offset: '0' },
    ]);
    // At most 30 requests in 10 seconds.
    expect(waits.every((ms) => ms >= 334)).toBe(true);
    for (const { url, init } of sent) {
      expect(url.origin + url.pathname).toBe('https://logging.bunnycdn.com/v2/pullzones/1337/logs');
      expect(init.headers).toMatchObject({ AccessKey: CONFIG.accountKey });
      expect(url.href).not.toContain(CONFIG.accountKey);
      expect(init.redirect).toBe('error');
    }
  });

  it('ignores paths that are not inside the folder of a video', async () => {
    const { read } = logs(
      page([entry('/favicon.ico', 9), entry(`/x/${A}/a.ts`, 9), entry(`/${A}`, 9), entry(`/${A}x/a.ts`, 9), entry('/', 9)]),
    );
    expect(await read()).toEqual(new Map());
  });

  it('waits when the service is busy, and gives up in the end', async () => {
    const once = logs(page([], false, 429), page([entry(`/${A}/a.ts`, 5)]));
    expect(await once.read()).toEqual(new Map([[A, 5]]));
    expect(once.waits[0]).toBe(10_000);
    const always = logs(...Array.from({ length: 9 }, () => page([], false, 429)));
    await expect(always.read()).rejects.toThrow(/HTTP 429/);
    expect(always.sent).toHaveLength(5);
  });

  it('fails as a whole rather than report part of a day, without leaking the key', async () => {
    const bad = [
      page([], false, 404),
      page([], false, 401),
      new Response('<html>'),
      new Response('{"data":[{"path":"/a","bytesSent":-1}],"pagination":{"hasMore":false}}'),
      new Response('{}'),
      new Error(`leak ${CONFIG.accountKey}`),
    ];
    for (const answer of bad) {
      const error = await logs(page([entry(`/${A}/a.ts`, 5)], true), answer).read().catch((e: unknown) => e);
      expect(error).toBeInstanceOf(VideoProviderError);
      expect(String(error)).not.toContain(CONFIG.accountKey);
    }
  });

  it('is not measured without log access, which is not the same as zero', async () => {
    const never = (() => Promise.reject(new Error('must not be called'))) as unknown as typeof fetch;
    const stream = { libraryId: '1', apiKey: 'a', readOnlyKey: 'b', tokenKey: 'c' };
    expect(await new BunnyVideoProvider(stream, never).deliveredBytes(hours(1))).toBeNull();
  });
});
