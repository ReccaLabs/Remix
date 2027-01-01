import { createHash, randomUUID } from 'node:crypto';
import { sql } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../src/tenant';
import { connectAll, expectPgError, PERMISSION_DENIED, rows } from './support';
import { createWorld, type World } from './tables';

/** LIV-01 (ADR 0011 §1): the rules of the Zoom tables that the generated suite does not cover. */
const db = connectAll();
let A: World;
let B: World;

beforeAll(async () => {
  [A, B] = await Promise.all([createWorld(db.owner, 'a'), createWorld(db.owner, 'b')]);
});

const connect = (w: World, zoomUser: string) =>
  withTenant(db.app, w.tenantId, async (tx) => {
    const [row] = await rows<{ id: string }>(
      tx,
      sql`insert into zoom_connections (tenant_id, zoom_user_id, account_id, email, licensed, connected_by, connected_at, tokens_refreshed_at)
        values (${w.tenantId}, ${zoomUser}, 'account', 'teacher@example.invalid', true, ${w.staffUserId}, now(), now() - interval '40 days')
        returning id`,
    );
    return row!.id;
  });
const erase = (w: World, id: string) =>
  withTenant(db.app, w.tenantId, (tx) =>
    tx.execute(sql`update zoom_connections set status = 'disconnected', zoom_user_id = null,
      account_id = null, email = null, capacity = null where id = ${id}`),
  );
const lookup = async (query: ReturnType<typeof sql>) =>
  (await rows<{ tenant_id: string }>(db.app, query)).map((r) => r.tenant_id);
const byUser = (user: string) => lookup(sql`select tenant_id from public.zoom_user_tenant(${user})`);

describe('zoom_connections', () => {
  it('one Zoom user serves one institute at a time, and one institute one account', async () => {
    const user = `user-${randomUUID()}`;
    const id = await connect(A, user);
    await expectPgError(connect(B, user), '23505');
    await expectPgError(connect(A, `other-${randomUUID()}`), '23505');
    expect(await byUser(user)).toEqual([A.tenantId]);
    // Without a tenant the function gives an id and the table itself stays empty.
    expect(await rows(db.app, sql`select * from zoom_connections`)).toEqual([]);

    await erase(A, id);
    expect(await byUser(user)).toEqual([]);
    const next = await connect(B, user);
    expect(await byUser(user)).toEqual([B.tenantId]);
    await erase(B, next);
  });

  it('keeps its Zoom user for life, and stays disconnected', async () => {
    const id = await connect(A, `user-${randomUUID()}`);
    await expectPgError(
      withTenant(db.app, A.tenantId, (tx) =>
        tx.execute(sql`update zoom_connections set zoom_user_id = 'someone-else' where id = ${id}`),
      ),
      '23514',
    );
    await erase(A, id);
    await expectPgError(
      withTenant(db.app, A.tenantId, (tx) =>
        tx.execute(sql`update zoom_connections set status = 'connected', zoom_user_id = 'u',
          account_id = 'a', email = 'e' where id = ${id}`),
      ),
      '23514',
    );
  });

  it('a disconnected row cannot keep an email, and an active one cannot lose it', async () => {
    const id = await connect(A, `user-${randomUUID()}`);
    for (const change of [sql`status = 'disconnected'`, sql`email = null`])
      await expectPgError(
        withTenant(db.app, A.tenantId, (tx) =>
          tx.execute(sql`update zoom_connections set ${change} where id = ${id}`),
        ),
        '23514',
      );
    await erase(A, id);
  });

  it('is never deleted by the app', async () => {
    await expectPgError(
      withTenant(db.app, A.tenantId, (tx) => tx.execute(sql`delete from zoom_connections`)),
      '42501',
      PERMISSION_DENIED,
    );
  });

  it('the daily fan-out names only connected institutes with old tokens', async () => {
    const id = await connect(A, `user-${randomUUID()}`);
    const old = (days: number) =>
      lookup(
        sql`select tenant_id from public.zoom_refresh_tenants(now() - make_interval(days => ${days}))`,
      );
    expect(await old(30)).toContain(A.tenantId);
    expect(await old(60)).not.toContain(A.tenantId);
    await withTenant(db.app, A.tenantId, (tx) =>
      tx.execute(sql`update zoom_connections set status = 'needs_reconnect' where id = ${id}`),
    );
    expect(await old(30)).not.toContain(A.tenantId);
    await erase(A, id);
  });
});

describe('zoom_oauth_states', () => {
  const hash = createHash('sha256').update(randomUUID()).digest('hex');

  it('is found by its exact hash only, and the readonly role never sees a hash', async () => {
    await withTenant(db.app, A.tenantId, (tx) =>
      tx.execute(sql`insert into zoom_oauth_states (tenant_id, state_hash, user_id, session_id, return_host, expires_at)
        values (${A.tenantId}, ${hash}, ${A.staffUserId}, ${A.sessionId}, 'kamal.remix.lk', now() + interval '10 minutes')`),
    );
    const find = (value: string) =>
      lookup(sql`select tenant_id from public.zoom_state_tenant(${value})`);
    expect(await find(hash)).toEqual([A.tenantId]);
    expect(await find(hash.slice(0, 63))).toEqual([]);
    expect(await find('%')).toEqual([]);
    await expectPgError(
      withTenant(db.readonly, A.tenantId, (tx) =>
        tx.execute(sql`select state_hash from zoom_oauth_states`),
      ),
      '42501',
      PERMISSION_DENIED,
    );
  });

  it('only the time of use can change', async () => {
    for (const change of [sql`expires_at = now() + interval '1 day'`, sql`user_id = user_id`])
      await expectPgError(
        withTenant(db.app, A.tenantId, (tx) =>
          tx.execute(sql`update zoom_oauth_states set ${change}`),
        ),
        '42501',
        PERMISSION_DENIED,
      );
  });

  it('neither function can be run by the readonly role', async () => {
    for (const call of [
      sql`select public.zoom_state_tenant('a')`,
      sql`select public.zoom_user_tenant('a')`,
      sql`select public.zoom_refresh_tenants(now())`,
    ])
      await expectPgError(db.readonly.execute(call), '42501', PERMISSION_DENIED);
  });
});
