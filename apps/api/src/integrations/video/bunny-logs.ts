import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { VideoProviderError } from './video.provider';

/**
 * Bytes per video from the CDN logs of the library's pull zone (LES-11). The Stream API has views
 * and watch time but no bytes, so the logs are the only exact source. They are kept for 3 days.
 */
export interface BunnyLogsConfig {
  /** The pull zone Bunny made for the video library. Logging must be on. */
  pullZoneId: string;
  /** Account API key: the logs accept no narrower one. Only the worker needs it. */
  accountKey: string;
}

const API = 'https://logging.bunnycdn.com/v2/pullzones';
const OPERATION = 'read delivery logs';
const PAGE = 10_000;
const HOUR_MS = 3_600_000;
/** The limit is 30 requests in 10 seconds. */
const PAUSE_MS = 350;
const BUSY_WAIT_MS = 10_000;
const BUSY_TRIES = 5;
/** Ten million requests an hour: something is wrong, and it must not read for ever. */
const MAX_PAGES_PER_HOUR = 1000;
/** A page holds ten thousand entries. */
const TIMEOUT_MS = 30_000;

const pageSchema = z.object({
  data: z.array(z.object({ path: z.string(), bytesSent: z.number().int().nonnegative() })),
  pagination: z.object({ hasMore: z.boolean() }),
});
/** Everything of a video lies in a folder named after it. */
const VIDEO_FOLDER = /^\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\//i;

/**
 * Read hour by hour, so an offset stays small and a growing log cannot shift it. Viewer addresses
 * are in the answers; only the path and the size are looked at, and nothing else is kept.
 */
export async function readDeliveredBytes(
  config: BunnyLogsConfig,
  range: { from: Date; to: Date },
  fetchImpl: typeof fetch,
  wait: (ms: number) => Promise<unknown> = sleep,
): Promise<Map<string, number>> {
  const total = new Map<string, number>();
  for (let start = range.from.getTime(); start < range.to.getTime(); start += HOUR_MS) {
    const hour = {
      from: new Date(start).toISOString(),
      to: new Date(Math.min(start + HOUR_MS, range.to.getTime())).toISOString(),
    };
    for (let page = 0, more = true; more; page += 1) {
      if (page >= MAX_PAGES_PER_HOUR) throw new VideoProviderError(OPERATION, 'too many entries');
      const query = new URLSearchParams({
        ...hour,
        order: 'asc',
        limit: String(PAGE),
        offset: String(page * PAGE),
      });
      const answer = await readPage(config, query, fetchImpl, wait);
      for (const { path, bytesSent } of answer.data) {
        const videoId = VIDEO_FOLDER.exec(path)?.[1]?.toLowerCase();
        if (videoId) total.set(videoId, (total.get(videoId) ?? 0) + bytesSent);
      }
      more = answer.pagination.hasMore;
      await wait(PAUSE_MS);
    }
  }
  return total;
}

async function readPage(
  config: BunnyLogsConfig,
  query: URLSearchParams,
  fetchImpl: typeof fetch,
  wait: (ms: number) => Promise<unknown>,
): Promise<z.output<typeof pageSchema>> {
  for (let attempt = 1; ; attempt += 1) {
    let status: number;
    let json: unknown;
    try {
      const response = await fetchImpl(`${API}/${config.pullZoneId}/logs?${query.toString()}`, {
        headers: { AccessKey: config.accountKey, accept: 'application/json' },
        redirect: 'error',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      status = response.status;
      json = response.ok ? await response.json() : null;
    } catch (error) {
      const timedOut = error instanceof Error && error.name === 'TimeoutError';
      throw new VideoProviderError(OPERATION, timedOut ? 'timeout' : 'network error');
    }
    if (status === 429 && attempt < BUSY_TRIES) {
      await wait(BUSY_WAIT_MS);
      continue;
    }
    // 404 = logging is switched off for the pull zone.
    if (status !== 200) throw new VideoProviderError(OPERATION, `HTTP ${status}`);
    const parsed = pageSchema.safeParse(json);
    if (!parsed.success) throw new VideoProviderError(OPERATION, 'unexpected response');
    return parsed.data;
  }
}
