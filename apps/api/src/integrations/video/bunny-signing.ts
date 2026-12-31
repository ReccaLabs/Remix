import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import type { VideoWebhook } from './video.provider';

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

/** TUS `AuthorizationSignature`: library id + API key + expiry (Unix seconds) + video id. */
export function bunnyUploadSignature(
  libraryId: string,
  apiKey: string,
  expires: number,
  videoId: string,
): string {
  return sha256(`${libraryId}${apiKey}${expires}${videoId}`);
}

/** Embed view token: token security key + video id + expiry (Unix seconds). */
export function bunnyPlaybackToken(tokenKey: string, videoId: string, expires: number): string {
  return sha256(`${tokenKey}${videoId}${expires}`);
}

export function bunnyWebhookSignature(rawBody: Buffer, readOnlyKey: string): string {
  return createHmac('sha256', readOnlyKey).update(rawBody).digest('hex');
}

const payloadSchema = z.object({ VideoLibraryId: z.number().int(), VideoGuid: z.guid() });

/**
 * Webhook signature version `v1`: lowercase hex HMAC-SHA256 of the exact raw body, keyed with the
 * library's read-only API key. The body is parsed only after the signature matched. The status in
 * it is ignored on purpose: it is a hint (ADR 0010 §3), and Bunny numbers webhook statuses
 * differently from the statuses of its video API.
 */
export function readBunnyWebhook(
  rawBody: Buffer,
  headers: IncomingHttpHeaders,
  key: { libraryId: string; readOnlyKey: string },
): VideoWebhook {
  const given = headers['x-bunnystream-signature'];
  if (
    headers['x-bunnystream-signature-version'] !== 'v1' ||
    headers['x-bunnystream-signature-algorithm'] !== 'hmac-sha256' ||
    typeof given !== 'string' ||
    !/^[0-9a-f]{64}$/.test(given)
  )
    return { valid: false };
  const expected = bunnyWebhookSignature(rawBody, key.readOnlyKey);
  if (!timingSafeEqual(Buffer.from(given, 'hex'), Buffer.from(expected, 'hex'))) return { valid: false };

  let json: unknown;
  try {
    json = JSON.parse(rawBody.toString('utf8'));
  } catch {
    return { valid: true, videoId: null };
  }
  const payload = payloadSchema.safeParse(json);
  if (!payload.success || String(payload.data.VideoLibraryId) !== key.libraryId)
    return { valid: true, videoId: null };
  return { valid: true, videoId: payload.data.VideoGuid.toLowerCase() };
}
