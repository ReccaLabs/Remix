import {
  ApiError,
  type ApiClient,
  type Lesson,
  type TuteUpload,
  type VideoUploadTarget,
} from '@remix/types/api';
import { tuteFile } from '../lessons';
import { putFile, UploadError } from './put-file';
import { uploadVideo } from './tus-video';

/** A key under `uploads.failed`. */
export type UploadFailure = 'network' | 'rejected' | 'gone';
export type UploadState = 'uploading' | 'finishing' | 'done' | 'failed';

export interface UploadItem {
  /** `<lessonId>:video` or `<lessonId>:tute`. */
  id: string;
  lessonId: string;
  kind: 'video' | 'tute';
  title: string;
  fileName: string;
  sizeBytes: number;
  sentBytes: number;
  state: UploadState;
  failure: UploadFailure | null;
  /** Null until there is enough to judge the speed. */
  secondsLeft: number | null;
}

interface Task {
  file: File;
  controller: AbortController;
  run: (signal: AbortSignal) => Promise<void>;
  /** Where the current attempt began, to measure the speed. */
  since: { at: number; bytes: number } | null;
}

type LessonRef = Pick<Lesson, 'id' | 'title'>;
export interface UploadDeps {
  api: Pick<ApiClient, 'call'>;
  /** The lesson changed on the server: read the list again. */
  onChanged: () => void;
  putFile?: typeof putFile;
  uploadVideo?: typeof uploadVideo;
  now?: () => number;
}

const NOTIFY_EVERY_MS = 250;
const JUDGE_SPEED_AFTER_MS = 3_000;

/**
 * The uploads of this browser tab. It lives above the admin pages, so a teacher can close the
 * panel or go to another page while a video uploads. A React-free store: components read it with
 * `useSyncExternalStore`.
 */
export class UploadManager {
  private items: readonly UploadItem[] = [];
  private readonly tasks = new Map<string, Task>();
  private readonly listeners = new Set<() => void>();
  private lastProgress = 0;
  private readonly now: () => number;

  constructor(private readonly deps: UploadDeps) {
    this.now = deps.now ?? Date.now;
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly snapshot = (): readonly UploadItem[] => this.items;

  /** Leaving the page now would lose work. */
  get active(): boolean {
    return this.items.some((i) => i.state === 'uploading' || i.state === 'finishing');
  }

  /** `target` missing = go on with a video that was started earlier. */
  startVideo(lesson: LessonRef, file: File, target?: VideoUploadTarget): void {
    const { api } = this.deps;
    const params = { id: lesson.id };
    const renew = () => api.call('renewVideoUpload', { params });
    let first = target;
    this.begin(lesson, 'video', file, async (signal) => {
      const current =
        first ??
        (await renew().catch((error: unknown) => {
          // The whole video arrived before, only the answer was lost.
          if (error instanceof ApiError && error.status === 409) return null;
          throw error;
        }));
      first = undefined;
      if (current)
        await (this.deps.uploadVideo ?? uploadVideo)({
          lessonId: lesson.id,
          title: lesson.title,
          file,
          target: current,
          renew,
          signal,
          onProgress: (sent) => this.progress(`${lesson.id}:video`, sent),
        });
      this.patch(`${lesson.id}:video`, { state: 'finishing' });
      // Only a nudge: the provider tells the API by itself when it has the file.
      await api.call('refreshVideo', { params }).catch(() => undefined);
    });
  }

  startTute(lesson: LessonRef, file: File, upload?: TuteUpload): void {
    const { api } = this.deps;
    const params = { id: lesson.id };
    const id = `${lesson.id}:tute`;
    let first = upload;
    let arrived = false;
    this.begin(lesson, 'tute', file, async (signal) => {
      if (!arrived) {
        // The address of an earlier attempt may have expired, so every retry asks for a new one.
        const current = first ?? (await api.call('startTute', tuteFile(file), { params })).upload;
        first = undefined;
        await (this.deps.putFile ?? putFile)({
          url: current.url,
          headers: current.headers,
          file,
          signal,
          onProgress: (sent) => this.progress(id, sent),
        });
        arrived = true;
      }
      this.patch(id, { state: 'finishing' });
      await api.call('submitTute', { params });
    });
  }

  retry(id: string): void {
    const task = this.tasks.get(id);
    const item = this.items.find((i) => i.id === id);
    if (task && item?.state === 'failed') void this.attempt(id, task);
  }

  /** Something failed for lack of a connection, and the connection is back. */
  retryAfterOffline(): void {
    for (const item of this.items) if (item.failure === 'network') this.retry(item.id);
  }

  /** Stop and forget. What was already sent of a video stays, so it can be continued. */
  cancel(id: string): void {
    this.tasks.get(id)?.controller.abort();
    this.tasks.delete(id);
    this.set(this.items.filter((i) => i.id !== id));
  }

  /** The lesson is being deleted. */
  cancelLesson(lessonId: string): void {
    this.cancel(`${lessonId}:video`);
    this.cancel(`${lessonId}:tute`);
  }

  stopAll(): void {
    for (const id of [...this.tasks.keys()]) this.cancel(id);
  }

  private begin(
    lesson: LessonRef,
    kind: UploadItem['kind'],
    file: File,
    run: Task['run'],
  ): void {
    const id = `${lesson.id}:${kind}`;
    this.cancel(id);
    const task: Task = { file, run, controller: new AbortController(), since: null };
    this.tasks.set(id, task);
    this.set([
      ...this.items,
      {
        id,
        kind,
        lessonId: lesson.id,
        title: lesson.title,
        fileName: file.name,
        sizeBytes: file.size,
        sentBytes: 0,
        state: 'uploading',
        failure: null,
        secondsLeft: null,
      },
    ]);
    void this.attempt(id, task);
  }

  private async attempt(id: string, task: Task): Promise<void> {
    task.controller = new AbortController();
    task.since = null;
    const { signal } = task.controller;
    this.patch(id, { state: 'uploading', failure: null, secondsLeft: null });
    try {
      await task.run(signal);
      if (signal.aborted) return;
      this.tasks.delete(id);
      this.patch(id, { state: 'done', sentBytes: task.file.size, secondsLeft: null });
      this.deps.onChanged();
    } catch (error) {
      if (signal.aborted) return;
      this.patch(id, { state: 'failed', failure: failureOf(error), secondsLeft: null });
    }
  }

  private progress(id: string, sentBytes: number): void {
    const task = this.tasks.get(id);
    const item = this.items.find((i) => i.id === id);
    if (!task || !item) return;
    const now = this.now();
    task.since ??= { at: now, bytes: sentBytes };
    if (now - this.lastProgress < NOTIFY_EVERY_MS && sentBytes < item.sizeBytes) return;
    this.lastProgress = now;
    const elapsed = now - task.since.at;
    const sent = sentBytes - task.since.bytes;
    this.patch(id, {
      sentBytes: Math.min(sentBytes, item.sizeBytes),
      secondsLeft:
        elapsed >= JUDGE_SPEED_AFTER_MS && sent > 0
          ? Math.ceil(((item.sizeBytes - sentBytes) * elapsed) / sent / 1000)
          : null,
    });
  }

  private patch(id: string, change: Partial<UploadItem>): void {
    this.set(this.items.map((i) => (i.id === id ? { ...i, ...change } : i)));
  }

  private set(items: readonly UploadItem[]): void {
    this.items = items;
    for (const listener of this.listeners) listener();
  }
}

function failureOf(error: unknown): UploadFailure {
  if (error instanceof ApiError) return error.status === 404 ? 'gone' : 'rejected';
  if (error instanceof UploadError && error.status >= 400 && error.status < 500) return 'rejected';
  return 'network';
}
