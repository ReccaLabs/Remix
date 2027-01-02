import { Inject, Injectable } from '@nestjs/common';
import { eq, ne, sql } from 'drizzle-orm';
import { schema, withTenant, type Db, type Tx } from '@remix/db';
import { z } from 'zod';
import { CLOCK, type Clock } from '../../common/time/clock';
import {
  MEETING_AUTH_PROVIDER,
  MeetingProviderError,
  type MeetingAuthProvider,
  type MeetingTokens,
} from '../../integrations/meeting/meeting.provider';
import { SecretBox } from '../../integrations/secret-box';
import { AuditService } from '../audit/audit.service';
import { DB } from '../db/db.module';

const { tenantIntegrations, zoomConnections } = schema;

/** An access token with less than this left is renewed first. */
const EXPIRY_MARGIN_MS = 60_000;

/**
 * The sealed value. The box binds a secret to its tenant only, so it also says what it is and
 * which connection it belongs to, and both are checked after opening (ADR 0011 §2).
 */
const sealedSchema = z.strictObject({
  purpose: z.literal('zoom_tokens'),
  connectionId: z.uuid(),
  accessToken: z.string().min(1),
  refreshToken: z.string().min(1),
  expiresAt: z.iso.datetime(),
});

export type ZoomConnectionRow = typeof zoomConnections.$inferSelect;
type SecretRow = typeof tenantIntegrations.$inferSelect;

export type ZoomAccess =
  | { kind: 'ok'; accessToken: string; connectionId: string }
  /** No connection. */
  | { kind: 'none' }
  /** Zoom no longer accepts the tokens: only the owner can fix it. */
  | { kind: 'reconnect' };

/** The institute's connection that is not disconnected, if any. Call inside withTenant. */
export async function activeConnection(tx: Tx): Promise<ZoomConnectionRow | undefined> {
  const [row] = await tx
    .select()
    .from(zoomConnections)
    .where(ne(zoomConnections.status, 'disconnected'));
  return row;
}

/**
 * The only place that opens and writes Zoom tokens. Every change to the connection takes
 * {@link lock} first, so a refresh, a connect, a disconnect and a deauthorization never overlap,
 * in this process or in the worker.
 */
@Injectable()
export class ZoomTokenService {
  constructor(
    @Inject(DB) private readonly db: Db,
    @Inject(CLOCK) private readonly clock: Clock,
    @Inject(MEETING_AUTH_PROVIDER) private readonly auth: MeetingAuthProvider,
    private readonly secrets: SecretBox,
    private readonly audit: AuditService,
  ) {}

  /** `SELECT … FOR UPDATE` on the institute's Zoom secret row, creating it empty first. */
  async lock(tx: Tx, tenantId: string): Promise<SecretRow> {
    await tx.execute(sql`insert into tenant_integrations (tenant_id, kind, config)
      values (${tenantId}, 'zoom', '{}'::jsonb) on conflict do nothing`);
    const [row] = await tx
      .select()
      .from(tenantIntegrations)
      .where(eq(tenantIntegrations.kind, 'zoom'))
      .for('update');
    if (!row) throw new Error('Zoom secret row is missing');
    return row;
  }

  async save(
    tx: Tx,
    tenantId: string,
    row: SecretRow,
    connectionId: string,
    tokens: MeetingTokens,
  ): Promise<void> {
    const sealed: z.output<typeof sealedSchema> = {
      purpose: 'zoom_tokens',
      connectionId,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      expiresAt: tokens.expiresAt.toISOString(),
    };
    await tx
      .update(tenantIntegrations)
      .set(this.secrets.seal(tenantId, JSON.stringify(sealed)))
      .where(eq(tenantIntegrations.id, row.id));
  }

  /**
   * Erase everything that says whose account this was: tokens, email and Zoom ids. The connection
   * row stays, as do class sessions and attendance. Call with {@link lock} held.
   */
  async erase(tx: Tx, row: SecretRow, connectionId: string): Promise<void> {
    await tx
      .update(tenantIntegrations)
      .set({ secretCiphertext: null, secretNonce: null, keyId: null })
      .where(eq(tenantIntegrations.id, row.id));
    await tx
      .update(zoomConnections)
      .set({
        status: 'disconnected',
        zoomUserId: null,
        accountId: null,
        email: null,
        capacity: null,
      })
      .where(eq(zoomConnections.id, connectionId));
  }

  /** Null when nothing is stored. Throws when the value cannot be opened or belongs elsewhere. */
  open(tenantId: string, row: SecretRow, connectionId: string): MeetingTokens | null {
    if (!row.secretCiphertext || !row.secretNonce || !row.keyId) return null;
    const sealed = sealedSchema.safeParse(
      parseJson(
        this.secrets.open(tenantId, {
          secretCiphertext: row.secretCiphertext,
          secretNonce: row.secretNonce,
          keyId: row.keyId,
        }),
      ),
    ).data;
    // No detail: a parse error would quote the plain text.
    if (!sealed || sealed.connectionId !== connectionId)
      throw new Error('Invalid Zoom token envelope');
    return {
      accessToken: sealed.accessToken,
      refreshToken: sealed.refreshToken,
      expiresAt: new Date(sealed.expiresAt),
    };
  }

  /**
   * A working access token, renewed under the row lock when it is about to end, or when the tokens
   * are older than `refreshedBefore`. Whoever waited for the lock finds the new tokens and does not
   * ask Zoom again. Provider failures other than a dead grant reject and change nothing.
   */
  async access(tenantId: string, options: { refreshedBefore?: Date } = {}): Promise<ZoomAccess> {
    return withTenant(this.db, tenantId, async (tx): Promise<ZoomAccess> => {
      const secret = await this.lock(tx, tenantId);
      const connection = await activeConnection(tx);
      if (!connection) return { kind: 'none' };
      if (connection.status === 'needs_reconnect') return { kind: 'reconnect' };
      const tokens = this.open(tenantId, secret, connection.id);
      const now = this.clock.now();
      const old =
        options.refreshedBefore !== undefined &&
        connection.tokensRefreshedAt < options.refreshedBefore;
      if (tokens && !old && tokens.expiresAt.getTime() - now.getTime() > EXPIRY_MARGIN_MS)
        return { kind: 'ok', accessToken: tokens.accessToken, connectionId: connection.id };

      let next: MeetingTokens | null = null;
      if (tokens) {
        try {
          next = await this.auth.refresh({ refreshToken: tokens.refreshToken });
        } catch (error) {
          if (!(error instanceof MeetingProviderError) || error.reason !== 'reconnect')
            throw error;
        }
      }
      if (!next) {
        // Returned, not thrown, so that the new state is committed.
        await tx
          .update(zoomConnections)
          .set({ status: 'needs_reconnect' })
          .where(eq(zoomConnections.id, connection.id));
        await this.audit.record(tx, tenantId, {
          action: 'settings.zoom_needs_reconnect',
          actorId: null,
          actorKind: 'system',
          entity: 'zoom_connection',
          entityId: connection.id,
          at: now,
        });
        return { kind: 'reconnect' };
      }
      await this.save(tx, tenantId, secret, connection.id, next);
      await tx
        .update(zoomConnections)
        .set({ tokensRefreshedAt: now })
        .where(eq(zoomConnections.id, connection.id));
      return { kind: 'ok', accessToken: next.accessToken, connectionId: connection.id };
    });
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
