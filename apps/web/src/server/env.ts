import { z } from 'zod';
import { normalizeHost, type HostConfig } from '@/lib/host';

/**
 * Server environment, validated once with Zod. `instrumentation.ts` calls `getEnv()` at boot so
 * a misconfigured server fails fast instead of serving the wrong tenant. Nothing here is
 * `NEXT_PUBLIC_*`: none of it reaches the browser.
 */

const hostList = z.string().transform((value, ctx) => {
  const raw = value
    .split(',')
    .map((h) => h.trim())
    .filter(Boolean);
  const hosts: string[] = [];
  for (const h of raw) {
    const host = normalizeHost(h);
    if (!host) {
      ctx.addIssue({ code: 'custom', message: `"${h}" is not a valid host name` });
      return z.NEVER;
    }
    hosts.push(host);
  }
  if (hosts.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'List at least one host' });
    return z.NEVER;
  }
  return hosts;
});

const optionalOrigin = z
  .url({ protocol: /^https?$/, abort: true })
  .refine((url) => new URL(url).origin === url.replace(/\/+$/, ''), 'Use an origin only, without a path')
  .transform((url) => new URL(url).origin)
  .optional()
  .or(z.literal('').transform(() => undefined));

export const envSchema = z.object({
  /** Where the web server reaches the API directly (private network), e.g. http://api:4000. */
  API_INTERNAL_URL: z.url({ protocol: /^https?$/ }).transform((url) => url.replace(/\/+$/, '')),
  /** Comma-separated: `remix.lk` (prod), `localhost` (dev). */
  TENANT_BASE_DOMAINS: hostList,
  /** Comma-separated: `admin.remix.lk` (prod), `admin.localhost` (dev). */
  PLATFORM_HOSTS: hostList,
  /**
   * ADR 0009: origin of the private slip bucket (R2 / dev SeaweedFS) that browsers PUT slip
   * photos to and load signed slip images from. Origin only; the CSP allows exactly this.
   */
  STORAGE_ORIGIN: optionalOrigin,
  /**
   * LES-02: origin of the video service browsers upload lesson videos to
   * (https://video.bunnycdn.com). Origin only; the CSP of admin pages allows exactly this.
   */
  VIDEO_UPLOAD_ORIGIN: optionalOrigin,
  /**
   * LES-06: origin of the video player shown in an iframe (https://player.mediadelivery.net).
   * Origin only; the CSP of the student's lesson page allows exactly this, and no other page.
   */
  VIDEO_PLAYER_ORIGIN: optionalOrigin,
});

export type Env = z.output<typeof envSchema>;

export function parseEnv(source: Record<string, string | undefined>): Env {
  const result = envSchema.safeParse(source);
  if (!result.success) {
    throw new Error(`Invalid apps/web environment:\n${z.prettifyError(result.error)}`);
  }
  return result.data;
}

let cached: Env | undefined;

export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}

export function hostConfig(env: Env = getEnv()): HostConfig {
  return { tenantBaseDomains: env.TENANT_BASE_DOMAINS, platformHosts: env.PLATFORM_HOSTS };
}
