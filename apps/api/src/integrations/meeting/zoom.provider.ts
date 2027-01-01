import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import type { ZoomAppConfig } from '../../config/config';
import {
  MeetingProviderError,
  type MeetingAccount,
  type MeetingAuthProvider,
  type MeetingErrorReason,
  type MeetingTokens,
  type MeetingWebhook,
} from './meeting.provider';
import { readZoomWebhook } from './zoom-webhook';

const OAUTH = 'https://zoom.us/oauth';
const API = 'https://api.zoom.us/v2';
export const ZOOM_TIMEOUT_MS = 5_000;
/** Zoom's `users.type` for a paid seat; 1 is Basic (free). */
const LICENSED = 2;

const token = z.string().min(1).max(8192);
const tokenSchema = z.object({
  access_token: token,
  refresh_token: token,
  expires_in: z.number().int().positive(),
});
const userSchema = z.object({
  id: z.string().min(1).max(200),
  account_id: z.string().min(1).max(200),
  email: z.string().min(1).max(320),
  type: z.number().int(),
});
const seats = z.number().int().positive().max(1_000_000).optional().catch(undefined);
const settingsSchema = z.object({
  feature: z.object({
    meeting_capacity: seats,
    large_meeting: z.boolean().optional().catch(undefined),
    large_meeting_capacity: seats,
  }),
});
/** The only word we read from a refusal; the rest of Zoom's body is never looked at or kept. */
const refusalSchema = z.object({ error: z.literal('invalid_grant') });

/**
 * OAuth and webhooks of ReMix's Zoom app (ADR 0011 §1, §2, §8). Built from Zoom's documentation;
 * nothing here has talked to Zoom yet. Errors carry an operation and a reason, never a URL, a
 * token or a response body, and the underlying error is not kept as a cause.
 */
export class ZoomProvider implements MeetingAuthProvider {
  constructor(
    private readonly app: ZoomAppConfig,
    private readonly redirectUrl: string,
    private readonly now: () => number,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  authorizeUrl(input: { state: string }): string {
    const url = new URL(`${OAUTH}/authorize`);
    url.search = new URLSearchParams({
      response_type: 'code',
      client_id: this.app.clientId,
      redirect_uri: this.redirectUrl,
      state: input.state,
    }).toString();
    return url.toString();
  }

  exchangeCode(input: { code: string }): Promise<MeetingTokens> {
    return this.token('exchangeCode', 'refused', {
      grant_type: 'authorization_code',
      code: input.code,
      redirect_uri: this.redirectUrl,
    });
  }

  refresh(input: { refreshToken: string }): Promise<MeetingTokens> {
    return this.token('refresh', 'reconnect', {
      grant_type: 'refresh_token',
      refresh_token: input.refreshToken,
    });
  }

  async revoke(input: { accessToken: string }): Promise<void> {
    const res = await this.send('revoke', `${OAUTH}/revoke`, this.form({ token: input.accessToken }));
    // 400: Zoom no longer knows the token, which is what we wanted.
    if (!res.ok && res.status !== 400) throw this.failed('revoke', res.status);
  }

  async getAccount(input: { accessToken: string }): Promise<MeetingAccount> {
    const user = await this.get('getAccount', '/users/me', input.accessToken, userSchema);
    // Seats only warn the teacher, so a failure here must not stop the connection.
    const settings = await this.get(
      'getAccount',
      '/users/me/settings',
      input.accessToken,
      settingsSchema,
    ).catch(() => null);
    const feature = settings?.feature;
    const capacity =
      (feature?.large_meeting ? feature.large_meeting_capacity : undefined) ??
      feature?.meeting_capacity ??
      null;
    return {
      userId: user.id,
      accountId: user.account_id,
      email: user.email,
      licensed: user.type === LICENSED,
      capacity,
    };
  }

  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): MeetingWebhook {
    return readZoomWebhook(input.rawBody, input.headers, this.app.webhookSecretToken, this.now());
  }

  /** Client id and secret in the header, everything else in the form body: nothing in the URL. */
  private form(fields: Record<string, string>): RequestInit {
    const basic = Buffer.from(`${this.app.clientId}:${this.app.clientSecret}`).toString('base64');
    return {
      method: 'POST',
      headers: {
        authorization: `Basic ${basic}`,
        'content-type': 'application/x-www-form-urlencoded',
      },
      body: new URLSearchParams(fields).toString(),
    };
  }

  private async token(
    operation: string,
    onInvalidGrant: MeetingErrorReason,
    fields: Record<string, string>,
  ): Promise<MeetingTokens> {
    const res = await this.send(operation, `${OAUTH}/token`, this.form(fields));
    if (!res.ok) {
      // Only `invalid_grant` says the grant is dead. A wrong client secret must not mark every
      // institute as "connect again".
      if (res.status === 400 && refusalSchema.safeParse(await json(res)).success)
        throw new MeetingProviderError(operation, onInvalidGrant);
      throw this.failed(operation, res.status);
    }
    const body = tokenSchema.safeParse(await json(res)).data;
    if (!body) throw new MeetingProviderError(operation, 'unavailable');
    return {
      accessToken: body.access_token,
      refreshToken: body.refresh_token,
      expiresAt: new Date(this.now() + body.expires_in * 1000),
    };
  }

  private async get<S extends z.ZodType>(
    operation: string,
    path: string,
    accessToken: string,
    schema: S,
  ): Promise<z.output<S>> {
    const res = await this.send(operation, `${API}${path}`, {
      headers: { authorization: `Bearer ${accessToken}` },
    });
    if (res.status === 401) throw new MeetingProviderError(operation, 'reconnect');
    if (!res.ok) throw this.failed(operation, res.status);
    const body = schema.safeParse(await json(res));
    if (!body.success) throw new MeetingProviderError(operation, 'unavailable');
    return body.data;
  }

  private async send(operation: string, url: string, init: RequestInit): Promise<Response> {
    try {
      return await this.fetcher(url, {
        ...init,
        redirect: 'error',
        signal: AbortSignal.timeout(ZOOM_TIMEOUT_MS),
      });
    } catch {
      throw new MeetingProviderError(operation, 'unavailable');
    }
  }

  private failed(operation: string, status: number): MeetingProviderError {
    if (status === 429) return new MeetingProviderError(operation, 'rate_limited');
    return new MeetingProviderError(operation, status >= 500 ? 'unavailable' : 'refused');
  }
}

const json = (res: Response): Promise<unknown> => res.json().catch(() => null);
