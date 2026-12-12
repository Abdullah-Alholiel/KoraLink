# Run #269 — P2-467 calendar-token withTimestamp alignment

## Gate 0 (retro, scoped)
- Area: users.service calendar-token paths (P2-446 surface, PRs #360/#361/#366).
- Reviewer A run #269 MINOR, parent-verified: `ensureCalendarToken` mint (:357) and
  `revokeCalendarToken` (:381) use bare `.set({...})`; the house convention wraps payloads in
  `withTimestamp` (apps/api/src/common/utils/timestamp.ts) — 17 explicit sites across services,
  auth.service.ts uses it on the adjacent users-table writes.
- Schema comment at apps/api/src/database/schema.ts:294-296 is self-contradictory
  ("$onUpdateFn sets updated_at" vs "services must explicitly pass") — Drizzle's $onUpdateFn
  fires only on `.set()` calls that Drizzle deems changing; the house convention is the explicit
  pass. Comment fixed to state ONE rule.
- No admin surface, no migrations, no API contract change (calendar-token endpoints' JSON
  shapes unchanged; only the users.updated_at column value on those two writes changes).

## Gates 1-3 (compact contract)
- Problem: `updated_at` silently stalls on calendar mint/revoke.
- User story: none visible (ledger hygiene — freshness data for support/audit queries).
- Scope: 2 `.set()` payloads wrapped + comment fix. OUT: any endpoint/DTO/i18n change.
- Contracts: unchanged (both methods return the same shapes: `{token}` / void + 404).
- Verification checklist: ✓ mutation shapes unchanged ✓ no adapter/i18n keys touched ✓
  existing suites cover both paths (P2-457 status spec + consent spec green pre-change).

## Gate 4 slices
1. Wrap both `.set()` payloads with `withTimestamp` + fix the schema comment (one commit).
2. Gates: users/calendar suites + tsc + turbo build --concurrency=1 (lane, KORALINK_NO_RESTART=1).
