/**
 * Browser-facing paths (what the user sees in the address bar, before the proxy adds the
 * internal area prefix). Screen → route map: DESIGN.md §4.2–4.4.
 */
export const TENANT_PATHS = {
  home: '/',
  studentLogin: '/login',
  staffLogin: '/admin/login',
  /** AUTH-02/07/09 SMS-code flows (phone → code → new password). */
  studentForgot: '/login/forgot',
  studentFirst: '/login/first',
  studentUnlock: '/login/unlock',
  staffForgot: '/admin/login/forgot',
  staffUnlock: '/admin/login/unlock',
  /** AUTH-07 — the token travels only in the fragment: `/admin/invite#<token>`. */
  staffInvite: '/admin/invite',
} as const;

/** Student portal (DESIGN.md §4.2). Bottom tabs: Home · Classes · Pay · Live · Me. */
export const PORTAL_PATHS = {
  home: '/app',
  classes: '/app/classes',
  /** One lesson. Link to it with `lessonHref` (lib/learn.ts): it needs a full page load. */
  lessons: '/app/lessons',
  pay: '/app/pay',
  live: '/app/live',
  me: '/app/me',
} as const;

/** Institute admin (DESIGN.md §4.3). Phone tabs: Home · Students · Fees · Classes · More. */
export const ADMIN_PATHS = {
  home: '/admin',
  students: '/admin/students',
  fees: '/admin/fees',
  classes: '/admin/classes',
  lessons: '/admin/lessons',
  live: '/admin/live',
  more: '/admin/more',
  /** CLS-06 — the weekly timetable. */
  timetable: '/admin/classes/timetable',
  /** Settings → General (owner), Theme (owner, TEN-03), Halls (CLS-05), Staff and roles (owner). */
  settings: '/admin/settings',
  theme: '/admin/settings/theme',
  paymentsSettings: '/admin/settings/payments',
  feeSettings: '/admin/settings/fees',
  smsSettings: '/admin/settings/sms',
  halls: '/admin/settings/halls',
  /** SET-04 / LIV-01 — the Zoom card. */
  integrations: '/admin/settings/integrations',
  staff: '/admin/settings/staff',
} as const;

export const PLATFORM_PATHS = {
  home: '/',
  login: '/login',
  /** Where Zoom lands a browser ReMix knows nothing about (ADR 0011 §1). */
  zoom: '/zoom',
} as const;
