import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import { assertSignedUrlTtl } from '../storage/storage.provider';
import { readDeliveredBytes, type BunnyLogsConfig } from './bunny-logs';
import { bunnyPlaybackToken, bunnyUploadSignature, readBunnyWebhook } from './bunny-signing';
import {
  MAX_PLAYBACK_TTL_SEC,
  UPLOAD_TTL_SEC,
  VideoProviderError,
  type VideoProvider,
  type VideoState,
  type VideoUpload,
  type VideoWebhook,
} from './video.provider';

const API = 'https://video.bunnycdn.com';
const EMBED = 'https://player.mediadelivery.net/embed';
const TIMEOUT_MS = 8000;

/** One Bunny Stream library (ADR 0010 §3). Three different keys, each for one job. */
export interface BunnyStreamConfig {
  libraryId: string;
  /** Creates, reads and deletes videos, and signs uploads. Never leaves the API. */
  apiKey: string;
  /** Verifies webhooks. */
  readOnlyKey: string;
  /** Signs embed URLs ("Token authentication key" on the library's Security page). */
  tokenKey: string;
  /** Reads delivered bytes (LES-11). Without it, usage stays "not measured". */
  logs?: BunnyLogsConfig;
}

const createdSchema = z.object({ guid: z.guid() });
const count = z.number().nonnegative().nullish();
const videoSchema = z.object({
  guid: z.guid(),
  status: z.number().int(),
  length: count,
  storageSize: count,
});

/** `VideoModelStatus` of the video API (not the numbers a webhook carries). */
const STATUS: Readonly<Record<number, VideoState['status']>> = {
  0: 'waiting', // Created
  1: 'processing', // Uploaded
  2: 'processing', // Processing
  3: 'processing', // Transcoding
  4: 'ready', // Finished
  5: 'failed', // Error
  6: 'waiting', // UploadFailed: the browser may still resume; sync() gives up after two days
  7: 'processing', // JitSegmenting
  8: 'ready', // JitPlaylistsCreated
};

/** Whole seconds or bytes; 0 means "not known yet" at Bunny. */
const known = (value: number | null | undefined) => (value ? Math.round(value) : null);

/** Bunny Stream over its HTTP API. */
export class BunnyVideoProvider implements VideoProvider {
  constructor(
    private readonly config: BunnyStreamConfig,
    private readonly fetchImpl: typeof fetch = fetch,
    private readonly now: () => number = Date.now,
  ) {}

  async createCollection(input: { tenantId: string }): Promise<{ collectionId: string }> {
    const made = await this.call('create collection', createdSchema, 'POST', '/collections', {
      name: input.tenantId,
    });
    return { collectionId: made.guid.toLowerCase() };
  }

  async createVideo(input: {
    tenantId: string;
    collectionId: string;
    title: string;
  }): Promise<{ videoId: string }> {
    const made = await this.call('create video', createdSchema, 'POST', '/videos', {
      title: input.title,
      collectionId: input.collectionId,
    });
    return { videoId: made.guid.toLowerCase() };
  }

  signUpload(input: { tenantId: string; videoId: string }): Promise<VideoUpload> {
    const { libraryId, apiKey } = this.config;
    const expires = this.expiry(UPLOAD_TTL_SEC);
    return Promise.resolve({
      endpoint: `${API}/tusupload`,
      headers: {
        AuthorizationSignature: bunnyUploadSignature(libraryId, apiKey, expires, input.videoId),
        AuthorizationExpire: String(expires),
        LibraryId: libraryId,
        VideoId: input.videoId,
      },
      expiresAt: new Date(expires * 1000),
    });
  }

  async getVideo(input: { tenantId: string; videoId: string }): Promise<VideoState | null> {
    const response = await this.request('read video', 'GET', `/videos/${input.videoId}`);
    if (response.status === 404) return null;
    const video = this.parse('read video', videoSchema, response);
    const status = STATUS[video.status];
    // A number we do not know must not publish or fail a lesson.
    if (!status) throw new VideoProviderError('read video', `unknown status ${video.status}`);
    return { status, durationSec: known(video.length), sizeBytes: known(video.storageSize) };
  }

  createPlaybackUrl(input: {
    tenantId: string;
    videoId: string;
    expiresInSec: number;
  }): Promise<{ url: string; expiresAt: Date }> {
    assertSignedUrlTtl(input.expiresInSec, MAX_PLAYBACK_TTL_SEC);
    const { libraryId, tokenKey } = this.config;
    const expires = this.expiry(input.expiresInSec);
    const token = bunnyPlaybackToken(tokenKey, input.videoId, expires);
    return Promise.resolve({
      url: `${EMBED}/${libraryId}/${input.videoId}?token=${token}&expires=${expires}`,
      expiresAt: new Date(expires * 1000),
    });
  }

  async deleteVideo(input: { tenantId: string; videoId: string }): Promise<void> {
    const response = await this.request('delete video', 'DELETE', `/videos/${input.videoId}`);
    if (response.status !== 404 && !response.ok) throw failed('delete video', response.status);
  }

  async deliveredBytes(input: { from: Date; to: Date }): Promise<Map<string, number> | null> {
    if (!this.config.logs) return null;
    return readDeliveredBytes(this.config.logs, input, this.fetchImpl);
  }

  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): VideoWebhook {
    return readBunnyWebhook(input.rawBody, input.headers, this.config);
  }

  /** Unix seconds, rounded down so a token never outlives its limit. */
  private expiry(ttlSec: number): number {
    return Math.floor(this.now() / 1000) + ttlSec;
  }

  private async call<S extends z.ZodType>(
    operation: string,
    schema: S,
    method: 'GET' | 'POST',
    path: string,
    body?: object,
  ): Promise<z.output<S>> {
    return this.parse(operation, schema, await this.request(operation, method, path, body));
  }

  private parse<S extends z.ZodType>(
    operation: string,
    schema: S,
    response: { ok: boolean; status: number; json: unknown },
  ): z.output<S> {
    if (!response.ok) throw failed(operation, response.status);
    const parsed = schema.safeParse(response.json);
    if (!parsed.success) throw new VideoProviderError(operation, 'unexpected response');
    return parsed.data;
  }

  /** One request with a hard timeout. Redirects are refused: they would carry the API key along. */
  private async request(
    operation: string,
    method: 'GET' | 'POST' | 'DELETE',
    path: string,
    body?: object,
  ): Promise<{ ok: boolean; status: number; json: unknown }> {
    let response: Response;
    let text: string;
    try {
      response = await this.fetchImpl(`${API}/library/${this.config.libraryId}${path}`, {
        method,
        headers: {
          AccessKey: this.config.apiKey,
          accept: 'application/json',
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      text = await response.text();
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new VideoProviderError(operation, timedOut ? 'timeout' : 'network error');
    }
    let json: unknown = null;
    try {
      json = JSON.parse(text);
    } catch {
      // An error page; the status code says enough.
    }
    return { ok: response.ok, status: response.status, json };
  }
}

const failed = (operation: string, status: number) =>
  new VideoProviderError(operation, `HTTP ${status}`);
