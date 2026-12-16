# Run #254 — Gate 0 Retro (fee-transparency lane)

**Scope touched:** PWA host publish flow (CostFooter, HostMatchForm), i18n (en/ar `host.*`, `payment.*`), new CostFooter test. No API, no admin, no schema.

## Recent-commit audit (fee/pricing area)
- `291ff747` (#347, run #253): platformFee line ADDED to CostFooter + PaymentSheet, derived from server `pitch_cost_sar`. Labels reused pre-existing bundling copy (`host.platformFee` = "Includes platform fee") — Reviewer B #254 flagged: an itemised ROW labeled as bundling prose is inverted copy. REAL (both components).
- `5bea8fff`..`90724b96`: docs/kanban only.
- P2-441 (live-margin endpoint) remains the boarded fix for estimate drift — NOT in this slice (new API surface, its own cycle).

## Findings this cycle
1. **IMPORTANT (B2, verified parent-side)** — sticky CostFooter shows only the single-instance pitch cost while the wallet charge covers `pitchCostSar × repeatWeeks` (deposit logic HostMatchForm.tsx:246, P1-64). The ×N truth exists only inside PublishWarningSheet. An 8-week host sees a footer ~7× under the real charge until the warning sheet opens.
2. **IMPORTANT (B3, verified parent-side)** — `host.platformFee` (CostFooter.tsx:54) and `payment.platformFee` (PaymentSheet.tsx:165) render "Includes platform fee" / "تشمل رسوم المنصة" as the LABEL of an itemised fee row — describes bundling, not the line. Copy inverted.
3. **P2-435 extension (reviewer B P0-1)** — StorageManager rendered with `openDispute?.id` on a cap 409: non-reporter roster members get a 404 from the list endpoint AND a manager bound to a dispute id they may not hold. Already boarded P2-435; ENRICHED with the PWA binding detail this run. No code here (authz-shape decision: roster-member variant copy vs extending list to roster = small product call; stays P3 boarding).
4. Reviewer A: hex clean (audit run confirms 379/379), no CRITICALs; MINOR sub-cent rounding (Math.round vs round2) accepted-as-is (inherent to share−cost derivation, sub-cent).
5. Sentry: all Failed-query clusters last fired ≤ 2026-11-30 (pre-cutover Neon era) — no new signatures. Journal error scan clean.

## Decision
Build #1+#2 as ONE vertical slice (money transparency before publish, user-visible). P2-433 (broadcast delivery records) deferred — needs schema; bigger surface than remaining-budget comfort after verification work. P2-441 stays its own cycle (new public endpoint).
