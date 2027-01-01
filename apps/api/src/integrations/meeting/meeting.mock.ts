import type { IncomingHttpHeaders } from 'node:http';
import { CallRecorder } from '../recorder';
import {
  MeetingProviderError,
  type MeetingAccount,
  type MeetingAuthProvider,
  type MeetingConnection,
  type MeetingProvider,
  type MeetingSchedule,
  type MeetingState,
  type MeetingTokens,
  type MeetingVisit,
  type MeetingVisits,
  type MeetingWebhook,
} from './meeting.provider';
import { readZoomWebhook } from './zoom-webhook';

/** Public on purpose: lets tests and local tools sign a webhook. Never accepted by the real adapter. */
export const MOCK_MEETING_WEBHOOK_SECRET = 'mock-webhook-secret-token';

type Method =
  | 'createMeeting'
  | 'updateMeeting'
  | 'deleteMeeting'
  | 'getMeeting'
  | 'addRegistrant'
  | 'removeRegistrant'
  | 'listVisits'
  | 'exchangeCode'
  | 'refresh'
  | 'revoke'
  | 'getAccount';

interface MeetingRef {
  tenantId: string;
  connection: MeetingConnection;
  meetingId: string;
}

interface MockMeeting {
  topic: string;
  schedule: MeetingSchedule;
  status: MeetingState['status'];
  /** Registrant id → alias address. */
  registrants: Map<string, string>;
}

/**
 * In-memory {@link MeetingProvider} and {@link MeetingAuthProvider}. Like Zoom it makes a second
 * meeting when asked twice, and a refresh kills the tokens before it. Meetings belong to a tenant
 * **and** a connection.
 */
export class MockMeetingProvider
  extends CallRecorder<Method>
  implements MeetingProvider, MeetingAuthProvider
{
  /** Meetings that exist, by id. */
  readonly meetings = new Map<string, MockMeeting & { owner: string }>();

  /** What {@link getAccount} answers. */
  account: MeetingAccount = {
    userId: 'mock-zoom-user',
    accountId: 'mock-zoom-account',
    email: 'teacher@example.invalid',
    licensed: true,
    capacity: 100,
  };

  /** Tokens that still work. */
  private tokens: MeetingTokens | null = null;
  private readonly visits = new Map<string, MeetingVisit[]>();
  /** Counts ids up, so that two things never share one. */
  private serial = 0;

  constructor(private readonly now: () => number = Date.now) {
    super();
  }

  /** The host starts or stops the meeting. */
  setStatus(meetingId: string, status: MeetingState['status']): void {
    const meeting = this.meetings.get(meetingId);
    if (!meeting) throw new Error('No such mock meeting');
    meeting.status = status;
  }

  /** The final list of a meeting. Until this is called the list is "not ready". */
  setVisits(meetingId: string, visits: MeetingVisit[], instanceId: string | null = null): void {
    this.visits.set(`${meetingId}:${instanceId ?? ''}`, visits);
  }

  async createMeeting(input: {
    tenantId: string;
    connection: MeetingConnection;
    topic: string;
    schedule: MeetingSchedule;
  }): Promise<{ meetingId: string }> {
    await this.record('createMeeting', input);
    assertSchedule(input.schedule);
    const meetingId = String(9_000_000_000 + ++this.serial);
    this.meetings.set(meetingId, {
      owner: ownerOf(input),
      topic: input.topic,
      schedule: input.schedule,
      status: 'waiting',
      registrants: new Map(),
    });
    return { meetingId };
  }

  async updateMeeting(
    input: MeetingRef & { topic: string; schedule: MeetingSchedule },
  ): Promise<void> {
    await this.record('updateMeeting', input);
    assertSchedule(input.schedule);
    Object.assign(this.mustFind('updateMeeting', input), {
      topic: input.topic,
      schedule: input.schedule,
    });
  }

  async deleteMeeting(input: MeetingRef): Promise<void> {
    await this.record('deleteMeeting', input);
    if (this.find(input)) this.meetings.delete(input.meetingId);
  }

  async getMeeting(input: MeetingRef): Promise<MeetingState | null> {
    await this.record('getMeeting', input);
    const meeting = this.find(input);
    if (!meeting) return null;
    return {
      status: meeting.status,
      hostUrl: `https://meeting.mock.invalid/s/${input.meetingId}?zak=mock-${++this.serial}`,
    };
  }

  async addRegistrant(
    input: MeetingRef & { firstName: string; lastName: string; email: string },
  ): Promise<{ registrantId: string; joinUrl: string }> {
    await this.record('addRegistrant', input);
    const meeting = this.mustFind('addRegistrant', input);
    const registrantId = `mock-registrant-${++this.serial}`;
    meeting.registrants.set(registrantId, input.email);
    return {
      registrantId,
      joinUrl: `https://meeting.mock.invalid/w/${input.meetingId}?tk=${registrantId}`,
    };
  }

  async removeRegistrant(input: MeetingRef & { registrantId: string }): Promise<void> {
    await this.record('removeRegistrant', input);
    this.find(input)?.registrants.delete(input.registrantId);
  }

  async listVisits(input: MeetingRef & { instanceId: string | null }): Promise<MeetingVisits> {
    await this.record('listVisits', input);
    this.mustFind('listVisits', input);
    const visits = this.visits.get(`${input.meetingId}:${input.instanceId ?? ''}`);
    return visits ? { ready: true, visits } : { ready: false };
  }

  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): MeetingWebhook {
    return readZoomWebhook(input.rawBody, input.headers, MOCK_MEETING_WEBHOOK_SECRET, this.now());
  }

  authorizeUrl(input: { state: string }): string {
    return `https://meeting.mock.invalid/oauth/authorize?state=${encodeURIComponent(input.state)}`;
  }

  async exchangeCode(input: { code: string }): Promise<MeetingTokens> {
    await this.record('exchangeCode', input);
    return this.issue();
  }

  async refresh(input: { refreshToken: string }): Promise<MeetingTokens> {
    await this.record('refresh', input);
    if (this.tokens?.refreshToken !== input.refreshToken)
      throw new MeetingProviderError('refresh', 'reconnect');
    return this.issue();
  }

  async revoke(input: { accessToken: string }): Promise<void> {
    await this.record('revoke', input);
    if (this.tokens?.accessToken === input.accessToken) this.tokens = null;
  }

  async getAccount(input: { accessToken: string }): Promise<MeetingAccount> {
    await this.record('getAccount', input);
    if (this.tokens?.accessToken !== input.accessToken)
      throw new MeetingProviderError('getAccount', 'reconnect');
    return this.account;
  }

  private issue(): MeetingTokens {
    const n = ++this.serial;
    this.tokens = {
      accessToken: `mock-access-${n}`,
      refreshToken: `mock-refresh-${n}`,
      expiresAt: new Date(this.now() + 3_600_000),
    };
    return this.tokens;
  }

  private find(input: MeetingRef): MockMeeting | null {
    const meeting = this.meetings.get(input.meetingId);
    return meeting?.owner === ownerOf(input) ? meeting : null;
  }

  private mustFind(operation: string, input: MeetingRef): MockMeeting {
    const meeting = this.find(input);
    if (!meeting) throw new MeetingProviderError(operation, 'not_found');
    return meeting;
  }
}

const ownerOf = (input: { tenantId: string; connection: MeetingConnection }) =>
  `${input.tenantId}:${input.connection.connectionId}`;

function assertSchedule({ startAt, durationMinutes }: MeetingSchedule): void {
  if (!Number.isInteger(durationMinutes) || durationMinutes < 1)
    throw new RangeError('durationMinutes must be a positive integer');
  if (Number.isNaN(startAt.getTime())) throw new RangeError('startAt must be a real date');
}
