// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { formatMoney } from '@/lib/utils';

/**
 * P2-468 (run #269) — the partner trend chart's tooltip money value routes
 * through the console's locale-aware money helper instead of a private
 * hardcoded `SAR ` + en-US formatter:
 *  - Reviewer B run #269 design-lens: `WeeklyTrendChart.tsx` carried a local
 *    `formatSar()` → `SAR 1,234` in BOTH console locales; the console
 *    convention (lib/utils.ts, recorded after run #22/#42 device-locale
 *    lessons) localizes the currency label and pins the numerals.
 *  - Pins: en/ar output shapes via the helper, and a source tripwire banning
 *    the private formatter from the component.
 */
const COMP = join(__dirname, '..', 'src', 'components', 'WeeklyTrendChart.tsx');

describe('P2-468 trend-chart money routes through the console formatMoney helper', () => {
  it('en console: SAR prefix + grouped digits (byte-identical to the old en shape)', () => {
    document.documentElement.lang = 'en';
    expect(formatMoney(1234)).toBe('SAR 1,234');
    expect(formatMoney(0)).toBe('SAR 0');
  });

  it('ar console: localized currency label ر.س (console convention: Latin digits)', () => {
    document.documentElement.lang = 'ar';
    expect(formatMoney(1234)).toBe('1,234 ر.س');
    expect(formatMoney(0)).toBe('0 ر.س');
  });

  it('source tripwire: no private SAR formatter left in the chart component', () => {
    const src = readFileSync(COMP, 'utf8');
    expect(src.includes('formatSar')).toBe(false);
    // Quote-agnostic per PR-Agent r1 MINOR (PR #375): a double-quoted or
    // reformatted re-introduction must not evade the guard.
    expect(/toLocaleString\(\s*['"]en-US['"]\s*[,)]/.test(src)).toBe(false);
    expect(src.includes('formatMoney(Number(value))')).toBe(true);
  });
});
