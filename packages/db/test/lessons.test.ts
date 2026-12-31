import { randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import { beforeAll, describe, expect, it } from 'vitest';
import { withTenant } from '../src/tenant';
import { connectAll, expectPgError, rolledBack, Rollback } from './support';
import { createWorld, type World } from './tables';

/** LES-01…05 (ADR 0010 §1): constraints and grants beyond the generated isolation suite. */
const db = connectAll();
let a: World;
beforeAll(async () => {
  a = await createWorld(db.owner, 'lessons-a');
});

const update = (set: SQL) =>
  withTenant(db.app, a.tenantId, (tx) =>
    tx.execute(sql`update lessons set ${set} where id = ${a.lessonId}::uuid`),
  );

interface Row {
  source?: string;
  access?: string;
  status?: string;
  youtube?: string | null;
  video?: string | null;
  month?: string;
  title?: string;
}
const insert = (r: Row) =>
  withTenant(db.app, a.tenantId, async (tx) => {
    await tx.execute(sql`insert into lessons (tenant_id, class_id, month, title, source, access, status, release_at, youtube_id, video_id, created_by)
      values (${a.tenantId}::uuid, ${a.classId}::uuid, ${r.month ?? '2026-10-01'}::date, ${r.title ?? 'Lesson'}, ${r.source ?? 'video'}::lesson_source,
        ${r.access ?? 'paid'}::lesson_access, ${r.status ?? 'uploading'}::lesson_status, now(), ${r.youtube ?? null}, ${r.video ?? null}::uuid, ${a.staffUserId}::uuid)`);
    throw new Rollback();
  });

describe('lessons', () => {
  it('a YouTube lesson is always free and ready, with an 11-character id', async () => {
    const youtube: Row = {
      source: 'youtube',
      access: 'free',
      status: 'ready',
      youtube: 'abcdefghi_2',
    };
    await rolledBack(insert(youtube));
    for (const bad of [
      { access: 'paid' },
      { status: 'processing' },
      { youtube: null },
      { youtube: 'https://youtu.be/x' },
      { youtube: 'abcdefghi_23' },
      { video: randomUUID() },
    ])
      await expectPgError(insert({ ...youtube, ...bad }), '23514');
    await expectPgError(update(sql`access = 'paid'`), '23514');
  });

  it('a video lesson is ready only with a provider id, and carries no YouTube id', async () => {
    await rolledBack(insert({}));
    await rolledBack(insert({ status: 'ready', video: randomUUID() }));
    await expectPgError(insert({ status: 'ready' }), '23514');
    await expectPgError(insert({ youtube: 'abcdefghi_2' }), '23514');
    await expectPgError(insert({ source: 'pdf', status: 'ready', video: randomUUID() }), '23514');
    await expectPgError(insert({ month: '2026-10-02' }), '23514');
    await expectPgError(insert({ title: '' }), '23514');
  });

  it('never changes class, source or provider id, and is only deleted softly and for good', async () => {
    for (const set of [
      sql`class_id = class_id`,
      sql`source = 'video'`,
      sql`youtube_id = 'abcdefghi_3'`,
      sql`video_id = null`,
      sql`created_by = created_by`,
      sql`tenant_id = tenant_id`,
    ])
      await expectPgError(update(set), '42501');
    await expectPgError(
      withTenant(db.app, a.tenantId, (tx) =>
        tx.execute(sql`delete from lessons where id = ${a.lessonId}::uuid`),
      ),
      '42501',
    );
    await rolledBack(
      withTenant(db.app, a.tenantId, async (tx) => {
        const set = (s: SQL) =>
          tx.transaction((sp) =>
            sp.execute(sql`update lessons set ${s} where id = ${a.lessonId}::uuid`),
          );
        expect((await set(sql`deleted_at = now()`)).rowCount).toBe(1);
        await expectPgError(set(sql`deleted_at = null`), '23514');
        await expectPgError(set(sql`title = 'Back again'`), '23514');
        throw new Rollback();
      }),
    );
  });
});

/** LES-02 (ADR 0010 §3): the provider rows and the one lookup that works without a tenant. */
describe('lesson_videos', () => {
  const tenants = async (videoId: string) =>
    (
      await db.app.execute<{ tenant_id: string }>(
        sql`select * from public.video_tenants(${videoId}::uuid)`,
      )
    ).rows;

  it('finds the tenant of one exact video id, without a tenant context', async () => {
    expect(await tenants(a.videoId)).toEqual([{ tenant_id: a.tenantId }]);
    expect(await tenants(a.spareVideoId)).toEqual([]);
    expect(await tenants(randomUUID())).toEqual([]);
    // The table itself stays closed without a tenant.
    expect((await db.app.execute(sql`select 1 from lesson_videos`)).rows).toEqual([]);
  });

  it('forgets a video once the provider removed it', async () => {
    await rolledBack(
      withTenant(db.app, a.tenantId, async (tx) => {
        await tx.execute(
          sql`update lesson_videos set removed_at = now() where video_id = ${a.videoId}::uuid`,
        );
        const { rows } = await tx.execute(
          sql`select * from public.video_tenants(${a.videoId}::uuid)`,
        );
        expect(rows).toEqual([]);
        throw new Rollback();
      }),
    );
  });

  it('belongs to an existing lesson video and never moves to another', async () => {
    const add = (videoId: string) =>
      withTenant(db.app, a.tenantId, async (tx) => {
        await tx.execute(
          sql`insert into lesson_videos (tenant_id, video_id) values (${a.tenantId}::uuid, ${videoId}::uuid)`,
        );
        throw new Rollback();
      });
    await rolledBack(add(a.spareVideoId));
    await expectPgError(add(a.videoId), '23505');
    await expectPgError(add(randomUUID()), '23503');
    await expectPgError(
      withTenant(db.app, a.tenantId, (tx) =>
        tx.execute(sql`update lesson_videos set video_id = video_id`),
      ),
      '42501',
    );
  });
});

describe('lesson_tutes', () => {
  const tute = (sets: ReturnType<typeof sql>) =>
    sql`update lesson_tutes set ${sets} where id = ${a.tuteId}::uuid`;
  const steps = (...sets: ReturnType<typeof sql>[]) =>
    withTenant(db.app, a.tenantId, async (tx) => {
      for (const set of sets) await tx.execute(tute(set));
      throw new Rollback();
    });
  const processing = sql`status = 'processing', submitted_at = now()`;
  const ready = sql`status = 'ready', clean_key = ${sql.raw("tenant_id::text || '/tutes/2026/10/clean.pdf'")}`;
  const failed = sql`status = 'failed', failure = 'unreadable'`;

  it('is ready only after a check, and the result cannot be changed', async () => {
    await rolledBack(steps(processing, ready));
    await rolledBack(steps(processing, failed));
    await expectPgError(steps(ready), '23514');
    await expectPgError(steps(processing, sql`status = 'uploading'`), '23514');
    await expectPgError(
      steps(processing, ready, sql`clean_key = tenant_id::text || '/other.pdf'`),
      '23514',
    );
    await expectPgError(steps(processing, failed, ready), '23514');
  });

  it('a ready tute has a checked file that is not the upload itself, a failed one has a reason', async () => {
    await expectPgError(steps(processing, sql`status = 'ready'`), '23514');
    await expectPgError(steps(processing, sql`status = 'ready', clean_key = object_key`), '23514');
    await expectPgError(
      steps(processing, sql`status = 'ready', clean_key = 'elsewhere/x.pdf'`),
      '23514',
    );
    await expectPgError(steps(sql`status = 'failed'`), '23514');
  });

  it('a deleted tute stays deleted, and only then can its files be gone', async () => {
    await rolledBack(
      steps(sql`deleted_at = now()`, sql`original_removed_at = now(), removed_at = now()`),
    );
    await expectPgError(steps(sql`removed_at = now()`), '23514');
    await expectPgError(steps(sql`deleted_at = now()`, sql`deleted_at = null`), '23514');
    await expectPgError(steps(sql`deleted_at = now()`, processing), '23514');
  });

  it('a lesson has one tute at a time', async () => {
    const again = sql`insert into lesson_tutes (tenant_id, lesson_id, name, size_bytes, object_key, created_by)
      values (${a.tenantId}::uuid, ${a.lessonId}::uuid, 'x.pdf', 1, ${`${a.tenantId}/tutes/2026/10/second.pdf`}, ${a.staffUserId}::uuid)`;
    const insertAgain = (first?: ReturnType<typeof sql>) =>
      withTenant(db.app, a.tenantId, async (tx) => {
        if (first) await tx.execute(tute(first));
        await tx.execute(again);
        throw new Rollback();
      });
    await expectPgError(insertAgain(), '23505');
    await rolledBack(insertAgain(sql`deleted_at = now()`));
  });
});

/** LES-09/11 (ADR 0010 §5): beyond the generated isolation suite. */
describe('lesson_progress and usage_daily', () => {
  const inA = (query: SQL) => withTenant(db.app, a.tenantId, (tx) => tx.execute(query));
  const start = (position: number, furthest: number) =>
    withTenant(db.app, a.tenantId, async (tx) => {
      await tx.execute(sql`insert into lesson_progress (tenant_id, lesson_id, student_id, position_sec, furthest_sec)
        values (${a.tenantId}::uuid, ${a.spareLessonId}::uuid, ${a.studentUserId}::uuid, ${position}, ${furthest})`);
      throw new Rollback();
    });

  it('has one row per student and lesson, with a position that makes sense', async () => {
    await rolledBack(start(10, 20));
    await rolledBack(start(86_400, 86_400));
    for (const [position, furthest] of [
      [-1, 0],
      [21, 20],
      [0, 86_401],
    ] as const)
      await expectPgError(start(position, furthest), '23514');
    await expectPgError(
      inA(sql`insert into lesson_progress (tenant_id, lesson_id, student_id)
        values (${a.tenantId}::uuid, ${a.lessonId}::uuid, ${a.studentUserId}::uuid)`),
      '23505',
    );
  });

  it('never moves to another student or lesson, and is never deleted', async () => {
    for (const set of [sql`student_id = student_id`, sql`lesson_id = lesson_id`, sql`tenant_id = tenant_id`])
      await expectPgError(inA(sql`update lesson_progress set ${set}`), '42501');
    await expectPgError(inA(sql`delete from lesson_progress`), '42501');
  });

  it('counts a day once, never below zero, and keeps "not measured" apart from zero', async () => {
    const day = (date: string, bytes: number | null) =>
      withTenant(db.app, a.tenantId, async (tx) => {
        await tx.execute(sql`insert into usage_daily (tenant_id, day, video_delivered_bytes)
          values (${a.tenantId}::uuid, ${date}::date, ${bytes})`);
        throw new Rollback();
      });
    await rolledBack(day('2026-10-03', null));
    await rolledBack(day('2026-10-03', 0));
    await expectPgError(day('2026-10-03', -1), '23514');
    await expectPgError(day('2026-10-01', 5), '23505');
    await expectPgError(inA(sql`update usage_daily set day = day`), '42501');
    await expectPgError(inA(sql`delete from usage_daily`), '42501');
  });
});
