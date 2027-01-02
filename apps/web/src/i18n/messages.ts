import type admin from '../../messages/en/admin.json';
import type auth from '../../messages/en/auth.json';
import type classes from '../../messages/en/classes.json';
import type common from '../../messages/en/common.json';
import type importMessages from '../../messages/en/import.json';
import type errors from '../../messages/en/errors.json';
import type fees from '../../messages/en/fees.json';
import type learn from '../../messages/en/learn.json';
import type live from '../../messages/en/live.json';
import type lessons from '../../messages/en/lessons.json';
import type platform from '../../messages/en/platform.json';
import type portal from '../../messages/en/portal.json';
import type settings from '../../messages/en/settings.json';
import type staff from '../../messages/en/staff.json';
import type studentLive from '../../messages/en/studentLive.json';
import type students from '../../messages/en/students.json';
import type tenant from '../../messages/en/tenant.json';
import type uploads from '../../messages/en/uploads.json';
import type { Locale } from './config';

/** One file per namespace in messages/<locale>/. English is the reference for key types. */
export const NAMESPACES = [
  'common',
  'errors',
  'tenant',
  'auth',
  'portal',
  'admin',
  'platform',
  'students',
  'staff',
  'import',
  'classes',
  'settings',
  'fees',
  'learn',
  'lessons',
  'live',
  'studentLive',
  'uploads',
] as const;

export type Namespace = (typeof NAMESPACES)[number];

export interface Messages {
  common: typeof common;
  errors: typeof errors;
  tenant: typeof tenant;
  auth: typeof auth;
  portal: typeof portal;
  admin: typeof admin;
  platform: typeof platform;
  students: typeof students;
  staff: typeof staff;
  import: typeof importMessages;
  classes: typeof classes;
  settings: typeof settings;
  fees: typeof fees;
  learn: typeof learn;
  lessons: typeof lessons;
  live: typeof live;
  studentLive: typeof studentLive;
  uploads: typeof uploads;
}

declare module 'next-intl' {
  interface AppConfig {
    Locale: Locale;
    Messages: Messages;
  }
}
