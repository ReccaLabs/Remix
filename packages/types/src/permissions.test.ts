import { describe, expect, it } from 'vitest';
import { can, isClassScoped, PERMISSIONS, ROLE_PERMISSIONS } from './permissions';

describe('permissions', () => {
  it('gives the owner everything', () => {
    for (const p of PERMISSIONS) expect(can(['owner'], p)).toBe(true);
  });

  it('keeps staff and settings management with the owner only', () => {
    for (const role of ['admin', 'teacher', 'cashier', 'gatekeeper'] as const) {
      expect(can([role], 'staff.manage')).toBe(false);
      expect(can([role], 'settings.manage')).toBe(false);
    }
  });

  it('denies by default (no roles → nothing)', () => {
    for (const p of PERMISSIONS) expect(can([], p)).toBe(false);
  });

  it('lets owners, admins and teachers manage lessons, nobody else', () => {
    for (const p of ['lessons.read', 'lessons.write'] as const) {
      for (const role of ['owner', 'admin', 'teacher'] as const) expect(can([role], p)).toBe(true);
      for (const role of ['cashier', 'gatekeeper'] as const) expect(can([role], p)).toBe(false);
    }
  });

  it('shows institute-wide usage to owners and admins only', () => {
    for (const role of ['owner', 'admin'] as const) expect(can([role], 'usage.read')).toBe(true);
    for (const role of ['teacher', 'cashier', 'gatekeeper'] as const)
      expect(can([role], 'usage.read')).toBe(false);
  });

  it('lets owners, admins and teachers run live classes and attendance, nobody else', () => {
    for (const p of ['live.read', 'live.write', 'attendance.read', 'attendance.write'] as const) {
      for (const role of ['owner', 'admin', 'teacher'] as const) expect(can([role], p)).toBe(true);
      for (const role of ['cashier', 'gatekeeper'] as const) expect(can([role], p)).toBe(false);
    }
  });

  it('keeps a teacher with a second role inside their own live classes and registers', () => {
    for (const p of ['live.read', 'live.write', 'attendance.read', 'attendance.write'] as const) {
      expect(isClassScoped(['teacher', 'cashier'], p)).toBe(true);
      expect(isClassScoped(['teacher', 'gatekeeper'], p)).toBe(true);
      expect(isClassScoped(['teacher', 'admin'], p)).toBe(false);
      expect(isClassScoped(['cashier'], p)).toBe(false);
    }
  });

  it('lets teachers read people and classes but not change them', () => {
    expect(can(['teacher'], 'classes.read')).toBe(true);
    expect(can(['teacher'], 'classes.write')).toBe(false);
    expect(can(['teacher'], 'students.write')).toBe(false);
  });

  it('combines roles', () => {
    expect(can(['teacher', 'admin'], 'classes.write')).toBe(true);
  });

  it('scopes only pure teachers to their classes', () => {
    expect(isClassScoped(['teacher'])).toBe(true);
    expect(isClassScoped(['teacher', 'admin'])).toBe(false);
    expect(isClassScoped([])).toBe(false);
  });

  it('a second role widens the scope only for what that role may do itself', () => {
    expect(isClassScoped(['teacher', 'cashier'], 'lessons.write')).toBe(true);
    expect(isClassScoped(['teacher', 'gatekeeper'], 'lessons.read')).toBe(true);
    expect(isClassScoped(['teacher', 'cashier'], 'students.read')).toBe(false);
    expect(isClassScoped(['teacher', 'admin'], 'lessons.write')).toBe(false);
  });

  it('only lists known permissions', () => {
    for (const list of Object.values(ROLE_PERMISSIONS)) {
      for (const p of list) expect(PERMISSIONS).toContain(p);
    }
  });
});
