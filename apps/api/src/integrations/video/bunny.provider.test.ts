import { describe, expect, it } from 'vitest';
import { loadConfig } from '../../config/config';
import { bunnyWebhookSignature } from './bunny-signing';
import { BunnyVideoProvider } from './bunny.provider';
import { MockVideoProvider } from './video.mock';
import { UnconfiguredVideoProvider, videoProviderBinding } from './video.module';
import { VideoProviderError } from './video.provider';

const CONFIG = {
  libraryId: '759',
  apiKey: 'api-key-0123456789',
  readOnlyKey: 'read-only-key-012345',
  tokenKey: 'token-key-0123456789',
};
const VIDEO = '32d140e2-e4f4-4eec-9d53-20371e9be607';
const TENANT = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const NOW = 1_790_000_000;
const ids = { tenantId: TENANT, videoId: VIDEO };

interface Sent {
  url: string;
  init: RequestInit;
}
/** A provider whose HTTP calls get the given answers, in order. */
function bunny(...answers: Array<Response | Error>) {
  const sent: Sent[] = [];
  const fetchImpl = ((url: string, init: RequestInit) => {
    sent.push({ url, init });
    const answer = answers.shift();
    return answer instanceof Response ? Promise.resolve(answer) : Promise.reject(answer ?? new Error('unexpected call'));
  }) as typeof fetch;
  return { sent, provider: new BunnyVideoProvider(CONFIG, fetchImpl, () => NOW * 1000 + 999) };
}
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

/** Expected values were computed outside this code base (Python hashlib) from Bunny's documented formulas. */
describe('Bunny signatures', () => {
  it('signs an upload for one video and one hour, without the key in the headers', async () => {
    const upload = await bunny().provider.signUpload(ids);
    expect(upload).toEqual({
      endpoint: 'https://video.bunnycdn.com/tusupload',
      headers: {
        AuthorizationSignature: 'cecf1f14d1cf4236e02c08bb59d549deabb7999214cc2c05c63c4e61881946de',
        AuthorizationExpire: String(NOW + 3600),
        LibraryId: '759',
        VideoId: VIDEO,
      },
      expiresAt: new Date((NOW + 3600) * 1000),
    });
    expect(JSON.stringify(upload)).not.toContain(CONFIG.apiKey);
  });

  it('signs a playback URL and never for longer than two hours', async () => {
    const { provider } = bunny();
    expect(await provider.createPlaybackUrl({ ...ids, expiresInSec: 600 })).toEqual({
      url: `https://player.mediadelivery.net/embed/759/${VIDEO}?token=5d5aa3dc9499b5b8d6d477d929d4fc48b3ea4a2ece2d3597608c5f2b090d231f&expires=${NOW + 600}`,
      expiresAt: new Date((NOW + 600) * 1000),
    });
    for (const expiresInSec of [0, -1, 1.5, 7201])
      expect(() => provider.createPlaybackUrl({ ...ids, expiresInSec })).toThrow(RangeError);
  });

  const BODY = '{"VideoLibraryId":759,"VideoGuid":"32D140E2-e4f4-4eec-9d53-20371e9be607","Status":3}';
  const SIGNATURE = '4dcf1ddcbe9e7b21e16ad51480afb64fbe843b19b02ed91ee868bba7a33d9c77';
  const headers = (signature: string) => ({
    'x-bunnystream-signature-version': 'v1',
    'x-bunnystream-signature-algorithm': 'hmac-sha256',
    'x-bunnystream-signature': signature,
  });
  const read = (body: string, h: Record<string, string>) =>
    bunny().provider.readWebhook({ rawBody: Buffer.from(body), headers: h });

  it('accepts a genuine webhook and reads only the video id', () => {
    expect(read(BODY, headers(SIGNATURE))).toEqual({ valid: true, videoId: VIDEO });
  });

  it('refuses a changed body, another key, and missing, malformed or downgraded signatures', () => {
    const good = headers(SIGNATURE);
    expect(read(`${BODY} `, good)).toEqual({ valid: false });
    expect(read(BODY, headers(bunnyWebhookSignature(Buffer.from(BODY), CONFIG.apiKey)))).toEqual({ valid: false });
    for (const bad of [
      {},
      headers(''),
      headers(SIGNATURE.slice(1)),
      headers(SIGNATURE.toUpperCase()),
      headers('z'.repeat(64)),
      { ...good, 'x-bunnystream-signature-version': 'v2' },
      { ...good, 'x-bunnystream-signature-algorithm': 'none' },
    ])
      expect(read(BODY, bad)).toEqual({ valid: false });
  });

  it('is about nothing when the library is not ours or the body makes no sense', () => {
    for (const body of [
      `{"VideoLibraryId":760,"VideoGuid":"${VIDEO}","Status":3}`,
      '{"VideoLibraryId":759,"VideoGuid":"../../etc","Status":3}',
      '{"VideoLibraryId":759}',
      'not json',
      '[]',
      '',
    ])
      expect(read(body, headers(bunnyWebhookSignature(Buffer.from(body), CONFIG.readOnlyKey)))).toEqual({
        valid: true,
        videoId: null,
      });
  });
});

describe('Bunny video API', () => {
  it('creates a folder and a video in it, with the key only in the AccessKey header', async () => {
    const { provider, sent } = bunny(json({ guid: VIDEO }), json({ guid: VIDEO.toUpperCase(), extra: 1 }));
    expect(await provider.createCollection({ tenantId: TENANT })).toEqual({ collectionId: VIDEO });
    expect(await provider.createVideo({ tenantId: TENANT, collectionId: 'c1', title: 'Doppler' })).toEqual({ videoId: VIDEO });
    expect(sent.map((s) => [s.init.method, s.url, s.init.body])).toEqual([
      ['POST', 'https://video.bunnycdn.com/library/759/collections', JSON.stringify({ name: TENANT })],
      ['POST', 'https://video.bunnycdn.com/library/759/videos', JSON.stringify({ title: 'Doppler', collectionId: 'c1' })],
    ]);
    for (const { url, init } of sent) {
      expect(init.headers).toMatchObject({ AccessKey: CONFIG.apiKey });
      expect(init.redirect).toBe('error');
      expect(url).not.toContain(CONFIG.apiKey);
    }
  });

  it('maps every video status of the API, whose numbers differ from the webhook ones', async () => {
    const expected = ['waiting', 'processing', 'processing', 'processing', 'ready', 'failed', 'waiting', 'processing', 'ready'];
    for (const [status, mapped] of expected.entries()) {
      const { provider } = bunny(json({ guid: VIDEO, status, length: 0, storageSize: 0 }));
      expect(await provider.getVideo(ids), String(status)).toEqual({ status: mapped, durationSec: null, sizeBytes: null });
    }
    const done = bunny(json({ guid: VIDEO, status: 4, length: 3480, storageSize: 1_800_000_000 }));
    expect(await done.provider.getVideo(ids)).toEqual({ status: 'ready', durationSec: 3480, sizeBytes: 1_800_000_000 });
    await expect(bunny(json({ guid: VIDEO, status: 99 })).provider.getVideo(ids)).rejects.toThrow(/unknown status 99/);
  });

  it('knows a missing video from an outage', async () => {
    expect(await bunny(json({}, 404)).provider.getVideo(ids)).toBeNull();
    await expect(bunny(json({}, 404)).provider.deleteVideo(ids)).resolves.toBeUndefined();
    await expect(bunny(json({})).provider.deleteVideo(ids)).resolves.toBeUndefined();
    const timeout = Object.assign(new Error('x'), { name: 'TimeoutError' });
    for (const answer of [json({}, 401), json({}, 500), new Response('<html>'), new Error(`leak ${CONFIG.apiKey}`), timeout]) {
      const error = await bunny(answer).provider.getVideo(ids).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(VideoProviderError);
      expect(String(error)).not.toContain(CONFIG.apiKey);
    }
    await expect(bunny(json({}, 500)).provider.deleteVideo(ids)).rejects.toThrow(VideoProviderError);
  });
});

describe('video configuration', () => {
  const ENV = {
    BUNNY_STREAM_LIBRARY_ID: CONFIG.libraryId,
    BUNNY_STREAM_API_KEY: CONFIG.apiKey,
    BUNNY_STREAM_READ_ONLY_KEY: CONFIG.readOnlyKey,
    BUNNY_STREAM_TOKEN_KEY: CONFIG.tokenKey,
  };
  const PRODUCTION = {
    NODE_ENV: 'production',
    TENANT_BASE_DOMAINS: 'remix.lk',
    TRUST_PROXY: '10.0.0.0/8',
    VALKEY_URL: 'redis://valkey:6379',
    INTEGRATIONS_KEY: Buffer.alloc(32, 1).toString('base64'),
  };

  it('needs all four values or none, and three different keys, without echoing any', () => {
    expect(loadConfig(ENV).video).toEqual(CONFIG);
    expect(loadConfig({}).video).toBeUndefined();
    for (const [name, value] of [
      ['BUNNY_STREAM_TOKEN_KEY', ''],
      ['BUNNY_STREAM_LIBRARY_ID', 'my-library'],
      ['BUNNY_STREAM_API_KEY', CONFIG.readOnlyKey],
    ] as const) {
      const error = (() => {
        try {
          return loadConfig({ ...ENV, [name]: value });
        } catch (e) {
          return e;
        }
      })();
      expect(String(error)).toContain(name);
      expect(String(error)).not.toContain(CONFIG.readOnlyKey);
    }
  });

  it('never uses the mock in production, and fails closed there when unset', async () => {
    expect(videoProviderBinding(loadConfig({}))).toBeInstanceOf(MockVideoProvider);
    expect(videoProviderBinding(loadConfig({ ...PRODUCTION, ...ENV }))).toBeInstanceOf(BunnyVideoProvider);
    const closed = videoProviderBinding(loadConfig(PRODUCTION));
    expect(closed).toBeInstanceOf(UnconfiguredVideoProvider);
    await expect(closed.createPlaybackUrl({ ...ids, expiresInSec: 60 })).rejects.toThrow(VideoProviderError);
    expect(closed.readWebhook({ rawBody: Buffer.from('{}'), headers: {} })).toEqual({ valid: false });
  });
});
