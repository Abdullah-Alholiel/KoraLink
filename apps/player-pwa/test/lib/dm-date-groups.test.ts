import { describe, it, expect } from 'vitest';
import { getDateGroup, groupMessages } from '@/lib/dm-date-groups';

// P2-519 (run #296): DM date-divider grouping defects.
const t = (k: string) => k;
const NOW = new Date(2026, 11, 26, 12, 0, 0); // Dec 26 2026 local
const at = (y: number, m: number, d: number, h = 10) => new Date(y, m, d, h).toISOString();

describe('getDateGroup', () => {
  it('today / yesterday / older', () => {
    expect(getDateGroup(at(2026, 11, 26), NOW)).toBe('today');
    expect(getDateGroup(at(2026, 11, 25), NOW)).toBe('yesterday');
    expect(getDateGroup(at(2026, 11, 20), NOW)).toBe('older');
  });

  it('future date is upcoming, never today', () => {
    expect(getDateGroup(at(2026, 11, 27), NOW)).toBe('upcoming');
    expect(getDateGroup(at(2027, 0, 5), NOW)).toBe('upcoming');
  });

  it('invalid timestamp does not land under today', () => {
    expect(getDateGroup('not-a-date', NOW)).toBe('older');
  });
});

describe('groupMessages', () => {
  it('labels future messages with messages.upcoming', () => {
    const g = groupMessages([{ id: 'a', createdAt: at(2026, 11, 28) }], t, 'en', NOW.getTime());
    expect(g).toHaveLength(1);
    expect(g[0].label).toBe('messages.upcoming');
  });

  it('does not merge the same month/day across different years', () => {
    const msgs = [
      { id: 'y25', createdAt: at(2025, 11, 3) },
      { id: 'y26', createdAt: at(2026, 11, 3) },
    ];
    for (const locale of ['en', 'ar']) {
      const g = groupMessages(msgs, t, locale, NOW.getTime());
      expect(g).toHaveLength(2);
      expect(g[0].label).not.toBe(g[1].label);
    }
  });

  it('group keys are the first message id and unique', () => {
    const msgs = [
      { id: 'm1', createdAt: at(2025, 11, 3, 9) },
      { id: 'm2', createdAt: at(2025, 11, 3, 11) },
      { id: 'm3', createdAt: at(2026, 11, 3) },
      { id: 'm4', createdAt: at(2026, 11, 25) },
      { id: 'm5', createdAt: at(2026, 11, 26) },
      { id: 'm6', createdAt: at(2026, 11, 27) },
    ];
    const g = groupMessages(msgs, t, 'en', NOW.getTime());
    expect(g.map((x) => x.key)).toEqual(['m1', 'm3', 'm4', 'm5', 'm6']);
    expect(new Set(g.map((x) => x.key)).size).toBe(g.length);
    expect(g[0].messages.map((m) => m.id)).toEqual(['m1', 'm2']);
  });

  it('a bad timestamp does not throw', () => {
    expect(() =>
      groupMessages([{ id: 'x', createdAt: 'garbage' }], t, 'en', NOW.getTime()),
    ).not.toThrow();
  });

  it('a bad timestamp renders the localized Older pill, never an empty divider (PR-Agent r1)', () => {
    const g = groupMessages([{ id: 'x', createdAt: 'garbage' }], t, 'en', NOW.getTime());
    expect(g).toHaveLength(1);
    expect(g[0].label).toBe('messages.older');
    expect(g[0].label.length).toBeGreaterThan(0);
  });
});
