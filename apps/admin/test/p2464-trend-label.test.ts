import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { trendLabel } from '@/components/WeeklyTrendChart';

/**
 * P2-464 (run #266) — the 7-day trend chart labels a `YYYY-MM-DD` key
 * deterministically (pure string math, no Date round-trip):
 *  - The old form `new Date(`${date}T00:00:00`).toLocaleDateString(...)`
 *    parsed the key in the RUNTIME's local zone; on a UTC server (or any
 *    non-Riyadh renderer) a Riyadh key could label-shift a day.
 *  - Pins: exact label output for known keys, malformed-key passthrough,
 *    and a source tripwire banning the Date round-trip in this component.
 */
const COMP = join(__dirname, '..', 'src', 'components', 'WeeklyTrendChart.tsx');

describe('P2-464 trendLabel deterministic DD Mon formatting', () => {
  it('formats known keys exactly (en-GB short-month shape preserved)', () => {
    expect(trendLabel('2026-12-07')).toBe('07 Dec');
    expect(trendLabel('2026-01-01')).toBe('01 Jan');
    expect(trendLabel('2026-03-09')).toBe('09 Mar');
  });

  it('passes malformed keys through unchanged (never NaN/undefined)', () => {
    expect(trendLabel('')).toBe('');
    expect(trendLabel('not-a-date')).toBe('not-a-date');
    expect(trendLabel('2026-13-40')).toBe('2026-13-40');
  });

  it('source tripwire: the component no longer round-trips keys through Date', () => {
    const src = readFileSync(COMP, 'utf8');
    expect(src.includes('new Date(`${p.date}')).toBe(false);
    expect(src.includes('toLocaleDateString')).toBe(false);
    expect(src.includes('trendLabel(p.date)')).toBe(true);
  });
});
