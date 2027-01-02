import { z } from 'zod';

/**
 * Queue names, a closed list (ADR 0012). One queue per kind of work so a slow import cannot
 * starve SMS. Add `invoices` / `reminders` here when those phases land.
 */
export const QUEUES = ['sms', 'imports', 'fees', 'receipts', 'media', 'videos', 'tutes', 'zoom', 'live'] as const;
export type QueueName = (typeof QUEUES)[number];

/** Valkey key prefix of every BullMQ key; keeps jobs apart from limiter/cache keys. */
/** The `sms` job id, the business key of one message (also used to find a job that exists). */
export function smsJobId(tenantId: string, messageId: string): string {
  return `sms-${tenantId}-${messageId}`;
}

export const JOBS_PREFIX = 'remix:jobs';

/** Ids that go into a job's business key: no `:` (BullMQ rejects it), no whitespace. */
const idPart = z
  .string()
  .min(1)
  .max(100)
  .regex(/^[A-Za-z0-9_-]+$/);

/** Every payload carries the tenant: the worker runs tenant work only through `withTenant()`. */
const tenantId = z.uuid();
export const receiptsPayload = z.strictObject({
  tenantId,
  paymentId: z.uuid(),
  receiptId: z.uuid(),
});

/**
 * Payload schemas. `z.strictObject`, validated when a job is added and again in the worker.
 * No secrets here: ids and references only (ADR 0012), with the OTP text the one exception.
 */
export const smsPayload = z.strictObject({
  tenantId,
  /** Unique per message; with the tenant it forms the job id and the provider idempotency key. */
  messageId: idPart,
  gateway: z.enum(['remix-wallet', 'textlk', 'byo-http']),
  /** Approved sender mask. */
  senderId: z.string().min(1).max(11),
  /** Reference to the encrypted credentials row, never the credentials. */
  credentialsRef: z.string().min(1).max(100).optional(),
  /** Normalised Sri Lankan mobile. */
  to: z.string().regex(/^\+947\d{8}$/),
  text: z.string().min(1).max(1000),
  /**
   * The wallet was debited for this message (MSG-02): the worker marks it sent, or refunds it when
   * the send fails for good. Absent for OTP/invite SMS, which are platform cost.
   */
  billed: z.literal(true).optional(),
});

export const importsPayload = z.strictObject({
  tenantId,
  importId: idPart,
});

/** Scheduler ticks touch no tenant rows; only the narrow tenant-id discovery function. */
export const FEES_SYSTEM_TENANT = '00000000-0000-0000-0000-000000000000';
const feeMonth = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
const feeTenant = tenantId.refine((id) => id !== FEES_SYSTEM_TENANT);
export const feesPayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('monthly_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({ kind: z.literal('nightly_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({ kind: z.literal('reminders_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({ kind: z.literal('invoices'), tenantId: feeTenant, month: feeMonth }),
  z.strictObject({ kind: z.literal('recompute'), tenantId: feeTenant, date: z.iso.date() }),
  /** FEE-12: send the automatic fee reminders that fall due on `date` (Asia/Colombo). */
  z.strictObject({ kind: z.literal('reminders'), tenantId: feeTenant, date: z.iso.date() }),
]);
export function feesBusinessKey(p: z.output<typeof feesPayload>): string {
  if (p.kind === 'invoices') return `invoices:${p.tenantId}:${p.month}`;
  if (p.kind === 'recompute') return `fee-projections:${p.tenantId}:${p.date}`;
  if (p.kind === 'reminders') return `fee-reminders:${p.tenantId}:${p.date}`;
  return `fees:${p.kind}`;
}

/**
 * ADR 0009 media worker: re-encode one uploaded slip image, and the hourly clean-up of uploads
 * left unprocessed for 24 h (tick fans out one job per tenant, keyed by the Colombo hour).
 */
const mediaTenant = tenantId.refine((id) => id !== FEES_SYSTEM_TENANT);
export const mediaPayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('slip'), tenantId: mediaTenant, uploadId: z.uuid() }),
  z.strictObject({ kind: z.literal('cleanup_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({
    kind: z.literal('cleanup'),
    tenantId: mediaTenant,
    hour: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}$/),
  }),
]);
export function mediaBusinessKey(p: z.output<typeof mediaPayload>): string {
  if (p.kind === 'slip') return `media:slip:${p.tenantId}:${p.uploadId}`;
  if (p.kind === 'cleanup') return `media:cleanup:${p.tenantId}:${p.hour}`;
  return 'media:cleanup_tick';
}

/**
 * ADR 0010 §3 lesson videos: `sync` re-reads one video after a webhook (`event` is the hash of the
 * webhook body, so a delivery that is repeated adds nothing), `remove` deletes the provider video
 * of a deleted lesson, and `sweep` catches whatever those two missed (the tick fans out per tenant).
 * `usage` counts one Colombo day (LES-11): one read of the provider covers every tenant, so it runs
 * for the system and writes each tenant's row in that tenant's own `withTenant`.
 */
const lessonTenant = tenantId.refine((id) => id !== FEES_SYSTEM_TENANT);
/** The ten minutes a sweep belongs to, UTC. */
const sweepSlot = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d0$/);
export const videosPayload = z.discriminatedUnion('kind', [
  z.strictObject({
    kind: z.literal('sync'),
    tenantId: lessonTenant,
    lessonId: z.uuid(),
    event: z.string().regex(/^[0-9a-f]{64}$/),
  }),
  z.strictObject({ kind: z.literal('remove'), tenantId: lessonTenant, lessonId: z.uuid() }),
  z.strictObject({ kind: z.literal('sweep_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({
    kind: z.literal('sweep'),
    tenantId: lessonTenant,
    slot: sweepSlot,
  }),
  z.strictObject({ kind: z.literal('usage_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({
    kind: z.literal('usage'),
    tenantId: z.literal(FEES_SYSTEM_TENANT),
    day: z.iso.date(),
    /** The date it runs on: a second try a day later is a job of its own. */
    run: z.iso.date(),
  }),
]);
export function videosBusinessKey(p: z.output<typeof videosPayload>): string {
  if (p.kind === 'sync') return `videos:sync:${p.tenantId}:${p.lessonId}:${p.event}`;
  if (p.kind === 'remove') return `videos:remove:${p.tenantId}:${p.lessonId}`;
  if (p.kind === 'sweep') return `videos:sweep:${p.tenantId}:${p.slot}`;
  if (p.kind === 'usage') return `videos:usage:${p.day}:${p.run}`;
  return `videos:${p.kind}`;
}

/**
 * LES-04/10 (ADR 0010 §6): `check` reads an uploaded PDF, `stamp` writes one student's watermarked
 * copy, `remove` deletes the files of a deleted tute, and `sweep` repairs lost jobs and throws old
 * files away (the tick fans out per tenant).
 */
export const tutesPayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('check'), tenantId: lessonTenant, tuteId: z.uuid() }),
  z.strictObject({ kind: z.literal('stamp'), tenantId: lessonTenant, copyId: z.uuid() }),
  z.strictObject({ kind: z.literal('remove'), tenantId: lessonTenant, tuteId: z.uuid() }),
  z.strictObject({ kind: z.literal('sweep_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({ kind: z.literal('sweep'), tenantId: lessonTenant, slot: sweepSlot }),
]);
export function tutesBusinessKey(p: z.output<typeof tutesPayload>): string {
  if (p.kind === 'stamp') return `tutes:stamp:${p.tenantId}:${p.copyId}`;
  if (p.kind === 'sweep') return `tutes:sweep:${p.tenantId}:${p.slot}`;
  if (p.kind === 'sweep_tick') return 'tutes:sweep_tick';
  return `tutes:${p.kind}:${p.tenantId}:${p.tuteId}`;
}

/**
 * ADR 0011 §2: the daily tick finds connections whose tokens are old, and `refresh` renews one.
 * A tenant id and a date only: tokens never go into a job.
 */
export const zoomPayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('refresh_tick'), tenantId: z.literal(FEES_SYSTEM_TENANT) }),
  z.strictObject({ kind: z.literal('refresh'), tenantId: lessonTenant, date: z.iso.date() }),
]);
export function zoomBusinessKey(p: z.output<typeof zoomPayload>): string {
  if (p.kind === 'refresh') return `zoom:refresh:${p.tenantId}:${p.date}`;
  return 'zoom:refresh_tick';
}

/**
 * ADR 0011 §6 live classes: make Zoom match the database. `sweep` runs every ten minutes for the
 * coming day, `daily` also fills in weekly repeats, the others follow one change. Ids only: never a
 * link, a token or a name.
 */
const liveSystem = z.literal(FEES_SYSTEM_TENANT);
/** Keeps a later job from being dropped as a repeat of a finished one. */
const liveRef = idPart;
export const livePayload = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('sweep_tick'), tenantId: liveSystem }),
  z.strictObject({ kind: z.literal('daily_tick'), tenantId: liveSystem }),
  z.strictObject({ kind: z.literal('sweep'), tenantId: lessonTenant, slot: sweepSlot }),
  z.strictObject({ kind: z.literal('daily'), tenantId: lessonTenant, ref: liveRef }),
  z.strictObject({
    kind: z.literal('session'),
    tenantId: lessonTenant,
    liveSessionId: z.uuid(),
    ref: liveRef,
  }),
  z.strictObject({ kind: z.literal('payment'), tenantId: lessonTenant, paymentId: z.uuid() }),
  z.strictObject({
    kind: z.literal('student'),
    tenantId: lessonTenant,
    studentId: z.uuid(),
    liveSessionId: z.uuid(),
    ref: liveRef,
  }),
]);
export function liveBusinessKey(p: z.output<typeof livePayload>): string {
  switch (p.kind) {
    case 'sweep':
      return `live:sweep:${p.tenantId}:${p.slot}`;
    case 'daily':
      return `live:daily:${p.tenantId}:${p.ref}`;
    case 'session':
      return `live:session:${p.tenantId}:${p.liveSessionId}:${p.ref}`;
    case 'payment':
      return `live:payment:${p.tenantId}:${p.paymentId}`;
    case 'student':
      return `live:student:${p.tenantId}:${p.studentId}:${p.liveSessionId}:${p.ref}`;
    default:
      return `live:${p.kind}`;
  }
}

export interface JobDefinition<S extends z.ZodType> {
  schema: S;
  /** The business key: adding the same key twice is a no-op while the job exists. */
  jobId(payload: z.output<S>): string;
  /** Parallel jobs per worker process. */
  concurrency: number;
  /** BullMQ retention: how long finished jobs stay in Valkey. */
  removeOnComplete: { age: number; count?: number } | true;
  removeOnFail: { age: number; count?: number };
}

function defineJob<S extends z.ZodType>(def: JobDefinition<S>): JobDefinition<S> {
  return def;
}

const HOUR = 3600;
const DAY = 24 * HOUR;

/** Every queue's contract. Keys must match {@link QUEUES} (checked by the type). */
export const JOBS = {
  live: defineJob({
    schema: livePayload,
    jobId: (p) => encodeURIComponent(liveBusinessKey(p)),
    // Zoom calls of one institute run one after another anyway (the sync lock).
    concurrency: 2,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  zoom: defineJob({
    schema: zoomPayload,
    jobId: (p) => encodeURIComponent(zoomBusinessKey(p)),
    concurrency: 2,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  videos: defineJob({
    schema: videosPayload,
    jobId: (p) => encodeURIComponent(videosBusinessKey(p)),
    // Short provider calls; its own queue so an outage there cannot hold up slips.
    concurrency: 4,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  tutes: defineJob({
    schema: tutesPayload,
    jobId: (p) => encodeURIComponent(tutesBusinessKey(p)),
    // Each one may hold a 50 MB PDF in memory; its own queue so a class full of downloads cannot
    // hold up slips.
    concurrency: 2,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  media: defineJob({
    schema: mediaPayload,
    jobId: (p) => encodeURIComponent(mediaBusinessKey(p)),
    // Image decoding is CPU-bound; keep it from starving the other queues.
    concurrency: 2,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  receipts: defineJob({
    schema: receiptsPayload,
    jobId: (p) => encodeURIComponent(`receipt:${p.tenantId}:${p.paymentId}`),
    concurrency: 2,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  fees: defineJob({
    schema: feesPayload,
    // Preserve the exact business key reversibly; BullMQ prohibits literal colons in job ids.
    jobId: (p) => encodeURIComponent(feesBusinessKey(p)),
    concurrency: 4,
    removeOnComplete: { age: DAY, count: 10000 },
    removeOnFail: { age: 14 * DAY },
  }),
  sms: defineJob({
    schema: smsPayload,
    jobId: (p) => smsJobId(p.tenantId, p.messageId),
    concurrency: 10,
    // The text can hold an OTP code: keep it in Valkey no longer than needed.
    removeOnComplete: true,
    removeOnFail: { age: HOUR },
  }),
  imports: defineJob({
    schema: importsPayload,
    jobId: (p) => `import-${p.tenantId}-${p.importId}`,
    concurrency: 2,
    removeOnComplete: { age: HOUR, count: 1000 },
    removeOnFail: { age: 14 * DAY },
  }),
} satisfies { [Q in QueueName]: unknown };

export type JobPayload<Q extends QueueName> = z.output<(typeof JOBS)[Q]['schema']>;

/** Retry policy for every queue: 5 attempts, exponential backoff from 5 s (5, 10, 20, 40 s). */
export const DEFAULT_JOB_OPTIONS = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 5000 },
} as const;

/** Where a processor runs: job id, 1-based attempt number. */
export interface JobContext {
  queue: QueueName;
  jobId: string;
  attempt: number;
}

/** Processors must be idempotent: BullMQ retries, and a stalled job can run twice. */
export type JobProcessor<Q extends QueueName> = (
  payload: JobPayload<Q>,
  ctx: JobContext,
) => Promise<void>;

/** Validate a payload for a queue and compute its business-key job id. Throws `ZodError`. */
export function prepareJob<Q extends QueueName>(
  queue: Q,
  payload: unknown,
): { payload: JobPayload<Q>; jobId: string } {
  const def = JOBS[queue] as JobDefinition<z.ZodType>;
  const parsed = def.schema.parse(payload) as JobPayload<Q>;
  return { payload: parsed, jobId: def.jobId(parsed) };
}
