import { createHash, randomUUID } from 'node:crypto';
import { sql, type SQL } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import type { Db } from '../src/client';
import * as schema from '../src/schema';
import { uniqueTag } from './support';

/**
 * The isolation suite's factory map. EVERY table in `public` must have an entry: the suite fails
 * at compile time (`satisfies Record<TableName, …>`) and at run time (catalog comparison) when one
 * is missing. See README → "Adding a table".
 */

/** Names of all Drizzle tables in the schema, e.g. 'tenants' | 'tenant_users' | … */
type SchemaExports = typeof schema;
export type TableName = {
  [K in keyof SchemaExports]: SchemaExports[K] extends PgTable
    ? SchemaExports[K]['_']['name']
    : never;
}[keyof SchemaExports];

/**
 * What `remix_app` may do with a table. Drives both the expected grants and which behaviour the
 * isolation tests assert (0 rows affected vs permission denied).
 * - root: the tenants table itself — SELECT own row only.
 * - settings: like root, plus UPDATE on a few settings columns of the own row (column-level grant,
 *   migrations/0008; the exact columns are asserted in classes.test.ts). No INSERT or DELETE.
 * - read: SELECT within the tenant only (rows managed by the owner/platform).
 * - append: SELECT + INSERT within the tenant (audit trail).
 * - full: SELECT, INSERT, UPDATE, DELETE within the tenant.
 * - projection: SELECT, INSERT and UPDATE of named columns only (catalog LEDGER_UPDATE_COLUMNS).
 * - lifecycle: like projection, plus DELETE (rows a clean-up job removes, e.g. stale uploads).
 */
export type Access = 'root' | 'settings' | 'read' | 'append' | 'projection' | 'lifecycle' | 'full';

export const APP_PRIVILEGES: Record<Access, readonly string[]> = {
  root: ['SELECT'],
  settings: ['SELECT', 'UPDATE'],
  read: ['SELECT'],
  append: ['INSERT', 'SELECT'],
  projection: ['INSERT', 'SELECT', 'UPDATE'],
  lifecycle: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
  full: ['DELETE', 'INSERT', 'SELECT', 'UPDATE'],
};

/** One tenant's full set of rows, created as the owner (RLS bypassed). */
export interface World {
  tag: string;
  tenantId: string;
  slug: string;
  /** Verified custom domain of this tenant. */
  domainHost: string;
  domainId: string;
  staffUserId: string;
  studentUserId: string;
  /** A student-kind user without a `students` row, so tests can add one. */
  spareStudentUserId: string;
  staffRoleId: string;
  deviceId: string;
  sessionId: string;
  hallId: string;
  classId: string;
  scheduleId: string;
  enrollmentId: string;
  guardianId: string;
  auditLogId: string;
  otpChallengeId: string;
  authTicketId: string;
  staffInviteId: string;
  importJobId: string;
  invoiceId: string;
  lineId: string;
  paymentId: string;
  sparePaymentId: string;
  spareEnrollmentId: string;
  receiptId: string;
  settingsId: string;
  cardId: string;
  smsWalletId: string;
  smsMessageId: string;
  /** A message with no ledger entry yet: the `fresh` ledger row spends against it. */
  smsSpareMessageId: string;
  smsLedgerId: string;
  smsTopUpRequestId: string;
  /** A pending, unreferenced upload (deletable by the 24 h clean-up). */
  uploadId: string;
  /** A submitted slip linked to `lineId`, and a second one without lines. */
  slipId: string;
  spareSlipId: string;
  slipLineId: string;
  /** A pending fees checkout linked to `lineId`, and a second one without lines. */
  checkoutId: string;
  spareCheckoutId: string;
  checkoutLineId: string;
  lessonVideoId: string;
  /** Provider video of `lessonVideoId`, and one of a lesson that has no provider row yet. */
  videoId: string;
  spareVideoId: string;
  /** The lesson of `spareVideoId`; it has no tute yet. */
  spareLessonId: string;
  tuteId: string;
  /** A deleted tute without copies. */
  spareTuteId: string;
  tuteCopyId: string;
  lessonProgressId: string;
  usageDailyId: string;
  lessonId: string;
  classSessionId: string;
  seriesId: string;
  liveSessionId: string;
  liveRegistrantId: string;
  /** A live class nobody is registered for: the `fresh` registrant goes here. */
  spareLiveSessionId: string;
  /** A session nobody is on yet: the `fresh` attendance row goes here. */
  spareClassSessionId: string;
  attendanceId: string;
  attendanceSettingsId: string;
  /** A disconnected connection, so that the `fresh` (active) row does not clash with it. */
  zoomConnectionId: string;
  zoomStateId: string;
}

type Row = Record<string, unknown>;

export interface TableSpec {
  access: Access;
  /** Singleton insert control is tested separately on a tenant without a settings row. */
  singleton?: boolean;
  /** Column compared with app_tenant_id() by the policy. */
  tenantColumn: 'tenant_id' | 'id';
  /** Identifies this world's row of the table. */
  key(w: World): Row;
  /** A new, valid row for `w` (column → value) that does not clash with the world's rows. */
  fresh(w: World): Row;
  /** Rows for `home` whose parent ids belong to `other`; each must be rejected by a composite FK. */
  crossTenantRefs?: Record<string, (home: World, other: World) => Row>;
}

const hash = (char: string) => char.repeat(64);
const freshCard = (w: World): Row => ({
  tenant_id: w.tenantId,
  student_id: w.studentUserId,
  code: 'IS-0001-2',
  card_seq: 2,
  kind: 'permanent',
  formats: ['barcode', 'qr'],
  status: 'revoked',
  issued_by: w.staffUserId,
  revoked_at: new Date(),
  revoked_by: w.staffUserId,
  revoke_reason: 'Lost card',
});
const inOneHour = () => new Date(Date.now() + 3_600_000);

const freshStaffRole = (w: World): Row => ({
  tenant_id: w.tenantId,
  user_id: w.staffUserId,
  role: 'cashier',
});
const freshStudent = (w: World): Row => ({
  tenant_id: w.tenantId,
  user_id: w.spareStudentUserId,
  student_no: 'IS-9999',
});
const freshDevice = (w: World): Row => ({
  tenant_id: w.tenantId,
  user_id: w.studentUserId,
  token_hash: hash('c'),
  label: 'Fresh device',
});
const freshSession = (w: World): Row => ({
  tenant_id: w.tenantId,
  user_id: w.studentUserId,
  token_hash: hash('d'),
  family_id: randomUUID(),
  expires_at: inOneHour(),
});
const freshHall = (w: World): Row => ({
  tenant_id: w.tenantId,
  name: 'Fresh hall',
  capacity: 80,
});
const freshClass = (w: World): Row => ({
  tenant_id: w.tenantId,
  name: 'Fresh class',
  grade: '2028 A/L',
  medium: 'english',
  fee_cents: 150_000,
  place: 'online',
});
const freshSchedule = (w: World): Row => ({
  tenant_id: w.tenantId,
  class_id: w.classId,
  weekday: 3,
  start_time: '18:30',
  duration_minutes: 90,
});
const freshEnrollment = (w: World): Row => ({
  tenant_id: w.tenantId,
  class_id: w.classId,
  student_id: w.studentUserId,
  from_month: '2026-10-01',
});

const freshOtpChallenge = (w: World): Row => ({
  tenant_id: w.tenantId,
  phone: '+94770000002',
  user_id: w.studentUserId,
  purpose: 'password_reset',
  code_hash: hash('f'),
  expires_at: inOneHour(),
});
const freshAuthTicket = (w: World): Row => ({
  tenant_id: w.tenantId,
  user_id: w.studentUserId,
  kind: 'device_limit',
  token_hash: hash('g'),
  expires_at: inOneHour(),
});
const freshGuardian = (w: World): Row => ({
  tenant_id: w.tenantId,
  student_id: w.studentUserId,
  name: 'Fresh Guardian',
  relation: 'father',
  phone: '+94770000088',
});
const freshStaffInvite = (w: World): Row => ({
  tenant_id: w.tenantId,
  display_name: 'Fresh Invitee',
  phone: '+94770000008',
  role: 'teacher',
  token_hash: hash('h'),
  invited_by: w.staffUserId,
  expires_at: inOneHour(),
});

const freshImportJob = (w: World): Row => ({
  tenant_id: w.tenantId,
  created_by: w.staffUserId,
  options: JSON.stringify({ sendWelcomeSms: false }),
  input: JSON.stringify([]),
});

const freshInvoice = (w: World): Row => ({
  tenant_id: w.tenantId,
  student_id: w.studentUserId,
  number: 'IS-I-26-10-IS-0001',
  month: '2026-10-01',
  due_on: '2026-10-05',
});
const freshLine = (w: World): Row => ({
  tenant_id: w.tenantId,
  invoice_id: w.invoiceId,
  enrollment_id: w.spareEnrollmentId,
  class_id: w.classId,
  month: '2026-09-01',
  amount_cents: 250000,
});
const freshPayment = (w: World): Row => ({
  tenant_id: w.tenantId,
  student_id: w.studentUserId,
  method: 'cash',
  amount_cents: 250000,
  idempotency_key: 'fresh-payment',
});
const freshAllocation = (w: World): Row => ({
  tenant_id: w.tenantId,
  payment_id: w.sparePaymentId,
  invoice_line_id: w.lineId,
  amount_cents: 1,
});
const freshUpload = (w: World): Row => ({
  tenant_id: w.tenantId,
  kind: 'slip',
  created_by: w.studentUserId,
  content_type: 'image/png',
  size_bytes: 2048,
  object_key: `${w.tenantId}/slips/2026/10/fresh.png`,
});
const freshSlip = (w: World): Row => ({
  tenant_id: w.tenantId,
  student_id: w.studentUserId,
  upload_id: w.uploadId,
  amount_cents: 250000,
  reference: 'ref 9876',
  reference_norm: 'REF9876',
  slip_date: '2026-10-02',
});
const freshSlipLine = (w: World): Row => ({
  tenant_id: w.tenantId,
  slip_id: w.spareSlipId,
  invoice_line_id: w.lineId,
});
const freshCheckout = (w: World): Row => ({
  tenant_id: w.tenantId,
  kind: 'fees',
  student_id: w.studentUserId,
  created_by: w.studentUserId,
  amount_cents: 250000,
  merchant_id: '1211149',
  mode: 'sandbox',
  expires_at: inOneHour(),
});
const freshCheckoutLine = (w: World): Row => ({
  tenant_id: w.tenantId,
  checkout_id: w.spareCheckoutId,
  invoice_line_id: w.lineId,
});
const freshReceipt = (w: World): Row => ({
  tenant_id: w.tenantId,
  payment_id: w.sparePaymentId,
  number: 'IS-R-26-00002',
});

const freshSmsMessage = (w: World): Row => ({
  tenant_id: w.tenantId,
  message_id: `fresh-${w.tag}`,
  template: 'fee.reminder',
  segments: 1,
  cost_cents: 500,
});
const freshSmsLedger = (w: World): Row => ({
  tenant_id: w.tenantId,
  kind: 'send',
  amount_cents: -500,
  message_id: w.smsSpareMessageId,
});
const freshSmsTopUpRequest = (w: World): Row => ({
  tenant_id: w.tenantId,
  amount_cents: 100_000,
  requested_by: w.staffUserId,
});

const freshLesson = (w: World): Row => ({
  tenant_id: w.tenantId,
  class_id: w.classId,
  month: '2026-10-01',
  title: 'Fresh lesson',
  source: 'youtube',
  access: 'free',
  status: 'ready',
  release_at: new Date(),
  youtube_id: 'abcdefghi_1',
  created_by: w.staffUserId,
});

const freshLessonVideo = (w: World): Row => ({
  tenant_id: w.tenantId,
  video_id: w.spareVideoId,
});

const freshTute = (w: World): Row => ({
  tenant_id: w.tenantId,
  lesson_id: w.spareLessonId,
  name: 'Tute 08.pdf',
  size_bytes: 2048,
  object_key: `${w.tenantId}/tutes/2026/10/fresh.pdf`,
  created_by: w.staffUserId,
});

const freshTuteCopy = (w: World): Row => ({
  tenant_id: w.tenantId,
  tute_id: w.spareTuteId,
  student_id: w.studentUserId,
  object_key: `${w.tenantId}/tute-copies/2026/10/fresh.pdf`,
  requested_at: new Date(),
});

const freshLessonProgress = (w: World): Row => ({
  tenant_id: w.tenantId,
  lesson_id: w.spareLessonId,
  student_id: w.studentUserId,
  position_sec: 60,
  furthest_sec: 90,
});

const freshUsageDaily = (w: World): Row => ({
  tenant_id: w.tenantId,
  day: '2026-10-02',
  video_delivered_bytes: 5_000_000,
});

const freshClassSession = (w: World): Row => ({
  tenant_id: w.tenantId,
  class_id: w.classId,
  starts_at: '2026-10-17T02:30:00Z',
  duration_minutes: 120,
  place: 'hall',
});
const freshSeries = (w: World): Row => ({
  tenant_id: w.tenantId,
  class_id: w.classId,
  weekday: 6,
  start_time: '08:00',
  duration_minutes: 120,
  starts_on: '2026-10-17',
  created_by: w.staffUserId,
});
// The spare session has no live class yet.
const freshLiveSession = (w: World): Row => ({
  tenant_id: w.tenantId,
  session_id: w.spareClassSessionId,
  created_by: w.staffUserId,
});
const freshLiveRegistrant = (w: World): Row => ({
  tenant_id: w.tenantId,
  live_session_id: w.spareLiveSessionId,
  student_id: w.studentUserId,
  state: 'removed',
});
const freshZoomConnection = (w: World): Row => ({
  tenant_id: w.tenantId,
  zoom_user_id: `zoom-${w.tag}`,
  account_id: `account-${w.tag}`,
  email: 'teacher@example.invalid',
  licensed: true,
  connected_by: w.staffUserId,
  connected_at: new Date(),
  tokens_refreshed_at: new Date(),
});
const freshZoomState = (w: World): Row => ({
  tenant_id: w.tenantId,
  state_hash: createHash('sha256').update(randomUUID()).digest('hex'),
  user_id: w.staffUserId,
  session_id: w.sessionId,
  return_host: 'kamal.remix.lk',
  expires_at: inOneHour(),
});
const freshAttendance = (w: World): Row => ({
  tenant_id: w.tenantId,
  session_id: w.spareClassSessionId,
  student_id: w.studentUserId,
  manual_status: 'present',
  manual_by: w.staffUserId,
  manual_at: new Date(),
});

export const TABLES = {
  class_sessions: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.classSessionId }),
    fresh: freshClassSession,
    // `register_closed_by` is not insertable by the app: attendance.test.ts covers it.
    crossTenantRefs: { class: (a, b) => ({ ...freshClassSession(a), class_id: b.classId }) },
  },
  session_series: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.seriesId }),
    fresh: freshSeries,
    crossTenantRefs: {
      class: (a, b) => ({ ...freshSeries(a), class_id: b.classId }),
      createdBy: (a, b) => ({ ...freshSeries(a), created_by: b.staffUserId }),
    },
  },
  live_sessions: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.liveSessionId }),
    fresh: freshLiveSession,
    crossTenantRefs: {
      session: (a, b) => ({ ...freshLiveSession(a), session_id: b.spareClassSessionId }),
      createdBy: (a, b) => ({ ...freshLiveSession(a), created_by: b.staffUserId }),
    },
  },
  live_registrants: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.liveRegistrantId }),
    fresh: freshLiveRegistrant,
    crossTenantRefs: {
      liveSession: (a, b) => ({ ...freshLiveRegistrant(a), live_session_id: b.spareLiveSessionId }),
      student: (a, b) => ({ ...freshLiveRegistrant(a), student_id: b.studentUserId }),
    },
  },
  attendance: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.attendanceId }),
    fresh: freshAttendance,
    crossTenantRefs: {
      session: (a, b) => ({ ...freshAttendance(a), session_id: b.spareClassSessionId }),
      student: (a, b) => ({ ...freshAttendance(a), student_id: b.studentUserId }),
      manualBy: (a, b) => ({ ...freshAttendance(a), manual_by: b.staffUserId }),
    },
  },
  zoom_connections: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.zoomConnectionId }),
    fresh: freshZoomConnection,
    crossTenantRefs: {
      connectedBy: (a, b) => ({ ...freshZoomConnection(a), connected_by: b.staffUserId }),
    },
  },
  zoom_oauth_states: {
    access: 'lifecycle',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.zoomStateId }),
    fresh: freshZoomState,
    crossTenantRefs: {
      user: (a, b) => ({ ...freshZoomState(a), user_id: b.staffUserId }),
      session: (a, b) => ({ ...freshZoomState(a), session_id: b.sessionId }),
    },
  },
  attendance_settings: {
    access: 'projection',
    singleton: true,
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.attendanceSettingsId }),
    fresh: (w) => ({ tenant_id: w.tenantId }),
  },
  lesson_progress: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.lessonProgressId }),
    fresh: freshLessonProgress,
    crossTenantRefs: {
      lesson: (a, b) => ({ ...freshLessonProgress(a), lesson_id: b.spareLessonId }),
      student: (a, b) => ({ ...freshLessonProgress(a), student_id: b.studentUserId }),
    },
  },
  usage_daily: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.usageDailyId }),
    fresh: freshUsageDaily,
  },
  lesson_tutes: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.tuteId }),
    fresh: freshTute,
    crossTenantRefs: {
      lesson: (a, b) => ({ ...freshTute(a), lesson_id: b.spareLessonId }),
      createdBy: (a, b) => ({ ...freshTute(a), created_by: b.staffUserId }),
    },
  },
  tute_copies: {
    access: 'lifecycle',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.tuteCopyId }),
    fresh: freshTuteCopy,
    crossTenantRefs: {
      tute: (a, b) => ({ ...freshTuteCopy(a), tute_id: b.spareTuteId }),
      student: (a, b) => ({ ...freshTuteCopy(a), student_id: b.studentUserId }),
    },
  },
  lesson_videos: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.lessonVideoId }),
    fresh: freshLessonVideo,
    crossTenantRefs: {
      lesson: (a, b) => ({ ...freshLessonVideo(a), video_id: b.spareVideoId }),
    },
  },
  lessons: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.lessonId }),
    fresh: freshLesson,
    crossTenantRefs: {
      class: (a, b) => ({ ...freshLesson(a), class_id: b.classId }),
      createdBy: (a, b) => ({ ...freshLesson(a), created_by: b.staffUserId }),
    },
  },
  sms_wallets: {
    access: 'projection',
    singleton: true,
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.smsWalletId }),
    fresh: (w) => ({ tenant_id: w.tenantId }),
  },
  sms_messages: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.smsMessageId }),
    fresh: freshSmsMessage,
  },
  sms_wallet_ledger: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.smsLedgerId }),
    fresh: freshSmsLedger,
    crossTenantRefs: {
      message: (a, b) => ({ ...freshSmsLedger(a), message_id: b.smsSpareMessageId }),
      actor: (a, b) => ({ ...freshSmsLedger(a), actor_id: b.staffUserId }),
    },
  },
  sms_top_up_requests: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.smsTopUpRequestId }),
    fresh: freshSmsTopUpRequest,
    crossTenantRefs: {
      requestedBy: (a, b) => ({ ...freshSmsTopUpRequest(a), requested_by: b.staffUserId }),
    },
  },
  uploads: {
    access: 'lifecycle',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.uploadId }),
    fresh: freshUpload,
    crossTenantRefs: { createdBy: (a, b) => ({ ...freshUpload(a), created_by: b.studentUserId }) },
  },
  bank_slips: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.slipId }),
    fresh: freshSlip,
    crossTenantRefs: {
      student: (a, b) => ({ ...freshSlip(a), student_id: b.studentUserId }),
      upload: (a, b) => ({ ...freshSlip(a), upload_id: b.uploadId }),
    },
  },
  bank_slip_lines: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.slipLineId }),
    fresh: freshSlipLine,
    crossTenantRefs: {
      slip: (a, b) => ({ ...freshSlipLine(a), slip_id: b.spareSlipId }),
      line: (a, b) => ({ ...freshSlipLine(a), invoice_line_id: b.lineId }),
    },
  },
  payhere_checkouts: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.checkoutId }),
    fresh: freshCheckout,
    crossTenantRefs: {
      student: (a, b) => ({
        ...freshCheckout(a),
        student_id: b.studentUserId,
        created_by: b.studentUserId,
      }),
      createdBy: (a, b) => ({
        ...freshCheckout(a),
        kind: 'test',
        student_id: null,
        created_by: b.staffUserId,
      }),
    },
  },
  payhere_checkout_lines: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.checkoutLineId }),
    fresh: freshCheckoutLine,
    crossTenantRefs: {
      checkout: (a, b) => ({ ...freshCheckoutLine(a), checkout_id: b.spareCheckoutId }),
      line: (a, b) => ({ ...freshCheckoutLine(a), invoice_line_id: b.lineId }),
    },
  },
  tenant_integrations: {
    access: 'projection',
    singleton: true,
    tenantColumn: 'tenant_id',
    key: (w) => ({ tenant_id: w.tenantId, kind: 'payhere' }),
    fresh: (w) => ({ tenant_id: w.tenantId, kind: 'payhere', config: '{}' }),
  },
  tenant_settings: {
    access: 'projection',
    singleton: true,
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.settingsId }),
    fresh: (w) => ({ tenant_id: w.tenantId }),
  },
  invoices: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.invoiceId }),
    fresh: freshInvoice,
    crossTenantRefs: { student: (a, b) => ({ ...freshInvoice(a), student_id: b.studentUserId }) },
  },
  invoice_lines: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.lineId }),
    fresh: freshLine,
    crossTenantRefs: {
      invoice: (a, b) => ({ ...freshLine(a), invoice_id: b.invoiceId }),
      enrollment: (a, b) => ({ ...freshLine(a), enrollment_id: b.spareEnrollmentId }),
      class: (a, b) => ({ ...freshLine(a), class_id: b.classId }),
    },
  },
  payments: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.paymentId }),
    fresh: freshPayment,
    crossTenantRefs: {
      student: (a, b) => ({ ...freshPayment(a), student_id: b.studentUserId }),
      receivedBy: (a, b) => ({ ...freshPayment(a), received_by: b.staffUserId }),
      reversal: (a, b) => ({
        ...freshPayment(a),
        method: 'reversal',
        amount_cents: -250000,
        reverses_payment_id: b.paymentId,
      }),
    },
  },
  payment_allocations: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ payment_id: w.paymentId, invoice_line_id: w.lineId }),
    fresh: freshAllocation,
    crossTenantRefs: {
      payment: (a, b) => ({ ...freshAllocation(a), payment_id: b.sparePaymentId }),
      line: (a, b) => ({ ...freshAllocation(a), invoice_line_id: b.lineId }),
    },
  },
  receipts: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.receiptId }),
    fresh: freshReceipt,
    crossTenantRefs: { payment: (a, b) => ({ ...freshReceipt(a), payment_id: b.sparePaymentId }) },
  },
  tenants: {
    access: 'settings',
    tenantColumn: 'id',
    key: (w) => ({ id: w.tenantId }),
    fresh: (w) => ({
      slug: `iso-fresh-${w.tag}`,
      name: 'Fresh tenant',
      plan: 'tutor',
      student_no_prefix: 'FR',
    }),
  },
  tenant_domains: {
    access: 'read',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.domainId }),
    fresh: (w) => ({ tenant_id: w.tenantId, host: `fresh-${w.tag}.example.test` }),
  },
  tenant_users: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.staffUserId }),
    fresh: (w) => ({
      tenant_id: w.tenantId,
      kind: 'staff',
      phone: '+94770000009',
      display_name: 'Fresh Staff',
      password_hash: 'test-hash',
    }),
  },
  staff_roles: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.staffRoleId }),
    fresh: freshStaffRole,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshStaffRole(home), user_id: other.staffUserId }),
    },
  },
  students: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ user_id: w.studentUserId }),
    fresh: freshStudent,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshStudent(home), user_id: other.spareStudentUserId }),
    },
  },
  student_cards: {
    access: 'projection',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.cardId }),
    fresh: freshCard,
    crossTenantRefs: {
      student: (a, b) => ({ ...freshCard(a), student_id: b.studentUserId }),
      issuedBy: (a, b) => ({ ...freshCard(a), issued_by: b.staffUserId }),
      activatedBy: (a, b) => ({
        ...freshCard(a),
        activated_at: new Date(),
        activated_by: b.staffUserId,
      }),
      revokedBy: (a, b) => ({ ...freshCard(a), revoked_by: b.staffUserId }),
    },
  },
  devices: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.deviceId }),
    fresh: freshDevice,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshDevice(home), user_id: other.studentUserId }),
      signedOutBy: (home, other) => ({
        ...freshDevice(home),
        signed_out_at: new Date(),
        signed_out_by: other.staffUserId,
      }),
    },
  },
  sessions: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.sessionId }),
    fresh: freshSession,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshSession(home), user_id: other.studentUserId }),
      device: (home, other) => ({ ...freshSession(home), device_id: other.deviceId }),
    },
  },
  halls: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.hallId }),
    fresh: freshHall,
  },
  classes: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.classId }),
    fresh: freshClass,
    crossTenantRefs: {
      teacher: (home, other) => ({ ...freshClass(home), teacher_id: other.staffUserId }),
      hall: (home, other) => ({ ...freshClass(home), hall_id: other.hallId }),
    },
  },
  class_schedules: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.scheduleId }),
    fresh: freshSchedule,
    crossTenantRefs: {
      class: (home, other) => ({ ...freshSchedule(home), class_id: other.classId }),
    },
  },
  enrollments: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.enrollmentId }),
    fresh: freshEnrollment,
    crossTenantRefs: {
      class: (home, other) => ({ ...freshEnrollment(home), class_id: other.classId }),
      student: (home, other) => ({ ...freshEnrollment(home), student_id: other.studentUserId }),
    },
  },
  guardians: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.guardianId }),
    fresh: freshGuardian,
    crossTenantRefs: {
      student: (home, other) => ({ ...freshGuardian(home), student_id: other.studentUserId }),
    },
  },
  tenant_counters: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ tenant_id: w.tenantId, kind: 'student', period: '' }),
    fresh: (w) => ({ tenant_id: w.tenantId, kind: 'receipt', period: '2026', value: 1 }),
  },
  audit_logs: {
    access: 'append',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.auditLogId }),
    fresh: (w) => ({
      tenant_id: w.tenantId,
      actor_kind: 'system',
      action: 'test.fresh',
      entity: 'tenant',
      entity_id: w.tenantId,
    }),
  },
  otp_challenges: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.otpChallengeId }),
    fresh: freshOtpChallenge,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshOtpChallenge(home), user_id: other.studentUserId }),
    },
  },
  auth_tickets: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.authTicketId }),
    fresh: freshAuthTicket,
    crossTenantRefs: {
      user: (home, other) => ({ ...freshAuthTicket(home), user_id: other.studentUserId }),
    },
  },
  staff_invites: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.staffInviteId }),
    fresh: freshStaffInvite,
    crossTenantRefs: {
      invitedBy: (home, other) => ({ ...freshStaffInvite(home), invited_by: other.staffUserId }),
      acceptedUser: (home, other) => ({
        ...freshStaffInvite(home),
        accepted_at: new Date(),
        accepted_user_id: other.staffUserId,
      }),
    },
  },
  import_jobs: {
    access: 'full',
    tenantColumn: 'tenant_id',
    key: (w) => ({ id: w.importJobId }),
    fresh: freshImportJob,
    crossTenantRefs: {
      createdBy: (home, other) => ({ ...freshImportJob(home), created_by: other.staffUserId }),
    },
  },
} satisfies Record<TableName, TableSpec>;

export const TABLE_NAMES = Object.keys(TABLES) as TableName[];

export function spec(name: TableName): TableSpec {
  return TABLES[name];
}

// Generic, parameterised statements: identifiers via sql.identifier, values as bind parameters.

const columnList = (row: Row) =>
  sql.join(
    Object.keys(row).map((column) => sql.identifier(column)),
    sql`, `,
  );
const valueList = (row: Row) =>
  sql.join(
    Object.values(row).map((value) => sql`${Array.isArray(value) ? sql.param(value) : value}`),
    sql`, `,
  );

export function whereKey(key: Row): SQL {
  return sql.join(
    Object.entries(key).map(([column, value]) => sql`${sql.identifier(column)} = ${value}`),
    sql` and `,
  );
}

export const insertRow = (table: string, row: Row) =>
  sql`insert into ${sql.identifier(table)} (${columnList(row)}) values (${valueList(row)})`;

export const selectTenantIds = (table: string, tenantColumn: string) =>
  sql`select ${sql.identifier(tenantColumn)}::text as tenant from ${sql.identifier(table)}`;

/** A no-op update (sets the tenant column to itself) — affects 0 rows when RLS hides the row. */
export const touchRow = (table: string, tenantColumn: string, key: Row) =>
  sql`update ${sql.identifier(table)} set ${sql.identifier(tenantColumn)} = ${sql.identifier(tenantColumn)} where ${whereKey(key)}`;

export const moveRow = (table: string, tenantColumn: string, key: Row, toTenant: string) =>
  sql`update ${sql.identifier(table)} set ${sql.identifier(tenantColumn)} = ${toTenant} where ${whereKey(key)}`;

export const deleteRow = (table: string, key: Row) =>
  sql`delete from ${sql.identifier(table)} where ${whereKey(key)}`;

function one<T>(rows: T[], what: string): T {
  const [row] = rows;
  if (row === undefined) throw new Error(`${what} insert returned nothing`);
  return row;
}

/** Build one tenant's world as the owner, in one transaction, with typed Drizzle inserts. */
export async function createWorld(owner: Db, label: string, includeLedger = true): Promise<World> {
  const tag = uniqueTag();
  const slug = `iso-${label}-${tag}`;
  const domainHost = `${label}-${tag}.example.test`;
  return owner.transaction(async (tx) => {
    let tenantId = '';
    while (!tenantId) {
      const prefix = [...uniqueTag().slice(0, 4)]
        .map((c) => String.fromCharCode(65 + parseInt(c, 16)))
        .join('');
      const [tenant] = await tx
        .insert(schema.tenants)
        .values({
          slug,
          name: `Isolation ${label} ${tag}`,
          plan: 'institute',
          studentNoPrefix: prefix,
        })
        .onConflictDoNothing({ target: schema.tenants.studentNoPrefix })
        .returning({ id: schema.tenants.id });
      tenantId = tenant?.id ?? '';
    }

    const domain = one(
      await tx
        .insert(schema.tenantDomains)
        .values({ tenantId, host: domainHost, verifiedAt: new Date(), isPrimary: true })
        .returning({ id: schema.tenantDomains.id }),
      'domain',
    );

    const user = (kind: 'staff' | 'student', phone: string, displayName: string) =>
      tx
        .insert(schema.tenantUsers)
        .values({ tenantId, kind, phone, displayName, passwordHash: 'test-hash' })
        .returning({ id: schema.tenantUsers.id })
        .then((rows) => one(rows, displayName));
    const staff = await user('staff', '+94770000001', 'Staff');
    const student = await user('student', '+94770000002', 'Student');
    const spare = await user('student', '+94770000003', 'Spare');

    const role = one(
      await tx
        .insert(schema.staffRoles)
        .values({ tenantId, userId: staff.id, role: 'owner' })
        .returning({ id: schema.staffRoles.id }),
      'staff role',
    );
    await tx.insert(schema.students).values({ tenantId, userId: student.id, studentNo: 'IS-0001' });

    const device = one(
      await tx
        .insert(schema.devices)
        .values({ tenantId, userId: student.id, tokenHash: hash('a'), label: 'Chrome on Android' })
        .returning({ id: schema.devices.id }),
      'device',
    );
    const session = one(
      await tx
        .insert(schema.sessions)
        .values({
          tenantId,
          userId: student.id,
          tokenHash: hash('b'),
          familyId: randomUUID(),
          deviceId: device.id,
          expiresAt: inOneHour(),
        })
        .returning({ id: schema.sessions.id }),
      'session',
    );

    const hall = one(
      await tx
        .insert(schema.halls)
        .values({ tenantId, name: 'Hall A', capacity: 120 })
        .returning({ id: schema.halls.id }),
      'hall',
    );
    const klass = one(
      await tx
        .insert(schema.classes)
        .values({
          tenantId,
          name: '2027 A/L Physics Theory',
          grade: '2027 A/L',
          medium: 'sinhala',
          teacherId: staff.id,
          hallId: hall.id,
          feeCents: 250_000,
          place: 'hall',
        })
        .returning({ id: schema.classes.id }),
      'class',
    );
    const schedule = one(
      await tx
        .insert(schema.classSchedules)
        .values({
          tenantId,
          classId: klass.id,
          weekday: 6,
          startTime: '08:00',
          durationMinutes: 120,
        })
        .returning({ id: schema.classSchedules.id }),
      'schedule',
    );
    const enrollment = one(
      await tx
        .insert(schema.enrollments)
        .values({ tenantId, classId: klass.id, studentId: student.id, fromMonth: '2026-09-01' })
        .returning({ id: schema.enrollments.id }),
      'enrollment',
    );

    const guardian = one(
      await tx
        .insert(schema.guardians)
        .values({
          tenantId,
          studentId: student.id,
          name: 'Guardian',
          relation: 'mother',
          phone: '+94770000066',
        })
        .returning({ id: schema.guardians.id }),
      'guardian',
    );
    await tx.insert(schema.tenantCounters).values({ tenantId, kind: 'student', value: 1 });
    const audit = one(
      await tx
        .insert(schema.auditLogs)
        .values({
          tenantId,
          actorKind: 'system',
          action: 'tenant.create',
          entity: 'tenant',
          entityId: tenantId,
        })
        .returning({ id: schema.auditLogs.id }),
      'audit log',
    );

    const otp = one(
      await tx
        .insert(schema.otpChallenges)
        .values({
          tenantId,
          phone: '+94770000002',
          userId: student.id,
          purpose: 'password_reset',
          codeHash: hash('e'),
          expiresAt: inOneHour(),
        })
        .returning({ id: schema.otpChallenges.id }),
      'otp challenge',
    );
    const ticket = one(
      await tx
        .insert(schema.authTickets)
        .values({
          tenantId,
          userId: staff.id,
          kind: 'two_step',
          tokenHash: hash('e'),
          codeHash: hash('e'),
          expiresAt: inOneHour(),
        })
        .returning({ id: schema.authTickets.id }),
      'auth ticket',
    );
    const invite = one(
      await tx
        .insert(schema.staffInvites)
        .values({
          tenantId,
          displayName: 'Invitee',
          phone: '+94770000007',
          role: 'cashier',
          tokenHash: hash('e'),
          invitedBy: staff.id,
          expiresAt: inOneHour(),
        })
        .returning({ id: schema.staffInvites.id }),
      'staff invite',
    );

    const importJob = one(
      await tx
        .insert(schema.importJobs)
        .values({ tenantId, createdBy: staff.id, options: { sendWelcomeSms: false }, input: [] })
        .returning({ id: schema.importJobs.id }),
      'import job',
    );

    const ledger = includeLedger
      ? await (async () => {
          await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
          const settings = one(
            await tx.insert(schema.tenantSettings).values({ tenantId }).returning(),
            'settings',
          );
          await tx.insert(schema.tenantIntegrations).values({
            tenantId,
            kind: 'payhere',
            config: { enabled: false, mode: 'sandbox', merchantId: null, lastTest: null },
          });
          const spareEnrollment = one(
            await tx
              .insert(schema.enrollments)
              .values({
                tenantId,
                classId: klass.id,
                studentId: student.id,
                fromMonth: '2026-09-01',
              })
              .returning(),
            'spare enrolment',
          );
          const invoice = one(
            await tx
              .insert(schema.invoices)
              .values({
                tenantId,
                studentId: student.id,
                number: 'IS-I-26-09-IS-0001',
                month: '2026-09-01',
                dueOn: '2026-09-05',
                status: 'paid',
                paidCents: 250000,
              })
              .returning(),
            'invoice',
          );
          const line = one(
            await tx
              .insert(schema.invoiceLines)
              .values({
                tenantId,
                invoiceId: invoice.id,
                enrollmentId: enrollment.id,
                classId: klass.id,
                month: '2026-09-01',
                amountCents: 250000,
              })
              .returning(),
            'line',
          );
          const payment = one(
            await tx
              .insert(schema.payments)
              .values({
                tenantId,
                studentId: student.id,
                method: 'cash',
                amountCents: 250000,
                idempotencyKey: 'world-payment',
                receivedBy: staff.id,
              })
              .returning(),
            'payment',
          );
          const sparePayment = one(
            await tx
              .insert(schema.payments)
              .values({
                tenantId,
                studentId: student.id,
                method: 'cash',
                amountCents: 250000,
                idempotencyKey: 'spare-payment',
              })
              .returning(),
            'spare payment',
          );
          await tx.insert(schema.paymentAllocations).values({
            tenantId,
            paymentId: payment.id,
            invoiceLineId: line.id,
            amountCents: 250000,
          });
          const receipt = one(
            await tx
              .insert(schema.receipts)
              .values({ tenantId, paymentId: payment.id, number: 'IS-R-26-00001' })
              .returning(),
            'receipt',
          );
          // SMS wallet: credit as the owner (what staff tooling does), then spend one message.
          const messages = await tx
            .insert(schema.smsMessages)
            .values([
              {
                tenantId,
                messageId: `world-${tag}`,
                template: 'fee.reminder',
                segments: 1,
                costCents: 500,
                status: 'sent',
              },
              {
                tenantId,
                messageId: `spare-${tag}`,
                template: 'fee.reminder',
                segments: 1,
                costCents: 500,
              },
            ])
            .returning();
          const topUp = one(
            await tx
              .insert(schema.smsWalletLedger)
              .values({ tenantId, kind: 'top_up', amountCents: 100_000, note: 'world' })
              .returning(),
            'sms top-up',
          );
          await tx.insert(schema.smsWalletLedger).values({
            tenantId,
            kind: 'send',
            amountCents: -500,
            messageId: `world-${tag}`,
            segments: 1,
          });
          const wallet = one(await tx.select().from(schema.smsWallets), 'sms wallet');
          const topUpRequest = one(
            await tx
              .insert(schema.smsTopUpRequests)
              .values({ tenantId, amountCents: 100_000, requestedBy: staff.id })
              .returning(),
            'sms top-up request',
          );
          const upload = (name: string, processed: boolean) =>
            tx
              .insert(schema.uploads)
              .values({
                tenantId,
                kind: 'slip',
                createdBy: student.id,
                contentType: 'image/jpeg',
                sizeBytes: 1000,
                objectKey: `${tenantId}/slips/2026/10/${name}.heic`,
                ...(processed
                  ? {
                      status: 'processed' as const,
                      processedKey: `${tenantId}/slips/2026/10/${name}.jpg`,
                      processedAt: new Date(),
                    }
                  : {}),
              })
              .returning()
              .then((rows) => one(rows, `upload ${name}`));
          const slipUpload = await upload('world', true);
          const spareSlipUpload = await upload('spare', true);
          const pendingUpload = await upload('pending', false);
          const slip = (uploadId: string) =>
            tx
              .insert(schema.bankSlips)
              .values({
                tenantId,
                studentId: student.id,
                uploadId,
                status: 'submitted',
                amountCents: 250000,
                reference: 'TX 0001',
                referenceNorm: 'TX0001',
                slipDate: '2026-09-03',
              })
              .returning()
              .then((rows) => one(rows, 'slip'));
          const worldSlip = await slip(slipUpload.id);
          const spareSlip = await slip(spareSlipUpload.id);
          const slipLine = one(
            await tx
              .insert(schema.bankSlipLines)
              .values({ tenantId, slipId: worldSlip.id, invoiceLineId: line.id })
              .returning(),
            'slip line',
          );
          const checkout = () =>
            tx
              .insert(schema.payhereCheckouts)
              .values({
                tenantId,
                kind: 'fees',
                studentId: student.id,
                createdBy: student.id,
                amountCents: 250000,
                merchantId: '1211149',
                mode: 'sandbox',
                expiresAt: inOneHour(),
              })
              .returning()
              .then((rows) => one(rows, 'checkout'));
          const worldCheckout = await checkout();
          const spareCheckout = await checkout();
          const checkoutLine = one(
            await tx
              .insert(schema.payhereCheckoutLines)
              .values({ tenantId, checkoutId: worldCheckout.id, invoiceLineId: line.id })
              .returning(),
            'checkout line',
          );
          return {
            checkoutId: worldCheckout.id,
            spareCheckoutId: spareCheckout.id,
            checkoutLineId: checkoutLine.id,
            smsWalletId: wallet.id,
            smsMessageId: one(
              messages.filter((m) => m.messageId === `world-${tag}`),
              'sms message',
            ).id,
            smsSpareMessageId: `spare-${tag}`,
            smsLedgerId: topUp.id,
            smsTopUpRequestId: topUpRequest.id,
            uploadId: pendingUpload.id,
            slipId: worldSlip.id,
            spareSlipId: spareSlip.id,
            slipLineId: slipLine.id,
            invoiceId: invoice.id,
            lineId: line.id,
            paymentId: payment.id,
            sparePaymentId: sparePayment.id,
            spareEnrollmentId: spareEnrollment.id,
            receiptId: receipt.id,
            settingsId: settings.id,
          };
        })()
      : {
          checkoutId: '',
          spareCheckoutId: '',
          checkoutLineId: '',
          smsWalletId: '',
          smsMessageId: '',
          smsSpareMessageId: '',
          smsLedgerId: '',
          smsTopUpRequestId: '',
          invoiceId: '',
          lineId: '',
          paymentId: '',
          sparePaymentId: '',
          spareEnrollmentId: '',
          receiptId: '',
          settingsId: '',
          uploadId: '',
          slipId: '',
          spareSlipId: '',
          slipLineId: '',
        };

    await tx.execute(sql`select set_config('app.tenant_id', ${tenantId}, true)`);
    const card = includeLedger
      ? one(
          await tx
            .insert(schema.studentCards)
            .values({
              tenantId,
              studentId: student.id,
              code: 'IS-0001-1',
              cardSeq: 1,
              kind: 'temporary',
              formats: ['barcode'],
              status: 'active',
              activatedAt: new Date(),
              activatedBy: staff.id,
              issuedBy: staff.id,
            })
            .returning(),
          'card',
        )
      : { id: '' };
    const lesson = one(
      await tx
        .insert(schema.lessons)
        .values({
          tenantId,
          classId: klass.id,
          month: '2026-10-01',
          title: 'World lesson',
          source: 'youtube',
          access: 'free',
          status: 'ready',
          releaseAt: new Date(),
          youtubeId: 'abcdefghi_0',
          createdBy: staff.id,
        })
        .returning(),
      'lesson',
    );
    // Two uploaded lessons: one with its provider row, one still without (for `fresh`).
    const [videoId, spareVideoId] = [randomUUID(), randomUUID()];
    const videoLessons = await tx
      .insert(schema.lessons)
      .values(
        [videoId, spareVideoId].map((id) => ({
          tenantId,
          classId: klass.id,
          month: '2026-10-01',
          title: 'World video',
          source: 'video' as const,
          access: 'paid' as const,
          status: 'ready' as const,
          releaseAt: new Date(),
          videoId: id,
          createdBy: staff.id,
        })),
      )
      .returning({ id: schema.lessons.id, videoId: schema.lessons.videoId });
    const spareLessonId = one(
      videoLessons.filter((l) => l.videoId === spareVideoId),
      'lesson',
    ).id;
    const tute = one(
      await tx
        .insert(schema.lessonTutes)
        .values({
          tenantId,
          lessonId: lesson.id,
          name: 'Tute 07.pdf',
          sizeBytes: 1024,
          objectKey: `${tenantId}/tutes/2026/10/world.pdf`,
          createdBy: staff.id,
        })
        .returning(),
      'tute',
    );
    const spareTute = one(
      await tx
        .insert(schema.lessonTutes)
        .values({
          tenantId,
          lessonId: lesson.id,
          name: 'Tute 06.pdf',
          sizeBytes: 1024,
          objectKey: `${tenantId}/tutes/2026/10/deleted.pdf`,
          createdBy: staff.id,
          deletedAt: new Date(),
        })
        .returning(),
      'deleted tute',
    );
    const tuteCopy = one(
      await tx
        .insert(schema.tuteCopies)
        .values({
          tenantId,
          tuteId: tute.id,
          studentId: student.id,
          objectKey: `${tenantId}/tute-copies/2026/10/world.pdf`,
          requestedAt: new Date(),
        })
        .returning(),
      'tute copy',
    );
    const lessonVideo = one(
      await tx.insert(schema.lessonVideos).values({ tenantId, videoId }).returning(),
      'lesson video',
    );
    const progress = one(
      await tx
        .insert(schema.lessonProgress)
        .values({ tenantId, lessonId: lesson.id, studentId: student.id })
        .returning(),
      'lesson progress',
    );
    const usage = one(
      await tx.insert(schema.usageDaily).values({ tenantId, day: '2026-10-01' }).returning(),
      'usage day',
    );
    const sessions = await tx
      .insert(schema.classSessions)
      .values(
        ['2026-10-03T02:30:00Z', '2026-10-10T02:30:00Z', '2026-10-24T02:30:00Z'].map((at) => ({
          tenantId,
          classId: klass.id,
          startsAt: new Date(at),
          durationMinutes: 120,
          place: 'hall' as const,
        })),
      )
      .returning({ id: schema.classSessions.id });
    const [classSession, spareClassSession, liveClassSession] = sessions;
    if (!classSession || !spareClassSession || !liveClassSession)
      throw new Error('class session insert failed');
    const series = one(
      await tx
        .insert(schema.sessionSeries)
        .values({
          tenantId,
          classId: klass.id,
          weekday: 6,
          startTime: '08:00',
          durationMinutes: 120,
          startsOn: '2026-10-03',
          createdBy: staff.id,
        })
        .returning({ id: schema.sessionSeries.id }),
      'series',
    );
    const liveRows = await tx
      .insert(schema.liveSessions)
      .values(
        [classSession.id, liveClassSession.id].map((sessionId) => ({
          tenantId,
          sessionId,
          createdBy: staff.id,
        })),
      )
      .returning({ id: schema.liveSessions.id });
    const [liveSession, spareLiveSession] = liveRows;
    if (!liveSession || !spareLiveSession) throw new Error('live session insert failed');
    const registrant = one(
      await tx
        .insert(schema.liveRegistrants)
        .values({
          tenantId,
          liveSessionId: liveSession.id,
          studentId: student.id,
          state: 'removed',
        })
        .returning({ id: schema.liveRegistrants.id }),
      'registrant',
    );
    const mark = one(
      await tx
        .insert(schema.attendance)
        .values({
          tenantId,
          sessionId: classSession.id,
          studentId: student.id,
          manualStatus: 'present',
          manualBy: staff.id,
          manualAt: new Date(),
        })
        .returning({ id: schema.attendance.id }),
      'attendance',
    );
    const attendanceSettings = one(
      await tx
        .insert(schema.attendanceSettings)
        .values({ tenantId })
        .returning({ id: schema.attendanceSettings.id }),
      'attendance settings',
    );
    const zoomConnection = one(
      await tx
        .insert(schema.zoomConnections)
        .values({
          tenantId,
          licensed: true,
          status: 'disconnected',
          connectedBy: staff.id,
          connectedAt: new Date(),
          tokensRefreshedAt: new Date(),
        })
        .returning({ id: schema.zoomConnections.id }),
      'zoom connection',
    );
    const zoomState = one(
      await tx
        .insert(schema.zoomOauthStates)
        .values({
          tenantId,
          stateHash: createHash('sha256').update(randomUUID()).digest('hex'),
          userId: staff.id,
          sessionId: session.id,
          returnHost: 'kamal.remix.lk',
          expiresAt: inOneHour(),
        })
        .returning({ id: schema.zoomOauthStates.id }),
      'zoom state',
    );
    return {
      zoomConnectionId: zoomConnection.id,
      zoomStateId: zoomState.id,
      classSessionId: classSession.id,
      spareClassSessionId: spareClassSession.id,
      seriesId: series.id,
      liveSessionId: liveSession.id,
      spareLiveSessionId: spareLiveSession.id,
      liveRegistrantId: registrant.id,
      attendanceId: mark.id,
      attendanceSettingsId: attendanceSettings.id,
      lessonProgressId: progress.id,
      usageDailyId: usage.id,
      cardId: card.id,
      lessonVideoId: lessonVideo.id,
      videoId,
      spareVideoId,
      spareLessonId,
      tuteId: tute.id,
      spareTuteId: spareTute.id,
      tuteCopyId: tuteCopy.id,
      lessonId: lesson.id,
      tag,
      tenantId,
      slug,
      domainHost,
      domainId: domain.id,
      staffUserId: staff.id,
      studentUserId: student.id,
      spareStudentUserId: spare.id,
      staffRoleId: role.id,
      deviceId: device.id,
      sessionId: session.id,
      hallId: hall.id,
      classId: klass.id,
      scheduleId: schedule.id,
      enrollmentId: enrollment.id,
      guardianId: guardian.id,
      auditLogId: audit.id,
      otpChallengeId: otp.id,
      authTicketId: ticket.id,
      staffInviteId: invite.id,
      importJobId: importJob.id,
      ...ledger,
    };
  });
}
