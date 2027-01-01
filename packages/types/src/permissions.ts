import type { StaffRole } from './api/auth';

/**
 * Staff permissions (STF-01/02). The API checks them in guards (deny by default) and the admin UI
 * uses the same table only to hide controls. Teachers are additionally limited to the classes in
 * their `classScope` (STF-02) — that filter is applied in queries, not here.
 */
export const PERMISSIONS = [
  'dashboard.view',
  'students.read',
  'students.write',
  'students.import',
  'students.devices',
  'classes.read',
  'classes.write',
  'enrollments.write',
  'staff.manage',
  'settings.manage',
  // Phase 3 - money (ADR 0008).
  'fees.read',
  'fees.collect',
  'fees.reverse',
  'fees.settings',
  'sms.send',
  'sms.wallet',
  // Phase 4 - lessons (ADR 0010). Teachers: only their own classes (STF-02).
  'lessons.read',
  'lessons.write',
  // What the whole institute used (LES-11), so not for teachers.
  'usage.read',
  // Phase 5 - live classes and attendance (ADR 0011). Teachers: only their own classes (STF-02), so
  // pass the permission to `visibleClassIds`. `live.write` includes the host link of the class.
  // Connecting Zoom and the attendance settings are `settings.manage`.
  'live.read',
  'live.write',
  'attendance.read',
  'attendance.write',
] as const;
export type Permission = (typeof PERMISSIONS)[number];

const ALL: readonly Permission[] = PERMISSIONS;
const OWNER_ONLY: readonly Permission[] = [
  'staff.manage',
  'settings.manage',
  'fees.reverse',
  'fees.settings',
  'sms.wallet',
];

export const ROLE_PERMISSIONS: Readonly<Record<StaffRole, readonly Permission[]>> = {
  owner: ALL,
  // Admins run the institute day to day but cannot change staff, settings or money rules, and
  // cannot reverse payments (FEE-11: owner only).
  admin: ALL.filter((p) => !OWNER_ONLY.includes(p)),
  teacher: [
    'dashboard.view',
    'students.read',
    'classes.read',
    'lessons.read',
    'lessons.write',
    'live.read',
    'live.write',
    'attendance.read',
    'attendance.write',
  ],
  cashier: ['dashboard.view', 'students.read', 'classes.read', 'fees.read', 'fees.collect'],
  gatekeeper: ['students.read'],
};

/** True when any of the user's roles grants the permission. */
export function can(roles: readonly StaffRole[], permission: Permission): boolean {
  return roles.some((role) => ROLE_PERMISSIONS[role].includes(permission));
}

/**
 * Roles whose data access is limited to their assigned classes (STF-02). With a `permission`, only
 * the roles that grant it count: a teacher who is also a cashier still writes lessons as a teacher.
 */
export function isClassScoped(roles: readonly StaffRole[], permission?: Permission): boolean {
  const granting = permission ? roles.filter((role) => can([role], permission)) : roles;
  return granting.length > 0 && granting.every((role) => role === 'teacher');
}
