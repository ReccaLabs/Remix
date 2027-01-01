import { describe, expect, it } from 'vitest';
import { totalsOf, type RosterEntry } from './roster';

const entry = (over: Partial<RosterEntry> = {}): RosterEntry => ({
  enrolled: true,
  paid: true,
  status: null,
  ...over,
});

describe('attendance totals (ADR 0011 §9)', () => {
  it('counts late and left early as present', () => {
    const rows = (['present', 'late', 'left_early', 'absent', null] as const).map((status) =>
      entry({ status }),
    );
    expect(totalsOf('hall', rows)).toEqual({ expected: 5, present: 3, absent: 1, unmarked: 1 });
  });

  it('expects unpaid students in a hall or hybrid class, not in an online one', () => {
    const rows = [entry({ paid: false }), entry({ paid: false, status: 'absent' })];
    for (const place of ['hall', 'hybrid'] as const)
      expect(totalsOf(place, rows)).toEqual({ expected: 2, present: 0, absent: 1, unmarked: 1 });
    expect(totalsOf('online', rows)).toEqual({ expected: 0, present: 0, absent: 0, unmarked: 0 });
  });

  it('counts an unpaid online student who was marked as there', () => {
    expect(totalsOf('online', [entry({ paid: false, status: 'present' })])).toEqual({
      expected: 1,
      present: 1,
      absent: 0,
      unmarked: 0,
    });
  });

  it('keeps the record of a student who left the class, and expects nothing else of them', () => {
    const left = (status: RosterEntry['status']) => entry({ enrolled: false, status });
    expect(totalsOf('hall', [left('absent'), left('present'), left(null)])).toEqual({
      expected: 2,
      present: 1,
      absent: 1,
      unmarked: 0,
    });
  });
});
