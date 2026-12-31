// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UploadError } from './put-file';
import { uploadVideo, type VideoUploadInput } from './tus-video';

/** Enough of a TUS server behind XMLHttpRequest for the real client. */
const server = {
  received: 0,
  requests: [] as { method: string; url: string; headers: Record<string, string> }[],
  refuse: 0,
};
class FakeXhr {
  upload: { onprogress?: (e: { lengthComputable: boolean; loaded: number }) => void } = {};
  onload = () => {};
  onerror = () => {};
  status = 0;
  responseText = '';
  withCredentials = false;
  private method = '';
  private url = '';
  private readonly sent: Record<string, string> = {};
  private reply: Record<string, string> = {};
  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.sent[name.toLowerCase()] = value;
  }
  getResponseHeader(name: string) {
    return this.reply[name.toLowerCase()] ?? null;
  }
  abort() {}
  send(body?: Blob | null) {
    server.requests.push({ method: this.method, url: this.url, headers: this.sent });
    if (server.refuse) this.status = server.refuse;
    else if (this.method === 'POST') {
      this.status = 201;
      this.reply = { location: '/tus/v1' };
    } else if (this.method === 'HEAD') {
      this.status = 200;
      this.reply = { 'upload-offset': String(server.received), 'upload-length': '4' };
    } else {
      this.upload.onprogress?.({ lengthComputable: true, loaded: body?.size ?? 0 });
      server.received += body?.size ?? 0;
      this.status = 204;
      this.reply = { 'upload-offset': String(server.received) };
    }
    queueMicrotask(() => this.onload());
  }
}

const file = new File(['abcd'], 'a.mp4', { type: 'video/mp4', lastModified: 1 });
const inOneHour = () => new Date(Date.now() + 3_600_000).toISOString();
const input = (over: Partial<VideoUploadInput> = {}): VideoUploadInput => ({
  lessonId: 'l1',
  title: 'Sound',
  file,
  target: { endpoint: 'https://v.test/tus', headers: { AuthorizationSignature: 'one' }, expiresAt: inOneHour() },
  renew: vi.fn(async () => ({ endpoint: 'https://v.test/tus', headers: { AuthorizationSignature: 'two' }, expiresAt: inOneHour() })),
  onProgress: vi.fn(),
  signal: new AbortController().signal,
  ...over,
});

beforeEach(() => {
  Object.assign(server, { received: 0, requests: [], refuse: 0 });
  localStorage.clear();
  vi.stubGlobal('XMLHttpRequest', FakeXhr);
});
afterEach(() => vi.unstubAllGlobals());

describe('uploadVideo (the real TUS client against a fake server)', () => {
  it('sends the signed headers with every request and forgets the upload afterwards', async () => {
    const given = input();
    await uploadVideo(given);
    expect(server.received).toBe(4);
    expect(server.requests.map((r) => [r.method, r.headers['authorizationsignature']])).toEqual([
      ['POST', 'one'],
      ['PATCH', 'one'],
    ]);
    expect(given.renew).not.toHaveBeenCalled();
    expect(given.onProgress).toHaveBeenLastCalledWith(4);
    expect(localStorage).toHaveLength(0);
  });

  it('gets new headers before the old ones run out', async () => {
    const soon = new Date(Date.now() + 60_000).toISOString();
    const given = input({ target: { endpoint: 'https://v.test/tus', headers: { AuthorizationSignature: 'old' }, expiresAt: soon } });
    await uploadVideo(given);
    expect(given.renew).toHaveBeenCalledOnce();
    expect(server.requests.every((r) => r.headers['authorizationsignature'] === 'two')).toBe(true);
  });

  it('goes on where it stopped when the same file is chosen again', async () => {
    const key = `tus::remix-lesson-l1-${file.size}-${file.lastModified}::1`;
    localStorage.setItem(key, JSON.stringify({ size: 4, metadata: {}, creationTime: '', uploadUrl: 'https://v.test/tus/v1' }));
    server.received = 3;
    await uploadVideo(input());
    expect(server.requests.map((r) => r.method)).toEqual(['HEAD', 'PATCH']);
    expect(server.requests[1]?.headers['upload-offset']).toBe('3');
    expect(server.received).toBe(4);
  });

  it('reports a refusal with its status, and stops when asked', async () => {
    server.refuse = 403;
    await expect(uploadVideo(input())).rejects.toEqual(new UploadError(403));
    const stopped = new AbortController();
    stopped.abort();
    server.requests = [];
    await expect(uploadVideo(input({ signal: stopped.signal }))).rejects.toThrow();
    expect(server.requests).toEqual([]);
  });
});
