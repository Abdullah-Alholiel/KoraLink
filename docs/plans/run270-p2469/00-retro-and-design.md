# Run #270 — Cycle: P2-469 admin trend-chart empty-state + a11y (Admin lane, design lens)

## Gate 0 — Retrospective (compact)

**Baseline:** staging @ 486fd730 (run #269 docs tip; code tip ec8c9818 = PR #375).
Rotation 270%4=2 → **Admin lane** + mandatory design lens.

**Recent admin-area commits (Gate 0 audit):**
- `ec8c9818` PR #375 P2-468 trend-chart money → console formatMoney (PR-Agent r1 tripwire MINOR fixed same-PR)
- `b6da2812` PR #372 release-verify §3/§8 strict + per-app locks (D-20261211-01/02)
- `aad9b9f2` PR #371 P2-464 trend labels = deterministic string math (no Date round-trip)
- `3da4ea69` PR #370 P2-463 add-slot default date = local calendar (no UTC seed)

Fix:feat ratio in the recent admin window ≈ 4:0 fixes — the console is in a
post-review hardening phase; design-lens polish is the natural next surface.
No contract breaks, no migration churn in the window.

**Preflight state:** lock written with live scope `hermes-worker-cron-03ed02bc8d04-exec-0cc3390d22b347848b222682d5305093.scope`;
staging synced 0/0; gh auth OK (Abdullah-Alholiel); admin tree CLEAN at step-0
(ADMIN HOLD cleared); cutover-docs regression grep clean; all three services
active, API health 200; API error journal clean 5h; Sentry 24h signatures all
stale (≤ Dec 8) → no P0/P1 from triage.

**Reviewer findings (claims≠facts verified parent-side):**
- Reviewer A: zero CRITICAL/IMPORTANT/MINOR; hex 10/10 at baseline.
- Reviewer B: P2-467 + P2-468 run-#269 claims VERIFIED (both; flows spot-checked).
  Four design-lens P2s raised → parent disposition: #1 REAL (boarded as P2-469),
  #2 REAL folded into P2-469 (same component), #3 WEAK (downgraded — formatMoney
  is called with typed `number[]` from server aggregates; `?? 0`/NaN→0 path is
  the correct zero-revenue semantics; defensive-branch cosmetics only),
  #4 PARTIALLY REFUTED (admin HAS use-online hook + api.ts:85 offline
  classification + broadcasts guard P2-459; true residue = no GLOBAL passive
  offline banner → P3 note, not a P2 row).

**Launch-first rule (D-20261125-01):** production plan §2/§3 — all F-classified
conditions are DONE on staging and riding v4 (code side); remaining waits are
owner-gated (B3/B4/B5-live/B6/B7/B9/B10). No buildable F-item this run → one
line recorded: "No buildable production-plan item: all remaining §2/§3 waits are
owner-gated." Worker-request queue (D-20261128-03 rule): oldest = D-20261210-01
(sitting sheet corrections) — PARTIALLY executed (runs #264/#265 fixed the
manager-level faults; KC-11 ok; release-verify §3/§8 strict landed via PR #372;
the sheet itself was rewritten run #269 per D-20261212-01 which supersedes the
older ask's surface) → treated as executed-by-supersession, recorded on the
board row/DECISIONS line. D-20261210-02 (lawyer email draft) = DONE (draft
exists 12-10; SEND is owner-only). D-20261212-02 (sharded restore proof) =
executed run #269 (rehearsal-20261212, restore PASS). No unbuilt worker request
remains that is not owner-gated or superseded.

**KC disposition (D-20261204-13 C1):** KC-17 CANNOT close this run — the db
leg's first SHARDED run is tonight 04:00Z + uploads 04:47Z, i.e. AFTER this
run's window; pre-staged the disposition commands in the run report instead.
KC-18 (24h re-probe of PRs #374/#375): all four checks GREEN now (dist carries
`(0, timestamp_1.withTimestamp)({ calendar_token: token })` + `calendar_token: null` ×3;
health 200; /admin 307; ر.س marker in the (dashboard) layout chunk) → close `ok`.

## Gates 1-3 — Program design (compact, one doc)

**Problem:** `WeeklyTrendChart` renders `null` when the 7-day series is empty
(`WeeklyTrendChart.tsx:54`), so a new/quiet partner loses the whole "Last 7
days" card with no explanation (5-UX-state violation), and the chart exposes no
role/aria for screen readers (a11y).

**User story:** as a partner with no bookings in the window, I see the trend
card with a clear empty-state line instead of a silently missing card; as a
screen-reader user I get an accessible summary of the chart.

**Scope:** admin console only, one component + its i18n + one test file.
IN: empty-state render, role="img" + aria-label on the chart region, i18n keys
EN+AR, render pins + source tripwire. OUT: global offline banner (P3 note),
formatMoney NaN→dash (WEAK, rejected), partner-side data changes (none).

**Architecture delta:** render-only change in one client component. No API, no
schema, no adapter, no route. `partner/page.tsx` + `partner/earnings/page.tsx`
render `<WeeklyTrendChart data={...} />` unchanged — the card now renders in
all data states.

**Contract (Gate 3):**
- Component contract change: empty `data` previously → component vanishes
  (card absent); now → full card shell renders with `{t('trendEmpty')}` body.
  Non-empty rendering path byte-identical (same recharts markup).
- API JSON shapes: unchanged (server series `{date, bookedSlots, revenue}[]`
  consumed as-is; empty array is a legal server response).
- TS signatures: unchanged (`WeeklyTrendChartProps { data: TrendPoint[] }`).
- Adapter functions: none touched.
- i18n key contract: `partner.dashboard2.trendEmpty` = "No bookings in the
  last 7 days" (en) / "لا حجوزات في آخر ٧ أيام" (ar). Parity pinned by test.
- aria-label contract: `${t('trendTitle')} — ${t('trendBooked')} +
  ${t('trendRevenue')}` composed from existing keys (no new key needed).

**Contract verification checklist (Gate 3):**
- [✓] No mutation endpoints touched (read-only component) — N/A ✓
- [✓] Frontend types accept the server shape — unchanged ✓
- [✓] Adapter functions — none involved ✓
- [✓] No field silently undefined — `data` remains the required prop ✓
- [✓] i18n keys exist for every user-facing string (1 new key × 2 locales;
      aria-label composed from existing keys) ✓

**Vertical slices (Gate 4):**
1. Slice 1: component change (empty-state + role/aria) + i18n EN+AR + test file
   (render pins: empty-state body text, aria-label composition, non-empty path
   intact, parity tripwire) → turbo build --concurrency=1 + admin vitest green
   → commit → PR → CI green → squash → merged-tree rebuild + restart + verify.

**Observability (AGENTS.md §4):** render-only UI change in a client component;
no new error/money/auth paths — no new Sentry/Pino/PostHog wiring required
(existing fetch-level instrumentation covers the parent pages).

**Risks:** low. Recharts `role`/`aria-label` pass through to the wrapper div;
empty-state is plain JSX. i18n parity tripwire guards the new key.
