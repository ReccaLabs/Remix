import type { ClassPlace } from '@remix/types';
import { attended, type AttendanceStatus, type AttendanceTotals } from '@remix/types/api';

/** What the register knows about one student of one session. */
export interface RosterEntry {
  /** In the class that month and not archived. */
  enrolled: boolean;
  /** `canAccess` for the month of the session. */
  paid: boolean;
  /** Effective status; null = not marked. */
  status: AttendanceStatus | null;
}

/**
 * ADR 0011 §9 — whether a student counts in the totals. An unpaid student of an online class was
 * not invited: they are never absent or unmarked, and count only if they were marked as there. A
 * hall or hybrid class expects everybody enrolled. A record stays counted after the student left.
 */
export function isCounted(place: ClassPlace, entry: RosterEntry): boolean {
  if (attended(entry.status)) return true;
  if (place === 'online' && !entry.paid) return false;
  return entry.enrolled || entry.status !== null;
}

export function totalsOf(place: ClassPlace, entries: Iterable<RosterEntry>): AttendanceTotals {
  const totals: AttendanceTotals = { expected: 0, present: 0, absent: 0, unmarked: 0 };
  for (const entry of entries) {
    if (!isCounted(place, entry)) continue;
    totals.expected += 1;
    if (entry.status === null) totals.unmarked += 1;
    else if (attended(entry.status)) totals.present += 1;
    else totals.absent += 1;
  }
  return totals;
}
