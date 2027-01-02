import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import {
  MeetingProviderError,
  type MeetingConnection,
  type MeetingProvider,
  type MeetingSchedule,
  type MeetingState,
} from './meeting.provider';
import { ZOOM_TIMEOUT_MS } from './zoom.provider';

const API = 'https://api.zoom.us/v2';

/** The meeting half of {@link MeetingProvider}: what schedule, sync and join need. */
export type MeetingCalls = Pick<
  MeetingProvider,
  | 'createMeeting'
  | 'updateMeeting'
  | 'deleteMeeting'
  | 'getMeeting'
  | 'addRegistrant'
  | 'removeRegistrant'
>;

/** DI token for {@link MeetingCalls}. */
export const MEETING_CALLS = Symbol('MeetingCalls');

/** Where access tokens come from (`ZoomTokenService`). No other source is allowed. */
export interface ZoomAccessSource {
  access(
    tenantId: string,
    options?: { refreshedBefore?: Date },
  ): Promise<
    { kind: 'ok'; accessToken: string; connectionId: string } | { kind: 'none' | 'reconnect' }
  >;
}

const httpsUrl = z.url({ protocol: /^https$/ }).max(4096);
const meetingIdSchema = z.union([z.number().int().positive(), z.string().regex(/^[0-9]{1,20}$/)]);
const createdSchema = z.object({ id: meetingIdSchema });
const stateSchema = z.object({ start_url: httpsUrl, status: z.string().optional() });
const registrantSchema = z.object({
  registrant_id: z.string().min(1).max(200),
  join_url: httpsUrl,
});

/** Meeting settings of ADR 0011 §5: registration with approval, no mail to anybody. */
const SETTINGS = {
  approval_type: 1,
  registrants_confirmation_email: false,
  registrants_email_notification: false,
  join_before_host: false,
  waiting_room: false,
  allow_multiple_devices: false,
  meeting_authentication: false,
} as const;

const zoomTime = (at: Date) => at.toISOString().replace(/\.\d{3}Z$/, 'Z');

const scheduleFields = (topic: string, schedule: MeetingSchedule) => ({
  topic: topic.slice(0, 200),
  start_time: zoomTime(schedule.startAt),
  duration: schedule.durationMinutes,
  timezone: schedule.timezone,
});

/**
 * Meetings and registrants at Zoom. Built from Zoom's documentation; nothing here has talked to
 * Zoom yet. Errors carry an operation and a reason only: never a URL, a token or anything Zoom
 * answered, and no cause. Response bodies are parsed and dropped.
 */
export class ZoomMeetings implements MeetingCalls {
  constructor(
    private readonly tokens: ZoomAccessSource,
    private readonly now: () => Date,
    private readonly fetcher: typeof fetch = fetch,
  ) {}

  async createMeeting(input: {
    tenantId: string;
    connection: MeetingConnection;
    topic: string;
    schedule: MeetingSchedule;
  }): Promise<{ meetingId: string }> {
    const res = await this.call('createMeeting', input, 'POST', '/users/me/meetings', {
      ...scheduleFields(input.topic, input.schedule),
      type: 2,
      // Zoom allows 10 characters. Nobody types it: personal links carry it.
      password: randomBytes(8).toString('base64url').slice(0, 10),
      settings: SETTINGS,
    });
    return { meetingId: String((await this.read('createMeeting', res, createdSchema)).id) };
  }

  async updateMeeting(input: Parameters<MeetingCalls['updateMeeting']>[0]): Promise<void> {
    const res = await this.call(
      'updateMeeting',
      input,
      'PATCH',
      `/meetings/${encodeURIComponent(input.meetingId)}`,
      scheduleFields(input.topic, input.schedule),
    );
    this.ensureOk('updateMeeting', res);
  }

  async deleteMeeting(input: Parameters<MeetingCalls['deleteMeeting']>[0]): Promise<void> {
    const res = await this.call(
      'deleteMeeting',
      input,
      'DELETE',
      `/meetings/${encodeURIComponent(input.meetingId)}?schedule_for_reminder=false&cancel_meeting_reminder=false`,
    );
    if (res.status !== 404) this.ensureOk('deleteMeeting', res);
  }

  async getMeeting(input: Parameters<MeetingCalls['getMeeting']>[0]): Promise<MeetingState | null> {
    const res = await this.call(
      'getMeeting',
      input,
      'GET',
      `/meetings/${encodeURIComponent(input.meetingId)}`,
    );
    if (res.status === 404) return null;
    const body = await this.read('getMeeting', res, stateSchema);
    return { status: body.status === 'started' ? 'started' : 'waiting', hostUrl: body.start_url };
  }

  async addRegistrant(
    input: Parameters<MeetingCalls['addRegistrant']>[0],
  ): Promise<{ registrantId: string; joinUrl: string }> {
    const res = await this.call(
      'addRegistrant',
      input,
      'POST',
      `/meetings/${encodeURIComponent(input.meetingId)}/registrants`,
      {
        email: input.email,
        first_name: input.firstName,
        last_name: input.lastName,
        auto_approve: true,
      },
    );
    // Without a link the registration is no use to anybody (ADR 0011 §5, test 2).
    if (res.ok) {
      const body = registrantSchema.safeParse(await res.json().catch(() => null));
      if (!body.success) throw new MeetingProviderError('addRegistrant', 'refused');
      return { registrantId: body.data.registrant_id, joinUrl: body.data.join_url };
    }
    throw this.failed('addRegistrant', res.status);
  }

  async removeRegistrant(input: Parameters<MeetingCalls['removeRegistrant']>[0]): Promise<void> {
    const res = await this.call(
      'removeRegistrant',
      input,
      'DELETE',
      `/meetings/${encodeURIComponent(input.meetingId)}/registrants/${encodeURIComponent(input.registrantId)}`,
    );
    if (res.status !== 404) this.ensureOk('removeRegistrant', res);
  }

  /** One request with the institute's token; a 401 renews the token once. */
  private async call(
    operation: string,
    target: { tenantId: string; connection: MeetingConnection },
    method: string,
    path: string,
    body?: object,
  ): Promise<Response> {
    let res = await this.send(operation, await this.token(operation, target), method, path, body);
    if (res.status !== 401) return res;
    const token = await this.token(operation, target, this.now());
    res = await this.send(operation, token, method, path, body);
    if (res.status === 401) throw new MeetingProviderError(operation, 'reconnect');
    return res;
  }

  private async token(
    operation: string,
    target: { tenantId: string; connection: MeetingConnection },
    refreshedBefore?: Date,
  ): Promise<string> {
    const access = await this.tokens.access(target.tenantId, { refreshedBefore });
    // Another connection than the caller read: its meetings are not ours to touch.
    if (access.kind !== 'ok' || access.connectionId !== target.connection.connectionId)
      throw new MeetingProviderError(operation, 'reconnect');
    return access.accessToken;
  }

  private async send(
    operation: string,
    accessToken: string,
    method: string,
    path: string,
    body?: object,
  ): Promise<Response> {
    try {
      return await this.fetcher(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body ? { 'content-type': 'application/json' } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(ZOOM_TIMEOUT_MS),
      });
    } catch {
      throw new MeetingProviderError(operation, 'unavailable');
    }
  }

  private async read<S extends z.ZodType>(
    operation: string,
    res: Response,
    schema: S,
  ): Promise<z.output<S>> {
    this.ensureOk(operation, res);
    const body = schema.safeParse(await res.json().catch(() => null));
    if (!body.success) throw new MeetingProviderError(operation, 'unavailable');
    return body.data;
  }

  private ensureOk(operation: string, res: Response): void {
    if (!res.ok) throw this.failed(operation, res.status);
  }

  private failed(operation: string, status: number): MeetingProviderError {
    if (status === 429) return new MeetingProviderError(operation, 'rate_limited');
    if (status === 404) return new MeetingProviderError(operation, 'not_found');
    return new MeetingProviderError(operation, status >= 500 ? 'unavailable' : 'refused');
  }
}

const unavailable = (operation: string) =>
  Promise.reject(new MeetingProviderError(operation, 'unavailable'));

/** Production without a Zoom app: every call fails, nothing is faked. */
export const unconfiguredMeetingCalls: MeetingCalls = {
  createMeeting: () => unavailable('createMeeting'),
  updateMeeting: () => unavailable('updateMeeting'),
  deleteMeeting: () => unavailable('deleteMeeting'),
  getMeeting: () => unavailable('getMeeting'),
  addRegistrant: () => unavailable('addRegistrant'),
  removeRegistrant: () => unavailable('removeRegistrant'),
};
