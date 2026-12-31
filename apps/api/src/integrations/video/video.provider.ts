import type { IncomingHttpHeaders } from 'node:http';

/** Playback tokens never live longer than this (03-architecture §7: ≤ 2 h). */
export const MAX_PLAYBACK_TTL_SEC = 7200;
/** Upload signatures live one hour; a longer upload asks for a new one. */
export const UPLOAD_TTL_SEC = 3600;

export interface VideoUpload {
  /** Resumable (TUS) endpoint and the signed headers the browser sends with every request. */
  endpoint: string;
  headers: Record<string, string>;
  expiresAt: Date;
}

/** What the provider says about a video. `waiting` = the file has not arrived (completely) yet. */
export interface VideoState {
  status: 'waiting' | 'processing' | 'ready' | 'failed';
  durationSec: number | null;
  sizeBytes: number | null;
}

export type VideoWebhook =
  | { valid: false }
  /** `videoId` null: genuine, but not about a video of our library. */
  | { valid: true; videoId: string | null };

/** The provider refused or could not be reached. The message never holds a key, token or URL. */
export class VideoProviderError extends Error {
  constructor(
    operation: string,
    readonly reason: string,
  ) {
    super(`Video provider: ${operation} failed (${reason})`);
    this.name = 'VideoProviderError';
  }
}

/**
 * Protected lesson video (Bunny Stream, ADR 0010 §3–4). Video ids are UUIDs. YouTube lessons don't
 * go through a provider call — only their id is stored — so they are not part of this interface.
 * Network failures reject with {@link VideoProviderError}.
 */
export interface VideoProvider {
  /** One folder per tenant inside the platform library. Not idempotent: store the id. */
  createCollection(input: { tenantId: string }): Promise<{ collectionId: string }>;
  /** An empty video that waits for its file. Not idempotent: delete it if it ends up unused. */
  createVideo(input: {
    tenantId: string;
    collectionId: string;
    title: string;
  }): Promise<{ videoId: string }>;
  /** Signed upload target for that one video. Call again when the first signature expired. */
  signUpload(input: { tenantId: string; videoId: string }): Promise<VideoUpload>;
  /** The current state, or null when the provider has no such video. */
  getVideo(input: { tenantId: string; videoId: string }): Promise<VideoState | null>;
  /** Signed, expiring embed URL for one viewer. `expiresInSec` ≤ {@link MAX_PLAYBACK_TTL_SEC}. */
  createPlaybackUrl(input: {
    tenantId: string;
    videoId: string;
    expiresInSec: number;
  }): Promise<{ url: string; expiresAt: Date }>;
  /** Succeeds when the video is already gone. */
  deleteVideo(input: { tenantId: string; videoId: string }): Promise<void>;
  /**
   * Bytes sent to viewers between two instants, by video id, for the whole library: only the worker
   * calls this, and it hands each tenant its own videos. Null when delivery is not measured here.
   */
  deliveredBytes(input: { from: Date; to: Date }): Promise<ReadonlyMap<string, number> | null>;
  /** Check the signature over the raw bytes, and only then read which video it is about. */
  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): VideoWebhook;
}

/** DI token for {@link VideoProvider}. */
export const VIDEO_PROVIDER = Symbol('VideoProvider');
