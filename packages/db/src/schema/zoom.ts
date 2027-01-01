import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  integer,
  pgEnum,
  pgTable,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sessions } from './auth';
import { id, instant, tenantId, timestamps } from './columns';
import { tenants } from './tenants';
import { tenantUsers } from './users';

export const zoomConnectionStatus = pgEnum('zoom_connection_status', [
  'connected',
  'needs_reconnect',
  'disconnected',
]);

/**
 * The institute's Zoom account (ADR 0011 §1). Tokens are not here: they are sealed in
 * `tenant_integrations` (kind `zoom`). Later tables refer to a row by id, so a disconnect keeps the
 * row and erases everything that says whose account it was.
 */
export const zoomConnections = pgTable(
  'zoom_connections',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    zoomUserId: text('zoom_user_id'),
    accountId: text('account_id'),
    email: text('email'),
    /** The plan: a paid (licensed) user can take registrations. Only those are saved. */
    licensed: boolean('licensed').notNull(),
    /** People in one meeting; null = Zoom did not say. */
    capacity: integer('capacity'),
    status: zoomConnectionStatus('status').notNull().default('connected'),
    connectedBy: uuid('connected_by').notNull(),
    connectedAt: instant('connected_at').notNull(),
    /** Last time Zoom gave us new tokens; the daily job keeps this under 30 days. */
    tokensRefreshedAt: instant('tokens_refreshed_at').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('zoom_connections_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('zoom_connections_one_active')
      .on(t.tenantId)
      .where(sql`${t.status} <> 'disconnected'`),
    // Deliberately global (allow-listed in the catalog check): a Zoom user serves one institute.
    uniqueIndex('zoom_connections_active_user_key')
      .on(t.zoomUserId)
      .where(sql`${t.status} <> 'disconnected'`),
    foreignKey({
      name: 'zoom_connections_connected_by_fk',
      columns: [t.tenantId, t.connectedBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check(
      'zoom_connections_erased',
      sql`(${t.status} = 'disconnected' and ${t.zoomUserId} is null and ${t.accountId} is null and ${t.email} is null and ${t.capacity} is null)
        or (${t.status} <> 'disconnected' and ${t.zoomUserId} is not null and ${t.accountId} is not null and ${t.email} is not null)`,
    ),
    check('zoom_connections_user_length', sql`char_length(${t.zoomUserId}) between 1 and 200`),
    check('zoom_connections_account_length', sql`char_length(${t.accountId}) between 1 and 200`),
    check('zoom_connections_email_length', sql`char_length(${t.email}) between 1 and 320`),
    check('zoom_connections_capacity_positive', sql`${t.capacity} > 0`),
  ],
);

/** One-time OAuth states (ADR 0011 §1). Only the SHA-256 of a state is stored. */
export const zoomOauthStates = pgTable(
  'zoom_oauth_states',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    stateHash: text('state_hash').notNull(),
    userId: uuid('user_id').notNull(),
    sessionId: uuid('session_id').notNull(),
    /** The institute address the owner started on: the session cookie exists only there. */
    returnHost: text('return_host').notNull(),
    expiresAt: instant('expires_at').notNull(),
    usedAt: instant('used_at'),
    createdAt: instant('created_at').notNull().defaultNow(),
  },
  (t) => [
    unique('zoom_oauth_states_tenant_id_id_key').on(t.tenantId, t.id),
    // Global: the callback looks a state up before any tenant is known.
    uniqueIndex('zoom_oauth_states_hash_key').on(t.stateHash),
    foreignKey({
      name: 'zoom_oauth_states_user_fk',
      columns: [t.tenantId, t.userId],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'zoom_oauth_states_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [sessions.tenantId, sessions.id],
    }).onDelete('cascade'),
    check('zoom_oauth_states_hash_format', sql`${t.stateHash} ~ '^[0-9a-f]{64}$'`),
    check(
      'zoom_oauth_states_host_format',
      sql`${t.returnHost} ~ '^[a-z0-9.-]+$' and char_length(${t.returnHost}) <= 253`,
    ),
    check('zoom_oauth_states_expires_after_created', sql`${t.expiresAt} > ${t.createdAt}`),
  ],
);
