import type { VideoUploadTarget } from '@remix/types/api';
import { UploadError } from './put-file';

/** Pieces of 50 MB: each one can start with fresh headers, and a lost connection repeats little. */
const CHUNK_BYTES = 50 * 1024 * 1024;
const RETRY_DELAYS_MS = [0, 2_000, 5_000, 10_000, 20_000, 40_000, 60_000];
/** Ask for new headers when the old ones would run out during a piece on a slow line. */
const RENEW_BEFORE_MS = 20 * 60_000;

export interface VideoUploadInput {
  lessonId: string;
  title: string;
  file: File;
  target: VideoUploadTarget;
  /** New headers for the same video. */
  renew: () => Promise<VideoUploadTarget>;
  onProgress: (sentBytes: number) => void;
  signal: AbortSignal;
}

/**
 * LES-02 — resumable upload straight to the video provider (TUS). The browser remembers how far it
 * got per lesson and file, so choosing the same file again after a crash goes on from there.
 */
export async function uploadVideo(input: VideoUploadInput): Promise<void> {
  // Loaded when somebody uploads; the rest of the admin never downloads it.
  const { Upload, DetailedError } = await import('tus-js-client');
  const { file, signal } = input;
  let target = input.target;
  signal.throwIfAborted();

  await new Promise<void>((resolve, reject) => {
    const upload = new Upload(file, {
      endpoint: target.endpoint,
      chunkSize: CHUNK_BYTES,
      retryDelays: RETRY_DELAYS_MS,
      metadata: { filetype: file.type || 'video/mp4', title: input.title },
      fingerprint: () =>
        Promise.resolve(`remix-lesson-${input.lessonId}-${file.size}-${file.lastModified}`),
      removeFingerprintOnSuccess: true,
      // Set here and not as `headers`, because those could not be replaced half way.
      onBeforeRequest: async (request) => {
        if (new Date(target.expiresAt).getTime() - Date.now() < RENEW_BEFORE_MS)
          target = await input.renew();
        for (const [name, value] of Object.entries(target.headers)) request.setHeader(name, value);
      },
      onProgress: (sent) => input.onProgress(sent),
      onSuccess: () => {
        signal.removeEventListener('abort', stop);
        resolve();
      },
      onError: (error) => {
        signal.removeEventListener('abort', stop);
        reject(
          error instanceof DetailedError
            ? new UploadError(error.originalResponse?.getStatus() ?? 0)
            : error,
        );
      },
    });
    // `false`: keep what was sent, so the same file can go on later.
    const stop = () => {
      void upload.abort(false);
      reject(new DOMException('Cancelled', 'AbortError'));
    };
    signal.addEventListener('abort', stop, { once: true });
    void upload.findPreviousUploads().then(
      ([previous]) => {
        if (signal.aborted) return;
        if (previous) upload.resumeFromPreviousUpload(previous);
        upload.start();
      },
      // Storage blocked (private window): upload without remembering.
      () => {
        if (!signal.aborted) upload.start();
      },
    );
  });
}
