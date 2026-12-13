'use client';

import { useMemo } from 'react';
import { useTranslations } from 'next-intl';
import { formatMoney } from '@/lib/utils';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';

interface TrendPoint {
  date: string;
  bookedSlots: number;
  revenue: number;
}

interface WeeklyTrendChartProps {
  data: TrendPoint[];
}

/** P2-464 (run #266): `YYYY-MM-DD` → `DD Mon` WITHOUT a Date round-trip —
 * parsing the key in the runtime's local zone let a UTC server (or any
 * non-Riyadh renderer) label-shift a day. Pure string math, deterministic. */
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

export function trendLabel(date: string): string {
  const m = /^(\d{4})-((?:0[1-9])|(?:1[0-2]))-((?:0[1-9])|(?:[12]\d)|(?:3[01]))$/.exec(date);
  if (!m) return date;
  return `${m[3]} ${MONTHS[Number(m[2]) - 1] ?? ''}`.trim();
}

/** 7-day trend (server-aggregated series): booked-slot bars + revenue line. */
export default function WeeklyTrendChart({ data }: WeeklyTrendChartProps) {
  const t = useTranslations('partner.dashboard2');

  const labels = useMemo(
    () =>
      data.map((p) => ({
        ...p,
        // P2-464 (run #266): deterministic `DD Mon` label — the previous
        // Date round-trip parsed the key in the runtime's local zone, so a
        // UTC server (or any non-Riyadh renderer) could label-shift a day.
        day: trendLabel(p.date),
      })),
    [data],
  );

  // P2-469 (run #270): an empty series used to `return null`, silently
  // removing the whole "Last 7 days" card for a new/quiet partner (Reviewer B
  // design lens: 5-UX-state violation — no empty state). The card shell now
  // renders in every data state; the chart body carries an accessible name.
  if (!labels.length) {
    return (
      <div className="rounded-xl border border-gray-200 bg-white p-5">
        <h2 className="mb-4 text-sm font-semibold text-gray-900">{t('trendTitle')}</h2>
        <p className="py-10 text-center text-sm text-gray-500">{t('trendEmpty')}</p>
      </div>
    );
  }

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <h2 className="mb-4 text-sm font-semibold text-gray-900">{t('trendTitle')}</h2>
      <div
        className="h-56 w-full"
        dir="ltr"
        role="img"
        aria-label={`${t('trendTitle')} — ${t('trendBooked')} / ${t('trendRevenue')}`}
      >
        <ResponsiveContainer width="100%" height="100%">
          <ComposedChart data={labels} margin={{ top: 8, right: 8, left: -12, bottom: 0 }}>
            <CartesianGrid strokeDasharray="3 3" stroke="#f0f0f0" vertical={false} />
            <XAxis dataKey="day" tick={{ fontSize: 11, fill: '#9ca3af' }} axisLine={false} tickLine={false} />
            <YAxis
              yAxisId="slots"
              tick={{ fontSize: 11, fill: '#9ca3af' }}
              axisLine={false}
              tickLine={false}
              allowDecimals={false}
            />
            <YAxis yAxisId="rev" orientation="right" hide />
            <Tooltip
              contentStyle={{ borderRadius: 12, border: '1px solid #e5e7eb', fontSize: 12 }}
              formatter={(value, name) => {
                if (name === 'revenue') return [formatMoney(Number(value)), t('trendRevenue')];
                return [value, t('trendBooked')];
              }}
            />
            <Bar yAxisId="slots" dataKey="bookedSlots" fill="#254132" radius={[4, 4, 0, 0]} barSize={22} name="booked" />
            <Line
              yAxisId="rev"
              type="monotone"
              dataKey="revenue"
              stroke="#d4494c"
              strokeWidth={2}
              dot={{ r: 3, fill: '#d4494c', strokeWidth: 0 }}
              name="revenue"
            />
          </ComposedChart>
        </ResponsiveContainer>
      </div>
      <div className="mt-2 flex items-center gap-4 text-[11px] text-gray-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="h-2.5 w-2.5 rounded-sm bg-[#254132]" /> {t('trendBooked')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="h-0.5 w-4 rounded bg-[#d4494c]" /> {t('trendRevenue')}
        </span>
      </div>
    </div>
  );
}

// P2-468 (run #269): the private hardcoded `SAR ` + en-US formatter that
// used to live here was REMOVED — the tooltip routes through the console's
// locale-aware money helper `formatMoney` (@/lib/utils): `SAR 1,234` (en) /
// `1,234 ر.س` (ar), per the console's recorded finance-numerals convention.
