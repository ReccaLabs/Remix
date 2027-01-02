import { describe, expect, it } from 'vitest';
import { JOBS, prepareJob, QUEUES } from './queues';

const TENANT = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
const sms = {
  tenantId: TENANT,
  messageId: 'msg_1',
  gateway: 'remix-wallet',
  senderId: 'ReMix',
  to: '+94771234567',
  text: 'Your code is 123456',
};

describe('queue definitions', () => {
  it('defines every queue name', () => {
    expect(Object.keys(JOBS).sort()).toEqual([...QUEUES].sort());
  });

  it('derives the sms job id from tenant and message id (the business key)', () => {
    expect(prepareJob('sms', sms).jobId).toBe(`sms-${TENANT}-msg_1`);
    expect(prepareJob('imports', { tenantId: TENANT, importId: 'imp-9' }).jobId).toBe(
      `import-${TENANT}-imp-9`,
    );
  });

  it('never puts a colon in a job id (BullMQ rejects it)', () => {
    expect(() => prepareJob('sms', { ...sms, messageId: 'a:b' })).toThrow();
  });

  it.each([
    ['unknown field', { ...sms, apiKey: 'x' }],
    ['missing tenant', { ...sms, tenantId: undefined }],
    ['non-uuid tenant', { ...sms, tenantId: 'kamal' }],
    ['landline', { ...sms, to: '+94112345678' }],
    ['unnormalised mobile', { ...sms, to: '0771234567' }],
    ['empty text', { ...sms, text: '' }],
    ['unknown gateway', { ...sms, gateway: 'smtp' }],
  ])('rejects an sms payload with %s', (_label, payload) => {
    expect(() => prepareJob('sms', payload)).toThrow();
  });

  it('keys media jobs by upload and clean-up hour, ids only', () => {
    const upload = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a60';
    expect(
      decodeURIComponent(
        prepareJob('media', { kind: 'slip', tenantId: TENANT, uploadId: upload }).jobId,
      ),
    ).toBe(`media:slip:${TENANT}:${upload}`);
    expect(
      prepareJob('media', { kind: 'cleanup', tenantId: TENANT, hour: '2026-10-09T14' }).jobId,
    ).not.toContain(':');
    for (const bad of [
      { kind: 'slip', tenantId: TENANT, uploadId: upload, key: 'tenant/slips/a.jpg' },
      { kind: 'slip', tenantId: TENANT },
      { kind: 'slip', tenantId: '00000000-0000-0000-0000-000000000000', uploadId: upload },
      { kind: 'cleanup', tenantId: TENANT, hour: 'yesterday' },
      { kind: 'cleanup_tick', tenantId: TENANT },
    ]) {
      expect(() => prepareJob('media', bad)).toThrow();
    }
  });

  it('keys video jobs by lesson, delivery and ten-minute slot', () => {
    const lessonId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a61';
    const event = 'a'.repeat(64);
    const id = (p: unknown) => prepareJob('videos', p).jobId;
    const sync = { kind: 'sync', tenantId: TENANT, lessonId, event };
    expect(id(sync)).toBe(id({ ...sync }));
    expect(id(sync)).not.toBe(id({ ...sync, event: 'b'.repeat(64) }));
    expect(id({ kind: 'sweep', tenantId: TENANT, slot: '2026-10-09T14:30' })).not.toContain(':');
    for (const bad of [
      { ...sync, event: 'x' },
      { ...sync, videoId: lessonId },
      { kind: 'remove', tenantId: TENANT },
      { kind: 'remove', tenantId: '00000000-0000-0000-0000-000000000000', lessonId },
      { kind: 'sweep', tenantId: TENANT, slot: '2026-10-09T14:35' },
      { kind: 'sweep_tick', tenantId: TENANT },
    ])
      expect(() => prepareJob('videos', bad)).toThrow();
  });

  it('keys the nightly video count by day and by the night it runs', () => {
    const system = '00000000-0000-0000-0000-000000000000';
    const usage = { kind: 'usage', tenantId: system, day: '2026-10-14', run: '2026-10-15' };
    const id = (p: unknown) => prepareJob('videos', p).jobId;
    expect(id(usage)).toBe(id({ ...usage }));
    // A failed job stays in the queue for days; the next night must not collide with it.
    expect(id(usage)).not.toBe(id({ ...usage, run: '2026-10-16' }));
    expect(id({ kind: 'usage_tick', tenantId: system })).not.toBe(
      id({ kind: 'sweep_tick', tenantId: system }),
    );
    for (const bad of [
      { ...usage, tenantId: TENANT },
      { ...usage, day: 'yesterday' },
      { kind: 'usage_tick', tenantId: TENANT },
    ])
      expect(() => prepareJob('videos', bad)).toThrow();
  });

  it('keys tute jobs by tute, copy and ten-minute slot, and carries ids only', () => {
    const tuteId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a62';
    const id = (p: unknown) => prepareJob('tutes', p).jobId;
    const check = { kind: 'check', tenantId: TENANT, tuteId };
    expect(id(check)).toBe(id({ ...check }));
    expect(id(check)).not.toBe(id({ ...check, kind: 'remove' }));
    for (const bad of [
      { ...check, watermark: 'Nimali' },
      { kind: 'stamp', tenantId: TENANT, tuteId },
      { kind: 'sweep', tenantId: TENANT, slot: '2026-10-09T14:35' },
      { kind: 'sweep_tick', tenantId: TENANT },
    ])
      expect(() => prepareJob('tutes', bad)).toThrow();
  });

  it('keeps sms text out of Valkey as soon as the job completes', () => {
    expect(JOBS.sms.removeOnComplete).toBe(true);
    expect(JOBS.sms.removeOnFail.age).toBeLessThanOrEqual(3600);
  });
});

describe('live class jobs (ADR 0011 §6)', () => {
  const tenantId = '0199a1b2-c3d4-7e5f-8a9b-0c1d2e3f4a5b';
  const id = '0199a1b2-c3d4-7e5f-8a9b-1c1d2e3f4a5b';
  const payload = { kind: 'student', tenantId, studentId: id, liveSessionId: id, ref: '7' };

  it('keys a job by what it does, and drops only a true repeat', () => {
    const first = prepareJob('live', payload).jobId;
    expect(prepareJob('live', payload).jobId).toBe(first);
    expect(prepareJob('live', { ...payload, ref: '8' }).jobId).not.toBe(first);
    expect(first).not.toContain(':');
  });

  it('carries ids only: no link, name or token', () => {
    for (const extra of [{ joinUrl: 'https://zoom.us/w/1' }, { name: 'Nimali' }])
      expect(() => prepareJob('live', { ...payload, ...extra })).toThrow();
    expect(() =>
      prepareJob('live', {
        kind: 'sweep',
        tenantId: '00000000-0000-0000-0000-000000000000',
        slot: '2026-10-15T04:30',
      }),
    ).toThrow();
  });
});
