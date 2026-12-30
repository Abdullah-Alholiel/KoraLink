# Run #305 — P2-513 broadcast ledger truthful counters

## Gate 0 — Retro (touched area audit)

Area: broadcast delivery ledger (apps/api/src/modules/notifications/).
Recent commits on the surface: PR #358 (ledger introduced, per-chunk resilience),
#377 (listers report listing truth), run #260 (drill-down live-500 alias fix),
PR #430/#431 (admin top-up intents + polish — adjacent ops surface).

Debt found: notifications.service.ts `writeDeliveryLedger` counted every
submitted row as "written" (`written += Math.min(2000, rows.length - i)`),
but `onConflictDoNothing` silently drops rows whose (activity_id, user_id)
unique key already exists — a replayed send logged `written=N failed=0`
while inserting fewer than N rows. Reviewer A flagged it run #293 (MINOR,
parent-verified); the ops log line is the ledger-loss signal, so truth
matters. This cycle fixes exactly that. No other debt in the surface:
Reviewer A run #305 sweep of the API modules came back clean on all 7
standing bug classes (eq-null, ::uuid casts, unguarded mutations, console.*,
escapeLikePattern, bare-returning mutations, hex boundary).

Admin-area check (P2-530 surface): sibling tree quiet at pick time; lane
branched from origin/staging tip e70c832e. No admin files touched.

## Gates 1-3 — Program design (compact)

- Problem: ledger counters conflate submitted vs actually-inserted rows.
- User story: as ops, reading the journal line `broadcast delivery ledger
  partially written … written=N failed=M`, I can trust N as the real ledger
  delta; replayed sends surface as `skipped=M` instead of inflating N.
- Scope: IN — writeDeliveryLedger counter semantics + log line + spec pins.
  OUT — drill-down API shape (unchanged), broadcasts stats JSONB (unchanged),
  admin UI (unchanged), DB schema (no migration — additive code-only change).
- Contract: writeDeliveryLedger stays private, returns void, best-effort
  (never throws). Public behavior of sendAdminBroadcast unchanged
  (usersReached/deliveredDevices untouched — the ledger is observability).
- Drizzle: `.returning({ userId })` on the existing
  insert().values(chunk).onConflictDoNothing() chain — postgres.js returns
  only inserted rows; `skipped = chunk.length - inserted.length`.
- i18n: none (API log line only).
- Risk: low — chunk-failure accounting unchanged; new skipped counter only
  refines the log text. The ledger spec's DB stub gained a returning() leg.

## Gate 3 contract checklist

- [x] No mutation endpoint shape changed (writeDeliveryLedger is private,
      fire-and-forget; callers unchanged at :308/:586).
- [x] Frontend types untouched (no API surface delta).
- [x] No adapter/i18n changes required (log-only).
- [x] No schema.ts / migration delta (P2-513 is semantics-only).
- [x] Spec pins: returning()-chain tripwire + written-counts-inserted test.
