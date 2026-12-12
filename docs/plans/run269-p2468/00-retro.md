# Run #269 — P2-468 trend-chart money formatting through the console helper

## Gate 0 (retro, scoped)
- Area: admin partner dashboard trend chart. Reviewer B run #269 P1 design-lens: the chart's
  private `formatSar()` hardcodes `SAR ` + en-US numerals.
- Claims≠facts REFINEMENT (parent, post-boarding): the console already carries a locale-aware
  money helper — `apps/admin/src/lib/utils.ts formatMoney(value)` (locale from `<html lang>`,
  ar → `1,234 ر.س` / en → `SAR 1,234`), consumers on dashboard/venues pages. Its "Latin digits"
  shape is a RECORDED DELIBERATE convention (finance numbers pinned en-US after run #22/#42
  device-locale instability lessons). So the defect is NOT "no Arabic-Indic numerals in admin"
  — it is that the chart bypassed the console's locale-aware currency-label convention with a
  private en-only formatter. The P2-468 board row's "Arabic-Indic" fix shape is corrected here;
  the console convention (recorded in utils.ts + run #42) WINS over the marketing default
  (DECISIONS ledger has no admin-console money ruling; the in-repo recorded convention governs).
- Fix: delete the private `formatSar`, route the tooltip through `formatMoney` from `@/lib/utils`.
- No API change, no i18n keys (trendRevenue label already localized).

## Gates 1-3 (compact contract)
- Tooltip money value: previously `SAR 1,234` fixed; now `formatMoney(revenue)` = locale-aware
  (`SAR 1,234` en / `1,234 ر.س` ar). Y-axis stays a bare count/scale (no currency) — unchanged.
- Component props/exports unchanged (`trendLabel` export preserved for the P2-464 pins).

## Gate 4 slices
1. One-slice fix + pins in a new test file `p2468-trend-money.test.ts` (behavioral: ar/en shapes
   via the helper; tripwire: no private SAR formatter in the component; existing P2-464 tripwire
   untouched). Gates: admin vitest + tsc + turbo --concurrency=1 (lane, KORALINK_NO_RESTART=1).
