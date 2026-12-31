import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { putFile, UploadError } from './put-file';

class FakeXhr {
  static last: FakeXhr;
  upload: { onprogress?: (e: { loaded: number }) => void } = {};
  onload = () => {};
  onerror = () => {};
  onabort = () => {};
  onloadend = () => {};
  status = 0;
  withCredentials = false;
  headers: Record<string, string> = {};
  open = vi.fn();
  send = vi.fn();
  constructor() {
    FakeXhr.last = this;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  abort() {
    this.onabort();
    this.onloadend();
  }
}
beforeEach(() => vi.stubGlobal('XMLHttpRequest', FakeXhr));
afterEach(() => vi.unstubAllGlobals());

const start = (signal = new AbortController().signal) => {
  const onProgress = vi.fn();
  const done = putFile({ url: 'https://s.test/x?sig=1', headers: { 'content-type': 'application/pdf' }, file: new Blob(['abc']), onProgress, signal });
  return { done, onProgress, xhr: FakeXhr.last };
};

describe('putFile', () => {
  it('sends exactly the signed headers, no cookies, and reports progress', async () => {
    const { done, onProgress, xhr } = start();
    expect(xhr.open).toHaveBeenCalledWith('PUT', 'https://s.test/x?sig=1');
    expect(xhr.headers).toEqual({ 'content-type': 'application/pdf' });
    expect(xhr.withCredentials).toBe(false);
    xhr.upload.onprogress?.({ loaded: 2 });
    expect(onProgress).toHaveBeenCalledWith(2);
    xhr.status = 200;
    xhr.onload();
    await expect(done).resolves.toBeUndefined();
  });

  it('fails with the status, or 0 without an answer', async () => {
    const refused = start();
    refused.xhr.status = 403;
    refused.xhr.onload();
    await expect(refused.done).rejects.toEqual(new UploadError(403));
    const lost = start();
    lost.xhr.onerror();
    await expect(lost.done).rejects.toMatchObject({ status: 0 });
  });

  it('can be stopped, also before it began', async () => {
    const controller = new AbortController();
    const running = start(controller.signal);
    controller.abort();
    await expect(running.done).rejects.toMatchObject({ name: 'AbortError' });
    const late = start(controller.signal);
    await expect(late.done).rejects.toMatchObject({ name: 'AbortError' });
    expect(late.xhr.send).not.toHaveBeenCalled();
  });
});
