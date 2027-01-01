import { randomUUID } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { CallRecorder } from '../recorder';
import { assertSignedUrlTtl } from '../storage/storage.provider';
import { readBunnyWebhook } from './bunny-signing';
import {
  MAX_PLAYBACK_TTL_SEC,
  UPLOAD_TTL_SEC,
  type VideoProvider,
  type VideoState,
  type VideoUpload,
  type VideoWebhook,
} from './video.provider';

/** Public on purpose: lets tests and local tools sign a webhook. It only triggers a re-read. */
export const MOCK_VIDEO_LIBRARY = { libraryId: '1', readOnlyKey: 'mock-read-only-key' } as const;

type Method =
  | 'createCollection'
  | 'createVideo'
  | 'signUpload'
  | 'getVideo'
  | 'createPlaybackUrl'
  | 'deleteVideo'
  | 'deliveredBytes';

const FINISHED: VideoState = { status: 'ready', durationSec: 60, sizeBytes: 1_000_000 };
const ENCODING: VideoState = { status: 'processing', durationSec: null, sizeBytes: null };

/**
 * In-memory {@link VideoProvider}. Tests move a video along with {@link set}.
 *
 * `simulate` (local development): a video is being encoded the first time someone asks, and finished
 * from then on. A video this process did not create counts as finished at once, because the API and
 * the worker are separate processes there and a restart forgets everything.
 */
export class MockVideoProvider extends CallRecorder<Method> implements VideoProvider {
  /** Videos that exist, by id. */
  readonly videos = new Map<string, { tenantId: string; state: VideoState }>();

  /** What {@link deliveredBytes} answers; null = not measured, as without log access. */
  delivered: ReadonlyMap<string, number> | null = null;

  constructor(
    private readonly now: () => number = Date.now,
    private readonly options: { simulate?: boolean } = {},
  ) {
    super();
  }

  /** What the provider answers from now on. */
  set(videoId: string, state: Partial<VideoState>): void {
    const video = this.videos.get(videoId);
    if (!video) throw new Error('No such mock video');
    video.state = { ...video.state, ...state };
  }

  async createCollection(input: { tenantId: string }): Promise<{ collectionId: string }> {
    await this.record('createCollection', input);
    return { collectionId: randomUUID() };
  }

  async createVideo(input: {
    tenantId: string;
    collectionId: string;
    title: string;
  }): Promise<{ videoId: string }> {
    await this.record('createVideo', input);
    const videoId = randomUUID();
    this.videos.set(videoId, {
      tenantId: input.tenantId,
      state: { status: 'waiting', durationSec: null, sizeBytes: null },
    });
    return { videoId };
  }

  async signUpload(input: { tenantId: string; videoId: string }): Promise<VideoUpload> {
    await this.record('signUpload', input);
    this.mustOwn(input);
    const expires = Math.floor(this.now() / 1000) + UPLOAD_TTL_SEC;
    return {
      endpoint: 'https://video.mock.invalid/tus',
      headers: {
        AuthorizationSignature: 'mock',
        AuthorizationExpire: String(expires),
        LibraryId: MOCK_VIDEO_LIBRARY.libraryId,
        VideoId: input.videoId,
      },
      expiresAt: new Date(expires * 1000),
    };
  }

  async getVideo(input: { tenantId: string; videoId: string }): Promise<VideoState | null> {
    await this.record('getVideo', input);
    const video = this.videos.get(input.videoId);
    if (!this.options.simulate) return video?.state ?? null;
    if (video?.state.status !== 'waiting') return FINISHED;
    video.state = ENCODING;
    return ENCODING;
  }

  async createPlaybackUrl(input: {
    tenantId: string;
    videoId: string;
    expiresInSec: number;
  }): Promise<{ url: string; expiresAt: Date }> {
    await this.record('createPlaybackUrl', input);
    assertSignedUrlTtl(input.expiresInSec, MAX_PLAYBACK_TTL_SEC);
    this.mustOwn(input);
    const expires = Math.floor(this.now() / 1000) + input.expiresInSec;
    return {
      url: `https://video.mock.invalid/embed/${input.videoId}?token=mock-token&expires=${expires}`,
      expiresAt: new Date(expires * 1000),
    };
  }

  async deleteVideo(input: { tenantId: string; videoId: string }): Promise<void> {
    await this.record('deleteVideo', input);
    this.videos.delete(input.videoId);
  }

  async deliveredBytes(input: { from: Date; to: Date }): Promise<ReadonlyMap<string, number> | null> {
    await this.record('deliveredBytes', input);
    return this.delivered;
  }

  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): VideoWebhook {
    return readBunnyWebhook(input.rawBody, input.headers, MOCK_VIDEO_LIBRARY);
  }

  private mustOwn(input: { tenantId: string; videoId: string }): void {
    if (this.options.simulate) return;
    if (this.videos.get(input.videoId)?.tenantId !== input.tenantId)
      throw new Error('Video not found for this tenant');
  }
}
