# Run #304 — P2-530 Program Design (Gates 1-3 compact)

## Problem (user story)
As a KoraLink ops admin reconciling wallet top-ups, I need to (a) understand what each status
means without tribal knowledge, (b) filter the ledger to a created-at date range ("what aged out
last night?"), and (c) copy a full payment id from the drawer to cross-check Moyasar's dashboard.
Reviewer B (run #303) verified all three residuals on PR #430.

## Scope
IN: status legend (truthful domain semantics), createdFrom/createdTo range filter (API + UI),
drawer copy-payment-id button, reconcile-audit `before` parity fold-in (Reviewer B #304 finding),
spec pins for all of it.
OUT: any money-path change (verify/reconcile writers untouched), new endpoints, PWA surfaces,
CSV columns (paymentId already exported in full).

## Architecture delta
- `ListTopupIntentsDto` += `createdFrom?`/`createdTo?` (`@IsOptional() @IsISO8601()`).
- `AdminTopupIntentsService.list()` += two ADDITIVE AND conditions (parameterized `i.created_at >= / <=`;
  no short-circuit of the existing predicate — venue-feed additive rule).
- `AdminTopupIntentsService.reconcile()` captures `before = { pending: <count> }` via one
  parameterized count query before the sweep (parity with verify()'s truthful pre-state).
- `apps/admin` topups page: legend block (4 status rows), two native `<input type="date">`
  filters (page state → query params, page reset to 1 on change), drawer copy button
  (`navigator.clipboard.writeText` + execCommand fallback → `paymentIdCopied` note).
- i18n: `topups` ns EN+AR (9 new keys), parity pinned.

## Exact contract shapes
- `GET /api/v1/admin/topup-intents?createdFrom=2026-12-29&createdTo=2026-12-30` (ISO-8601 date;
  invalid format → Nest 400 via DTO wall; valid-but-impossible ranges return the empty set, like SQL).
- List response shape UNCHANGED: `{ items, total, page, perPage, hasMore }`.
- Reconcile audit entry gains `before: { pending: number }` (was `null`); `after` stays the outcome.
- No other wire shape changes. TS signatures:
  `list(dto: ListTopupIntentsDto): Promise<{items; total; page; perPage; hasMore}>` (unchanged).

## i18n keys (EN + AR, `topups` namespace)
legendTitle, legendPending, legendCredited, legendFailed, dateFrom, dateTo, clearDates,
copyPaymentId, paymentIdCopied — truth rules: pending says money has NOT landed; failed says
expired/declined, no money moved, may re-heal if a paid payment is proven (t_b8468d98 wording);
credited says verified + landed to the player's wallet.

## Gate 3 checklist
- [x] No mutation endpoint touched → mutation-return rule not applicable (list only; reconcile
  returns the existing outcome).
- [x] Frontend types unchanged (AdminTopupIntent untouched).
- [x] Adapter functions: none needed (admin console reads API shape directly per house pattern).
- [x] No field silently undefined: new query params are optional; UI sends only when set.
- [x] i18n keys in BOTH locales before build.
- [x] Additive-only SQL (no predicate short-circuit).
