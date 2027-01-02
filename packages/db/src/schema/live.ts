import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgEnum,
  pgTable,
  smallint,
  text,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { classSessions } from './attendance';
import { bytea, id, instant, tenantId, timestamps } from './columns';
import { tenants } from './tenants';
import { students, tenantUsers } from './users';
import { zoomConnections } from './zoom';

/** `pending`: no meeting yet; `ready`: Zoom has it; `failed`: Zoom refused and we keep trying. */
export const liveMeetingState = pgEnum('live_meeting_state', ['pending', 'ready', 'failed']);

/**
 * `registered`: the link works; `removing`: the link is erased and Zoom still has to delete the
 * registrant; `removed`: gone at Zoom too.
 */
export const liveRegistrantState = pgEnum('live_registrant_state', [
  'registered',
  'removing',
  'removed',
]);

/**
 * LIV-02/03 — the Zoom side of one class session (ADR 0011 §5). A session with a row here is a live
 * class. The join link of a student is in `live_registrants`; no host link is stored anywhere.
 */
export const liveSessions = pgTable(
  'live_sessions',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    sessionId: uuid('session_id').notNull(),
    /** The connection the meeting was made with; null while there is no meeting. */
    connectionId: uuid('connection_id'),
    meetingId: text('meeting_id'),
    meetingState: liveMeetingState('meeting_state').notNull().default('pending'),
    /** What Zoom was last told, to notice a moved or longer class. */
    meetingStartsAt: instant('meeting_starts_at'),
    meetingDuration: smallint('meeting_duration'),
    /** Shown to students once the class is cancelled. */
    cancelReason: text('cancel_reason'),
    createdBy: uuid('created_by').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('live_sessions_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('live_sessions_tenant_session_key').on(t.tenantId, t.sessionId),
    foreignKey({
      name: 'live_sessions_session_fk',
      columns: [t.tenantId, t.sessionId],
      foreignColumns: [classSessions.tenantId, classSessions.id],
    }),
    foreignKey({
      name: 'live_sessions_connection_fk',
      columns: [t.tenantId, t.connectionId],
      foreignColumns: [zoomConnections.tenantId, zoomConnections.id],
    }),
    foreignKey({
      name: 'live_sessions_created_by_fk',
      columns: [t.tenantId, t.createdBy],
      foreignColumns: [tenantUsers.tenantId, tenantUsers.id],
    }),
    check(
      'live_sessions_meeting_together',
      sql`(${t.meetingId} is null and ${t.connectionId} is null and ${t.meetingStartsAt} is null and ${t.meetingDuration} is null and ${t.meetingState} <> 'ready')
        or (${t.meetingId} is not null and ${t.connectionId} is not null and ${t.meetingStartsAt} is not null and ${t.meetingDuration} is not null and ${t.meetingState} = 'ready')`,
    ),
    check('live_sessions_meeting_id_format', sql`${t.meetingId} ~ '^[0-9]{1,20}$'`),
    check('live_sessions_reason_length', sql`char_length(${t.cancelReason}) between 1 and 200`),
  ],
);

/**
 * LIV-03 — one registration per live class and student. The join link is sealed with the secret box
 * and names this session and student inside, so it cannot be moved to another row. The alias is
 * random and says nothing about the student (ADR 0011 §3).
 */
export const liveRegistrants = pgTable(
  'live_registrants',
  {
    id: id(),
    tenantId: tenantId().references(() => tenants.id, { onDelete: 'cascade' }),
    liveSessionId: uuid('live_session_id').notNull(),
    studentId: uuid('student_id').notNull(),
    registrantId: text('registrant_id'),
    alias: text('alias'),
    linkCiphertext: bytea('link_ciphertext'),
    linkNonce: bytea('link_nonce'),
    keyId: text('key_id'),
    state: liveRegistrantState('state').notNull(),
    ...timestamps(),
  },
  (t) => [
    unique('live_registrants_tenant_id_id_key').on(t.tenantId, t.id),
    uniqueIndex('live_registrants_tenant_live_student_key').on(
      t.tenantId,
      t.liveSessionId,
      t.studentId,
    ),
    index('live_registrants_tenant_student_idx').on(t.tenantId, t.studentId),
    foreignKey({
      name: 'live_registrants_live_session_fk',
      columns: [t.tenantId, t.liveSessionId],
      foreignColumns: [liveSessions.tenantId, liveSessions.id],
    }),
    foreignKey({
      name: 'live_registrants_student_fk',
      columns: [t.tenantId, t.studentId],
      foreignColumns: [students.tenantId, students.userId],
    }),
    check(
      'live_registrants_link_together',
      sql`(${t.linkCiphertext} is null) = (${t.linkNonce} is null) and (${t.linkCiphertext} is null) = (${t.keyId} is null)`,
    ),
    // A link exists exactly while the registration counts.
    check(
      'live_registrants_link_only_registered',
      sql`(${t.state} = 'registered') = (${t.linkCiphertext} is not null) and (${t.state} <> 'registered' or ${t.registrantId} is not null)`,
    ),
    check(
      'live_registrants_registrant_length',
      sql`char_length(${t.registrantId}) between 1 and 200`,
    ),
    check('live_registrants_alias_length', sql`char_length(${t.alias}) between 1 and 320`),
  ],
);
