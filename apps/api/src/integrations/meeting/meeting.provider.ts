import type { IncomingHttpHeaders } from 'node:http';

/**
 * A tenant's connected meeting account (Zoom user-managed OAuth app, ADR 0011 §1). Tokens are
 * stored encrypted and refreshed server-side; {@link MeetingProvider} receives a reference, never
 * raw tokens. Only {@link MeetingAuthProvider} handles tokens, for the one service that stores them.
 */
export interface MeetingConnection {
  provider: 'zoom';
  connectionId: string;
}

/**
 * One class on one date. A weekly class is many meetings (ADR 0011 §5), so there is no recurrence
 * here: a registration must never reach into a month that is not paid.
 */
export interface MeetingSchedule {
  /** UTC. */
  startAt: Date;
  durationMinutes: number;
  /** Shown to participants; ReMix classes are always Asia/Colombo. */
  timezone: 'Asia/Colombo';
}

export interface MeetingState {
  status: 'waiting' | 'started';
  /**
   * Host start link: whoever opens it is the host. Staff only, fetched per click, never stored or
   * logged, never shown to students.
   */
  hostUrl: string;
}

/** One visit: somebody who leaves and comes back, or uses two devices, has several. */
export interface MeetingVisit {
  /** The registration that was used, or null when the provider does not know it. */
  registrantId: string | null;
  /** The address the provider knows. Ours are random aliases; anything else is a stranger's. */
  email: string | null;
  joinedAt: Date;
  leftAt: Date;
}

/** The final list of an ended meeting. Not ready: ask again later, and mark nobody absent. */
export type MeetingVisits = { ready: false } | { ready: true; visits: MeetingVisit[] };

/** Facts from a webhook. All ids are the provider's, and claims until we find them in our tables. */
export type MeetingEvent =
  | { type: 'started' | 'ended'; hostId: string; meetingId: string; instanceId: string; at: Date }
  | {
      type: 'joined' | 'left';
      hostId: string;
      meetingId: string;
      /** A meeting that is ended and started again has two instances. */
      instanceId: string;
      /** One join of one device, inside this instance. */
      visitId: string;
      registrantId: string | null;
      email: string | null;
      at: Date;
    }
  /** The user removed the app. Ignore it when `at` is before the current connection. */
  | { type: 'deauthorized'; userId: string; accountId: string; at: Date };

export type MeetingWebhook =
  /** Not from the provider, or too old. Answer 401 and say nothing more. */
  | { kind: 'invalid' }
  /** The provider checks our address: answer 200 with exactly this body. */
  | { kind: 'challenge'; response: { plainToken: string; encryptedToken: string } }
  /** Genuine, but nothing we use. Answer 200. */
  | { kind: 'ignored' }
  | { kind: 'event'; event: MeetingEvent };

/**
 * `reconnect`: the connection is no longer accepted, only the owner can fix it. `not_found`: the
 * meeting is gone. `refused`: asking again will not help. The other two are worth a retry.
 */
export type MeetingErrorReason =
  'unavailable' | 'rate_limited' | 'reconnect' | 'not_found' | 'refused';

/** The provider refused or could not be reached. Never holds a token, code, name or URL. */
export class MeetingProviderError extends Error {
  constructor(
    operation: string,
    readonly reason: MeetingErrorReason,
  ) {
    super(`Meeting provider: ${operation} failed (${reason})`);
    this.name = 'MeetingProviderError';
  }
}

interface MeetingRef {
  tenantId: string;
  connection: MeetingConnection;
  meetingId: string;
}

/**
 * Live classes (Zoom, ADR 0011). Meetings require registration, so each paid student gets a
 * personal join link from `addRegistrant` and there is no shared link to leak. Failures reject with
 * {@link MeetingProviderError}.
 */
export interface MeetingProvider {
  /**
   * Not idempotent, because Zoom has no key for it: store the id at once. A lost answer leaves an
   * empty meeting that nobody is registered for.
   */
  createMeeting(input: {
    tenantId: string;
    connection: MeetingConnection;
    topic: string;
    schedule: MeetingSchedule;
  }): Promise<{ meetingId: string }>;
  /** New topic or time. Join links stay valid. */
  updateMeeting(input: MeetingRef & { topic: string; schedule: MeetingSchedule }): Promise<void>;
  /** Succeeds when the meeting is already gone. The provider sends no mail about it. */
  deleteMeeting(input: MeetingRef): Promise<void>;
  /** Null when the provider has no such meeting. */
  getMeeting(input: MeetingRef): Promise<MeetingState | null>;
  /**
   * `email` is a new random alias for every registration (ADR 0011 §3), never a real address. Not
   * idempotent: store the result at once. The provider sends no mail.
   */
  addRegistrant(
    input: MeetingRef & { firstName: string; lastName: string; email: string },
  ): Promise<{ registrantId: string; joinUrl: string }>;
  /** Succeeds when the registration is already gone. Somebody already inside stays inside. */
  removeRegistrant(input: MeetingRef & { registrantId: string }): Promise<void>;
  /** Everybody who was in one ended instance, or in the latest one when `instanceId` is null. */
  listVisits(input: MeetingRef & { instanceId: string | null }): Promise<MeetingVisits>;
  /** Check the signature over the raw bytes, and only then read what happened. */
  readWebhook(input: { rawBody: Buffer; headers: IncomingHttpHeaders }): MeetingWebhook;
}

/** DI token for {@link MeetingProvider}. */
export const MEETING_PROVIDER = Symbol('MeetingProvider');

/** Secrets. Seal them before they touch the database; never log them. */
export interface MeetingTokens {
  accessToken: string;
  /** Changes with every refresh: the old one stops working. */
  refreshToken: string;
  /** When the access token ends. */
  expiresAt: Date;
}

export interface MeetingAccount {
  userId: string;
  accountId: string;
  email: string;
  /** False = free plan: no registration, so it cannot be used for ReMix classes. */
  licensed: boolean;
  /** People in one meeting, or null when the provider did not say. */
  capacity: number | null;
}

/**
 * The OAuth side, used only by the service that stores the connection and holds its row lock
 * (ADR 0011 §2). Separate from {@link MeetingProvider} so that no other code can see a token.
 */
export interface MeetingAuthProvider {
  /** Where the owner's browser goes. The redirect address is fixed configuration, not an input. */
  authorizeUrl(input: { state: string }): string;
  exchangeCode(input: { code: string }): Promise<MeetingTokens>;
  /** Rejects with reason `reconnect` when the refresh token is no longer accepted. */
  refresh(input: { refreshToken: string }): Promise<MeetingTokens>;
  /** Succeeds when the token is already dead. */
  revoke(input: { accessToken: string }): Promise<void>;
  getAccount(input: { accessToken: string }): Promise<MeetingAccount>;
}

/** DI token for {@link MeetingAuthProvider}. */
export const MEETING_AUTH_PROVIDER = Symbol('MeetingAuthProvider');
