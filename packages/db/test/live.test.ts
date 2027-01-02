import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../src/tenant';
import { connectAll, expectPgError, rows } from './support';

const DENIED = '42501';
import { createWorld, type World } from './tables';

/** LIV-03 (ADR 0011 §5-7): the rules of the live tables that the generated suite does not cover. */
const db = connectAll();
let A: World;

beforeAll(async () => {
  A = await createWorld(db.owner, 'l');
});

const inA = (query: ReturnType<typeof sql>) =>
  withTenant(db.app, A.tenantId, (tx) => tx.execute(query));

describe('live registrations', () => {
  it('a link exists exactly while the registration counts', async () => {
    const set = (change: ReturnType<typeof sql>) =>
      inA(sql`update live_registrants set ${change} where id = ${A.liveRegistrantId}`);
    // No link: cannot count as registered.
    await expectPgError(set(sql`state = 'registered', registrant_id = 'r'`), '23514');
    // Half a sealed value.
    await expectPgError(set(sql`link_ciphertext = '\\x00'::bytea`), '23514');
    await set(
      sql`state = 'registered', registrant_id = 'r', link_ciphertext = '\\x00'::bytea, link_nonce = '\\x00'::bytea, key_id = 'k'`,
    );
    // Being removed: the link has to go in the same statement.
    await expectPgError(set(sql`state = 'removing'`), '23514');
    await set(
      sql`state = 'removed', link_ciphertext = null, link_nonce = null, key_id = null, alias = null`,
    );
  });

  it('the app never deletes, and support cannot read a link or alias', async () => {
    for (const table of ['live_registrants', 'live_sessions', 'session_series'])
      await expectPgError(inA(sql.raw(`delete from ${table}`)), DENIED);
    for (const column of ['link_ciphertext', 'link_nonce', 'key_id', 'alias', 'registrant_id'])
      await expectPgError(
        withTenant(db.readonly, A.tenantId, (tx) =>
          tx.execute(sql.raw(`select ${column} from live_registrants`)),
        ),
        DENIED,
      );
  });
});

describe('live sessions and their dates', () => {
  it('is ready exactly when there is a meeting', async () => {
    const set = (change: ReturnType<typeof sql>) =>
      inA(sql`update live_sessions set ${change} where id = ${A.liveSessionId}`);
    await expectPgError(set(sql`meeting_state = 'ready'`), '23514');
    await expectPgError(set(sql`meeting_id = '123'`), '23514');
  });

  it('one session per date of a repeat, also after it was moved', async () => {
    const add = (at: string) =>
      inA(sql`insert into class_sessions (tenant_id, class_id, starts_at, duration_minutes, place, series_id)
        values (${A.tenantId}, ${A.classId}, ${at}, 60, 'online', ${A.seriesId})`);
    await add('2026-11-07T02:30:00Z');
    await inA(sql`update class_sessions set moved_from = starts_at, starts_at = '2026-11-08T02:30:00Z'
      where series_id = ${A.seriesId}`);
    await expectPgError(add('2026-11-07T02:30:00Z'), '23505');
  });

  it('a cancelled session stays cancelled', async () => {
    const set = (status: string) =>
      inA(sql`update class_sessions set status = ${status} where id = ${A.spareClassSessionId}`);
    await set('cancelled');
    await expectPgError(set('scheduled'), '23514');
  });

  it('the sweep lookup gives tenant ids only and only to the app', async () => {
    const found = await rows<Record<string, unknown>>(
      db.app,
      sql`select * from public.zoom_live_tenants()`,
    );
    for (const row of found) expect(Object.keys(row)).toEqual(['tenant_id']);
    await expectPgError(db.readonly.execute(sql`select * from public.zoom_live_tenants()`), DENIED);
  });
});
