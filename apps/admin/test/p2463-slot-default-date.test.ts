import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * P2-463 (run #266) — the add-single-slot form default date:
 *  1. SlotManager.tsx must NOT seed slot_date from new Date().toISOString()
 *     (a UTC key that is TOMORROW in Riyadh during 00:00–03:00 local — the
 *     exact TZ class P2-124 fixed for the week grid in the same component).
 *  2. It must sync from lib/week's local-calendar helper on mount and keep
 *     the add button disabled until a date exists (never submit an empty
 *     date).
 *  3. lib/week.ts exports localDateKey (local Date → YYYY-MM-DD).
 *  4. No new i18n keys (copy unchanged).
 */
const COMP = join(__dirname, '..', 'src', 'components', 'SlotManager.tsx');
const WEEK = join(__dirname, '..', 'src', 'lib', 'week.ts');

describe('P2-463 slot default date is local-calendar, not UTC', () => {
  it('SlotManager no longer seeds slot_date from toISOString()', () => {
    const src = readFileSync(COMP, 'utf8');
    expect(src.includes("new Date().toISOString()")).toBe(false);
  });

  it('SlotManager null-seeds slot_date and syncs on mount via localDateKey', () => {
    const src = readFileSync(COMP, 'utf8');
    expect(src.includes("slot_date: ''")).toBe(true);
    expect(src.includes("slot_date: localDateKey(new Date())")).toBe(true);
    // mount sync is an effect (never render-path Date math)
    expect(/\n\s*useEffect\(\(\) => \{\s*\n\s*setOneSlot\(/.test(src)).toBe(true);
  });

  it('add button is disabled until slot_date exists', () => {
    const src = readFileSync(COMP, 'utf8');
    // P2-499 (run #286): the guard grew the offline term — the slot_date
    // emptiness term stays load-bearing (disabled until a date exists).
    expect(src.includes('disabled={busyAction || !oneSlot.slot_date || !online}')).toBe(true);
  });

  it('lib/week.ts exports localDateKey (local calendar, not toISOString)', () => {
    const src = readFileSync(WEEK, 'utf8');
    expect(src.includes('export function localDateKey')).toBe(true);
    const fn = src.slice(src.indexOf('export function localDateKey'));
    expect(fn.includes('toISOString()')).toBe(false);
  });

  it('i18n: slotManager ns carries the existing add-form keys in EN+AR (no new keys)', () => {
    const dir = join(__dirname, '..', 'src', 'messages');
    for (const locale of ['en', 'ar'] as const) {
      const all = JSON.parse(
        readFileSync(join(dir, `${locale}.json`), 'utf8'),
      ) as Record<string, Record<string, string>>;
      const ns = all.slotManager;
      expect(ns.addSingleTitle).toBeTruthy();
      expect(ns.date).toBeTruthy();
      expect(ns.addSlot).toBeTruthy();
      expect(ns.couldNotAdd).toBeTruthy();
    }
  });
});
