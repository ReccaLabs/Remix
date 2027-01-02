import { createHash, randomBytes } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, gt, isNotNull, isNull, lt, or, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import {
  completeZoomConnectSchema,
  type CompleteZoomConnectRequest,
  type StartZoomConnectResponse,
  type ZoomConnection,
} from '@remix/types/api';
import type { z } from 'zod';
import type { AuthSession } from '../../common/auth/session-authenticator';
import { AppException } from '../../common/errors/app-exception';
import { CLOCK, type Clock } from '../../common/time/clock';
import { MEETING_CALLS, type MeetingCalls } from '../../integrations/meeting/zoom-meetings';
import { APP_CONFIG, type AppConfig } from '../../config/config';
import { zoomAvailable } from '../../integrations/meeting/meeting.module';
import {
  MEETING_AUTH_PROVIDER,
  MeetingProviderError,
  type MeetingAccount,
  type MeetingAuthProvider,
  type MeetingEvent,
  type MeetingTokens,
} from '../../integrations/meeting/meeting.provider';
import { AuditService } from '../audit/audit.service';
import { actor, validation } from '../classes/class-support';
import { DB } from '../db/db.module';
import { eraseZoomData, lockLive, upcomingMeetings, upcomingZoomClasses } from '../live/live-data';
import { LiveQueue } from '../live/live-queue';
import { activeConnection, ZoomTokenService } from './zoom-tokens.service';

const { zoomConnections, zoomOauthStates } = schema;

export const ZOOM_STATE_TTL_MS = 10 * 60 * 1000;

export const stateHash = (state: string) => createHash('sha256').update(state).digest('hex');

const unavailable = () =>
  new AppException('MEETING_PROVIDER_UNAVAILABLE', 503, 'Zoom is not available. Try again.');
const connectedElsewhere = () =>
  new AppException('CONFLICT', 409, 'This Zoom account is connected to another institute');
const alreadyConnected = () =>
  new AppException('CONFLICT', 409, 'Disconnect the current Zoom account first');

/** LIV-01/09, SET-04 — the institute's Zoom connection (ADR 0011 §1–2). */
@Injectable()
export class ZoomConnectionService {
  private readonly logger = new Logger('Zoom');

  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(MEETING_AUTH_PROVIDER) private readonly auth: MeetingAuthProvider,
    private readonly tokens: ZoomTokenService,
    private readonly audit: AuditService,
    @Inject(MEETING_CALLS) private readonly meetings: MeetingCalls,
    private readonly live: LiveQueue,
  ) {}

  get(tenantId: string): Promise<ZoomConnection> {
    return withTenant(this.db, tenantId, (tx) => this.read(tx));
  }

  /** A new one-time state. `host` is the institute address the owner is on. */
  async start(
    tenantId: string,
    session: AuthSession,
    host: string,
  ): Promise<StartZoomConnectResponse> {
    this.assertOwnSession(session);
    if (!zoomAvailable(this.config)) throw unavailable();
    const state = randomBytes(32).toString('base64url');
    const now = this.clock.now();
    await withTenant(this.db, tenantId, async (tx) => {
      await this.tokens.lock(tx, tenantId);
      if ((await activeConnection(tx))?.status === 'connected') throw alreadyConnected();
      await tx
        .delete(zoomOauthStates)
        .where(or(lt(zoomOauthStates.expiresAt, now), isNotNull(zoomOauthStates.usedAt)));
      await tx.execute(sql`insert into zoom_oauth_states
        (tenant_id, state_hash, user_id, session_id, return_host, expires_at, created_at)
        values (${tenantId}, ${stateHash(state)}, ${session.userId}, ${session.sessionId}, ${host},
          ${new Date(now.getTime() + ZOOM_STATE_TTL_MS).toISOString()}, ${now.toISOString()})`);
    });
    return { authorizeUrl: this.auth.authorizeUrl({ state }) };
  }

  async complete(
    tenantId: string,
    session: AuthSession,
    body: z.output<typeof completeZoomConnectSchema> | CompleteZoomConnectRequest,
  ): Promise<ZoomConnection> {
    this.assertOwnSession(session);
    if (!zoomAvailable(this.config)) throw unavailable();
    // Used up and committed before Zoom is asked: a state works once, also when the rest fails.
    await this.consume(tenantId, session, body.state);
    const { tokens, account } = await this.exchange(body.code);

    // One Zoom user serves one institute. The new tokens are dropped, not revoked: revoking could
    // also end the other institute's grant (ADR 0011 §1).
    const other = await this.tenantOfUser(account.userId);
    if (other && other !== tenantId) throw connectedElsewhere();
    if (!account.licensed) {
      await this.auth.revoke({ accessToken: tokens.accessToken }).catch(() => undefined);
      throw validation(
        'account',
        'A free (Basic) Zoom account cannot register students. Use a paid Zoom plan.',
      );
    }

    try {
      const connection = await withTenant(this.db, tenantId, (tx) =>
        this.store(tx, tenantId, session, tokens, account),
      );
      // Meetings and registrations of classes that were scheduled before.
      await this.live.connected(tenantId);
      return connection;
    } catch (error) {
      // Another institute connected the same Zoom user a moment ago.
      if (postgresCode(error) === '23505') throw connectedElsewhere();
      throw error;
    }
  }

  /** LIV-09. Our side is erased whether or not Zoom answers. */
  async disconnect(
    tenantId: string,
    session: AuthSession,
    upcomingClasses: number,
  ): Promise<ZoomConnection> {
    this.assertOwnSession(session);
    return withTenant(this.db, tenantId, async (tx) => {
      await lockLive(tx, tenantId);
      if (upcomingClasses !== (await upcomingZoomClasses(tx, this.clock.now())))
        throw new AppException('CONFLICT', 409, 'The number of upcoming classes has changed');
      // Before the token lock is taken: each call reads the token under that lock itself.
      await this.deleteMeetings(tx, tenantId);
      const secret = await this.tokens.lock(tx, tenantId);
      const connection = await activeConnection(tx);
      await tx.delete(zoomOauthStates);
      if (!connection) return this.read(tx);

      // Inside the lock, so that no refresh can create tokens behind our back.
      try {
        let current = this.tokens.open(tenantId, secret, connection.id);
        if (current && current.expiresAt.getTime() <= this.clock.now().getTime())
          current = await this.auth.refresh({ refreshToken: current.refreshToken });
        if (current) await this.auth.revoke({ accessToken: current.accessToken });
      } catch {
        this.logger.warn({ tenantId }, 'Zoom did not confirm the revoke; erasing anyway');
      }
      await this.tokens.erase(tx, secret, connection.id);
      await eraseZoomData(tx);
      await this.audit.record(tx, tenantId, {
        ...actor(session, this.clock.now()),
        action: 'settings.zoom_disconnect',
        entity: 'zoom_connection',
        entityId: connection.id,
      });
      return this.read(tx);
    });
  }

  /**
   * The owner removed the app inside Zoom: the same erase, without calling Zoom. Safe to repeat,
   * and a copy of an old event cannot undo a newer connection.
   */
  async deauthorize(event: Extract<MeetingEvent, { type: 'deauthorized' }>): Promise<void> {
    const tenantId = await this.tenantOfUser(event.userId);
    if (!tenantId) return;
    await withTenant(this.db, tenantId, async (tx) => {
      await lockLive(tx, tenantId);
      const secret = await this.tokens.lock(tx, tenantId);
      const connection = await activeConnection(tx);
      if (connection?.zoomUserId !== event.userId || event.at < connection.connectedAt) return;
      await this.tokens.erase(tx, secret, connection.id);
      await eraseZoomData(tx);
      await tx.delete(zoomOauthStates);
      await this.audit.record(tx, tenantId, {
        action: 'settings.zoom_deauthorized',
        actorId: null,
        actorKind: 'system',
        entity: 'zoom_connection',
        entityId: connection.id,
        at: this.clock.now(),
      });
    });
  }

  /** Where the callback sends the browser, or null when ReMix does not know the state. */
  async returnHost(state: string): Promise<string | null> {
    const hash = stateHash(state);
    const found = await this.db.execute<{ tenant_id: string }>(
      sql`select tenant_id from public.zoom_state_tenant(${hash})`,
    );
    const tenantId = found.rows[0]?.tenant_id;
    if (!tenantId) return null;
    return withTenant(this.db, tenantId, async (tx) => {
      const [row] = await tx
        .select({ host: zoomOauthStates.returnHost })
        .from(zoomOauthStates)
        .where(eq(zoomOauthStates.stateHash, hash));
      return row?.host ?? null;
    });
  }

  /** Same institute (RLS), same person, same session, not used, not expired. */
  private async consume(tenantId: string, session: AuthSession, state: string): Promise<void> {
    const now = this.clock.now();
    const used = await withTenant(this.db, tenantId, (tx) =>
      tx
        .update(zoomOauthStates)
        .set({ usedAt: now })
        .where(
          and(
            eq(zoomOauthStates.stateHash, stateHash(state)),
            eq(zoomOauthStates.userId, session.userId),
            eq(zoomOauthStates.sessionId, session.sessionId),
            isNull(zoomOauthStates.usedAt),
            gt(zoomOauthStates.expiresAt, now),
          ),
        )
        .returning({ id: zoomOauthStates.id }),
    );
    if (used.length === 0)
      throw validation('state', 'This Zoom request has expired. Start again from Settings.');
  }

  private async exchange(
    code: string,
  ): Promise<{ tokens: MeetingTokens; account: MeetingAccount }> {
    try {
      const tokens = await this.auth.exchangeCode({ code });
      const account = await this.auth.getAccount({ accessToken: tokens.accessToken });
      return { tokens, account };
    } catch (error) {
      if (!(error instanceof MeetingProviderError)) throw error;
      // The message holds the operation and a reason only.
      this.logger.warn(error.message);
      if (error.reason === 'refused' || error.reason === 'reconnect')
        throw validation('code', 'Zoom did not accept the request. Start again from Settings.');
      throw unavailable();
    }
  }

  private async store(
    tx: Tx,
    tenantId: string,
    session: AuthSession,
    tokens: MeetingTokens,
    account: MeetingAccount,
  ): Promise<ZoomConnection> {
    await lockLive(tx, tenantId);
    const secret = await this.tokens.lock(tx, tenantId);
    let existing = await activeConnection(tx);
    if (existing && existing.zoomUserId !== account.userId) {
      if (existing.status === 'connected') throw alreadyConnected();
      // Reconnecting with another Zoom user: the old one's data goes.
      await this.tokens.erase(tx, secret, existing.id);
      await eraseZoomData(tx);
      existing = undefined;
    }
    const now = this.clock.now();
    const values = {
      accountId: account.accountId,
      email: account.email,
      licensed: account.licensed,
      capacity: account.capacity,
      connectedBy: session.userId,
      connectedAt: now,
      tokensRefreshedAt: now,
    };
    let id = existing?.id;
    if (id) {
      await tx
        .update(zoomConnections)
        .set({ ...values, status: 'connected' })
        .where(eq(zoomConnections.id, id));
    } else {
      // Named columns only: Drizzle would also insert `id` and `status`, which are not granted.
      const inserted = await tx.execute<{ id: string }>(sql`insert into zoom_connections
        (tenant_id, zoom_user_id, account_id, email, licensed, capacity, connected_by, connected_at, tokens_refreshed_at)
        values (${tenantId}, ${account.userId}, ${values.accountId}, ${values.email}, ${values.licensed},
          ${values.capacity}, ${session.userId}, ${now.toISOString()}, ${now.toISOString()})
        returning id`);
      id = inserted.rows[0]?.id;
    }
    if (!id) throw new Error('Zoom connection was not saved');
    await this.tokens.save(tx, tenantId, secret, id, tokens);
    await this.audit.record(tx, tenantId, {
      ...actor(session, now),
      action: 'settings.zoom_connect',
      entity: 'zoom_connection',
      entityId: id,
    });
    return this.read(tx);
  }

  private async read(tx: Tx): Promise<ZoomConnection> {
    const row = await activeConnection(tx);
    if (!row || row.status === 'disconnected' || row.email === null)
      return { state: 'not_connected', available: zoomAvailable(this.config) };
    return {
      state: row.status,
      email: row.email,
      capacity: row.capacity,
      connectedAt: row.connectedAt.toISOString(),
      upcomingClasses: await upcomingZoomClasses(tx, this.clock.now()),
    };
  }

  /**
   * LIV-09 — our meetings are removed from the teacher's Zoom list. Best effort: when Zoom does
   * not answer, ReMix still forgets them.
   */
  private async deleteMeetings(tx: Tx, tenantId: string): Promise<void> {
    for (const { meetingId, connectionId } of await upcomingMeetings(tx, this.clock.now())) {
      if (!meetingId || !connectionId) continue;
      try {
        await this.meetings.deleteMeeting({
          tenantId,
          connection: { provider: 'zoom', connectionId },
          meetingId,
        });
      } catch (error) {
        this.logger.warn({ tenantId }, 'Zoom did not delete a meeting');
        // Refused is about this meeting only; anything else will fail for the next one too.
        if (!(error instanceof MeetingProviderError) || error.reason !== 'refused') return;
      }
    }
  }

  private async tenantOfUser(zoomUserId: string): Promise<string | null> {
    const found = await this.db.execute<{ tenant_id: string }>(
      sql`select tenant_id from public.zoom_user_tenant(${zoomUserId})`,
    );
    return found.rows[0]?.tenant_id ?? null;
  }

  /** Platform staff looking around as the owner must not attach or remove a Zoom account. */
  private assertOwnSession(session: AuthSession): void {
    if (session.impersonatedBy) throw new AppException('FORBIDDEN', 403);
  }
}

function postgresCode(error: unknown): string | undefined {
  for (let depth = 0; depth < 5 && error && typeof error === 'object'; depth++) {
    if ('code' in error && typeof error.code === 'string') return error.code;
    error = 'cause' in error ? error.cause : undefined;
  }
  return undefined;
}
