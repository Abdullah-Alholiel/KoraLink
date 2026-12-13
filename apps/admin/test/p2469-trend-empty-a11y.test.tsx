// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import ar from '@/messages/ar.json';
import WeeklyTrendChart from '@/components/WeeklyTrendChart';

/**
 * P2-469 (run #270) — the partner trend chart renders a real empty state and
 * carries an accessible name:
 *  - Reviewer B run #270 design lens: the component used to `return null` on
 *    an empty series, silently removing the whole "Last 7 days" card for a
 *    new/quiet partner (5-UX-state violation: no empty state).
 *  - Same pass adds role="img" + a composed aria-label on the chart region
 *    (screen readers previously got nothing from the recharts SVG).
 *  - Pins: empty-state body per locale, aria-label composition, non-empty
 *    path intact (chart + legend), and the EN+AR parity of the new key.
 *
 * Recharts is mocked (jsdom lacks the SVG measurement ResponsiveContainer
 * needs; the chart internals are not under test here — the empty-state and
 * the a11y attributes are).
 */
vi.mock('recharts', () => ({
  ResponsiveContainer: ({ children }: { children: React.ReactNode }) => (
    <div data-testid="rc-container">{children}</div>
  ),
  ComposedChart: ({ children }: { children?: React.ReactNode }) => (
    <div>{children}</div>
  ),
  Bar: () => null,
  Line: () => null,
  Tooltip: () => null,
  XAxis: () => null,
  YAxis: () => null,
  CartesianGrid: () => null,
}));

type Msgs = Record<string, Record<string, string>>;
const enM = en as unknown as Msgs;
const arM = ar as unknown as Msgs;

const SERIES = [
  { date: '2026-12-07', bookedSlots: 2, revenue: 150 },
  { date: '2026-12-08', bookedSlots: 0, revenue: 0 },
];

function renderChart(props: { data: typeof SERIES; locale: 'en' | 'ar' }) {
  const messages = props.locale === 'ar' ? (arM as never) : (enM as never);
  return render(
    <NextIntlClientProvider
      locale={props.locale}
      messages={messages}
      onError={(err) => {
        // Mirror the app's AdminI18nProvider (no onError → next-intl logs,
        // never throws): the messages tree carries one literal dotted key
        // ('partner.dashboard2') which raises INVALID_KEY on resolution;
        // sibling tests tolerate exactly this code. Anything else fails the
        // test (e.g. a MISSING_MESSAGE on the new trendEmpty key).
        if (err.code !== 'INVALID_KEY') throw err;
      }}
    >
      <WeeklyTrendChart data={props.data} />
    </NextIntlClientProvider>,
  );
}

beforeEach(() => {
  document.documentElement.lang = 'en';
});
afterEach(() => {
  cleanup();
  document.documentElement.lang = 'en';
});

describe('P2-469 trend chart empty state + a11y (run #270)', () => {
  it('empty series renders the card shell with the localized empty-state line (en)', () => {
    document.documentElement.lang = 'en';
    renderChart({ data: [], locale: 'en' });
    expect(screen.getByText('Last 7 days')).toBeTruthy();
    expect(screen.getByText('No bookings in the last 7 days')).toBeTruthy();
  });

  it('empty series renders the localized empty-state line (ar, parity pin)', () => {
    document.documentElement.lang = 'ar';
    renderChart({ data: [], locale: 'ar' });
    expect(screen.getByText('آخر ٧ أيام')).toBeTruthy();
    expect(screen.getByText('لا حجوزات في آخر ٧ أيام')).toBeTruthy();
  });

  it('chart region carries role=img + composed aria-label (accessible name)', () => {
    renderChart({ data: SERIES, locale: 'en' });
    const chart = screen.getByRole('img');
    expect(chart.getAttribute('aria-label')).toBe(
      'Last 7 days — Booked slots / Revenue (SAR)',
    );
  });

  it('non-empty path unchanged: title + chart + both legend entries render', () => {
    renderChart({ data: SERIES, locale: 'en' });
    expect(screen.getByText('Last 7 days')).toBeTruthy();
    expect(screen.getByRole('img')).toBeTruthy();
    expect(screen.getByText('Booked slots')).toBeTruthy();
    expect(screen.getByText('Revenue (SAR)')).toBeTruthy();
  });

  it('source tripwire: the component never returns null for empty data again', () => {
    const { readFileSync } = require('node:fs');
    const { join } = require('node:path');
    const src = readFileSync(
      join(__dirname, '..', 'src', 'components', 'WeeklyTrendChart.tsx'),
      'utf8',
    );
    expect(/return\s+null\s*;/.test(src)).toBe(false);
  });
});
