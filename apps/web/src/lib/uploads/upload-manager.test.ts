import { ApiError, type VideoUploadTarget } from '@remix/types/api';
import { describe, expect, it, vi } from 'vitest';
import { UploadError, type putFile } from './put-file';
import type { uploadVideo } from './tus-video';
import { UploadManager } from './upload-manager';

const LESSON = { id: 'l1', title: 'Sound' };
const target: VideoUploadTarget = { endpoint: 'https://v.test/tus', headers: {}, expiresAt: '2026-10-01T01:00:00Z' };
const tuteUpload = { url: 'https://s.test/put', headers: { 'content-type': 'application/pdf' }, expiresAt: '2026-10-01T00:10:00Z' };
const file = new File(['x'.repeat(1000)], 'a.mp4');
const problem = (status: number) =>
  new ApiError({ type: 'about:blank', title: 'x', status, code: status === 409 ? 'CONFLICT' : 'NOT_FOUND' } as never);

function setup(over: { api?: (name: string) => unknown } = {}) {
  let clock = 0;
  const calls: string[] = [];
  const videos: Parameters<typeof uploadVideo>[0][] = [];
  const puts: Parameters<typeof putFile>[0][] = [];
  const video = vi.fn<typeof uploadVideo>(async (input) => void videos.push(input));
  const put = vi.fn<typeof putFile>(async (input) => void puts.push(input));
  const onChanged = vi.fn();
  const manager = new UploadManager({
    api: {
      call: (async (name: string) => {
        calls.push(name);
        const answer = await over.api?.(name);
        if (answer !== undefined) return answer;
        return name === 'startTute' ? { lesson: {}, upload: tuteUpload } : target;
      }) as never,
    },
    onChanged,
    uploadVideo: video,
    putFile: put,
    now: () => clock,
  });
  const settled = () => vi.waitFor(() => expect(manager.active).toBe(false));
  return { manager, calls, videos, puts, video, put, onChanged, settled, tick: (ms: number) => (clock += ms) };
}

describe('UploadManager', () => {
  it('uploads a video, tells the API and reads the list again', async () => {
    const s = setup();
    s.manager.startVideo(LESSON, file, target);
    expect(s.manager.active).toBe(true);
    await s.settled();
    expect(s.videos[0]).toMatchObject({ lessonId: 'l1', target, file });
    expect(s.calls).toEqual(['refreshVideo']);
    expect(s.manager.snapshot()).toMatchObject([{ id: 'l1:video', state: 'done', sentBytes: 1000 }]);
    expect(s.onChanged).toHaveBeenCalledOnce();
  });

  it('is done even when the nudge to the API fails', async () => {
    const s = setup({ api: () => Promise.reject(new TypeError('offline')) });
    s.manager.startVideo(LESSON, file, target);
    await s.settled();
    expect(s.manager.snapshot()[0]?.state).toBe('done');
  });

  it('reports progress and the time left from the measured speed', async () => {
    const s = setup();
    let progress: (sent: number) => void = () => {};
    s.video.mockImplementation((input) => {
      progress = input.onProgress;
      return new Promise(() => {});
    });
    s.manager.startVideo(LESSON, file, target);
    await vi.waitFor(() => expect(s.video).toHaveBeenCalled());
    s.tick(1000);
    progress(200); // resumed at 200 bytes: that part must not count as speed
    expect(s.manager.snapshot()[0]).toMatchObject({ sentBytes: 200, secondsLeft: null });
    s.tick(4000);
    progress(600);
    expect(s.manager.snapshot()[0]).toMatchObject({ sentBytes: 600, secondsLeft: 4 });
    progress(601); // too soon to draw again
    expect(s.manager.snapshot()[0]?.sentBytes).toBe(600);
  });

  it('goes on by itself after a lost connection, with fresh headers', async () => {
    const s = setup();
    s.video.mockRejectedValueOnce(new UploadError(0));
    s.manager.startVideo(LESSON, file, target);
    await s.settled();
    expect(s.manager.snapshot()[0]).toMatchObject({ state: 'failed', failure: 'network' });
    s.manager.retryAfterOffline();
    await s.settled();
    expect(s.calls).toEqual(['renewVideoUpload', 'refreshVideo']);
    expect(s.manager.snapshot()[0]?.state).toBe('done');
  });

  it('does not repeat a refused upload on its own, only when asked', async () => {
    const s = setup();
    s.video.mockRejectedValueOnce(new UploadError(403));
    s.manager.startVideo(LESSON, file, target);
    await s.settled();
    expect(s.manager.snapshot()[0]?.failure).toBe('rejected');
    s.manager.retryAfterOffline();
    expect(s.manager.active).toBe(false);
    s.manager.retry('l1:video');
    await s.settled();
    expect(s.manager.snapshot()[0]?.state).toBe('done');
  });

  it('knows a video that had already arrived, and a lesson that is gone', async () => {
    const arrived = setup({ api: (name) => (name === 'renewVideoUpload' ? Promise.reject(problem(409)) : undefined) });
    arrived.manager.startVideo(LESSON, file);
    await arrived.settled();
    expect(arrived.video).not.toHaveBeenCalled();
    expect(arrived.manager.snapshot()[0]?.state).toBe('done');

    const gone = setup({ api: () => Promise.reject(problem(404)) });
    gone.manager.startVideo(LESSON, file);
    await gone.settled();
    expect(gone.manager.snapshot()[0]?.failure).toBe('gone');
  });

  it('puts a PDF at the given address, then submits it', async () => {
    const s = setup();
    s.manager.startTute(LESSON, file, tuteUpload);
    await s.settled();
    expect(s.puts[0]).toMatchObject({ url: tuteUpload.url, headers: tuteUpload.headers });
    expect(s.calls).toEqual(['submitTute']);
  });

  it('asks for a new address after a failed PUT, but does not send a file twice', async () => {
    let refuse = true;
    const s = setup({
      api: (name) => {
        if (name !== 'submitTute' || !refuse) return undefined;
        refuse = false;
        return Promise.reject(new TypeError('offline'));
      },
    });
    s.put.mockRejectedValueOnce(new UploadError(0));
    s.manager.startTute(LESSON, file, tuteUpload);
    await s.settled();
    s.manager.retry('l1:tute');
    await s.settled();
    expect(s.calls).toEqual(['startTute', 'submitTute']);
    s.manager.retry('l1:tute');
    await s.settled();
    expect(s.calls).toEqual(['startTute', 'submitTute', 'submitTute']);
    expect(s.put).toHaveBeenCalledTimes(2);
    expect(s.manager.snapshot()[0]?.state).toBe('done');
  });

  it('stops both uploads of a deleted lesson without calling it a failure', async () => {
    const s = setup();
    const hang = (input: { signal: AbortSignal }) =>
      new Promise<void>((_, reject) => {
        input.signal.addEventListener('abort', () => reject(new DOMException('x', 'AbortError')));
      });
    s.video.mockImplementation(hang);
    s.put.mockImplementation(hang);
    const seen = vi.fn();
    const stop = s.manager.subscribe(seen);
    s.manager.startVideo(LESSON, file, target);
    s.manager.startTute(LESSON, file, tuteUpload);
    s.manager.startVideo({ id: 'l2', title: 'Other' }, file, target);
    s.manager.cancelLesson('l1');
    await Promise.resolve();
    expect(s.manager.snapshot().map((i) => i.id)).toEqual(['l2:video']);
    expect(seen).toHaveBeenCalled();
    stop();
    s.manager.stopAll();
    expect(s.manager.snapshot()).toEqual([]);
    expect(s.onChanged).not.toHaveBeenCalled();
  });
});
