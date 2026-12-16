# Run #254 — Program Design (Gates 1–3 compact)

## Problem
The host publish flow understates and mislabels money truth:
- Sticky footer shows the single-instance pitch cost; the wallet charge is ×repeatWeeks (series matches).
- The itemised platform-fee row is labeled with bundling copy ("Includes platform fee").

## User story
As a host about to publish (especially a weekly series), I see the REAL per-week and series-total money figures and a correctly-labeled fee line before I confirm — EN+AR.

## Scope
IN: CostFooter props + render, HostMatchForm wiring, i18n keys EN+AR, test pins.
OUT: P2-441 live-margin endpoint (estimate drift), P2-435 roster-member authz, PublishWarningSheet (already truthful), API changes (none).

## Contract (Gate 3)
### CostFooterProps additions
```ts
repeatWeeks?: number;        // default 1 — number of weekly instances
totalPitchCostSar?: number | null;  // pitchCostSar × repeatWeeks when >1, else omit/null
```
### Render contract
- `host.pitchCost` row: label `host.pitchCostWeekly` when repeatWeeks>1 (value = single-instance cost), plus a new bold total row `host.totalPitchCost` = `pitchCostSar × repeatWeeks`.
- Fee row label: NEW key `host.platformFeeLine` (EN "Platform fee" / AR "رسوم المنصة") on BOTH CostFooter and PaymentSheet — bundling copy stays for prose elsewhere but is no longer a row label.
- Single-instance series (repeatWeeks 1/undefined): footer renders EXACTLY as today (no total row, old label key retained for zero diff elsewhere).
- formatMoney everywhere, Arabic-Indic numerals preserved by locale.

### i18n keys (EN + AR, exact)
| key | EN | AR |
|---|---|---|
| host.pitchCostWeekly | Pitch cost (per week): | تكلفة الملعب (أسبوعياً): |
| host.totalPitchCost | Total for {weeks, plural, one {# week} other {# weeks}} | الإجمالي لـ {weeks, plural, one {أسبوع واحد} other {# أسابيع}} |
| host.platformFeeLine | Platform fee | رسوم المنصة |
| payment.platformFeeLine | Platform fee | رسوم المنصة |

### Component signatures
- CostFooter: `repeatWeeks?: number`, `totalPitchCostSar?: number | null` — total row renders only when `repeatWeeks>1 && totalPitchCostSar>0`.
- HostMatchForm passes `repeatWeeks={repeatWeeks}` and `totalPitchCostSar={repeatWeeks>1 ? pitchCostSar*repeatWeeks : null}`.
- PaymentSheet: label key swap only.

## Verification checklist (Gate 3 → 4)
- [x] Mutation endpoints: NONE touched (no API change).
- [x] Frontend types: optional props, no breaking change.
- [x] Adapter functions: none touched.
- [x] No field silently undefined: totals guarded by `typeof checks`.
- [x] i18n keys exist EN+AR before build (parity asserted in test).
