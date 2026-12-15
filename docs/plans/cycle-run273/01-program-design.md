# Run #273 — Program design (compact, per worker requests)

## D-20261214-01 — Privacy analytics truth-at-launch + free-beta lawyer question

### Problem
The privacy notice states product analytics run on PostHog (US cloud). At launch the PostHog key is
empty by choice (D-20261124-03) and `ObservabilityProvider.initPostHog()` returns early — the notice
states something that does not happen (copy-truth class, cf. P2-438).

### Scope
- `apps/player-pwa/src/messages/en.json` + `ar.json`: `privacySharingBody1` (:1201 both) and
  `privacyCookiesBody1` (:1232 both) — analytics clause reworded to "not active at launch; would be
  disclosed before being enabled". Sentry (EU) mention stays (live). Kingdom-hosting substrings
  preserved (p218 pins: EN 'servers inside the Kingdom (Riyadh)', AR 'على خوادم داخل المملكة (الرياض)').
- `apps/player-pwa/test/p218-legal-truth-pins.test.ts`: new truth pins (no-run claim absence + new
  phrasing presence + Kingdom substrings + EN/AR parity).
- `docs/legal/lawyer-package/questions.md`: NEW Q10 (free invite beta clause: venue paid offline,
  no warranty / as-is, data may reset) + one Q5 cross-ref bullet (analytics enable ⇒ settle US
  transfer basis first, cross-ref Q6). Q1–Q9 untouched; whole file remains draft-for-lawyer.

### Contract (Gate 3 checklist)
- [x] JSON shape unchanged — 4 string values edited, zero keys added/removed; parity asserted by pin.
- [x] Test assertions target stable substrings, not whole-sentence equality (reword-safe).
- [x] questions.md style matched to existing sections (Facts / Question / What we will do).
- Gates: pwa vitest all green · pwa type-check 0 · turbo --concurrency=1 3/3 · both message files parse.

## D-20261214-02 — Sitting-sheet answers block + required-check step + banner reroute

### Scope
- `~/projects/life-os/readiness/owner-manual/v4-sitting-sheet.md`: top block "⚡ 20 minutes: these
  answers" (12 rows = every open owner ask + close line), Step 0 required-check wiring (exact gh api
  PUT with the 7 proven check contexts from PR #341; admin-token note; rollback line).
- Profile script `scripts/koralink-factory-counters.py:95`: the repeated banner now POINTS at the
  sheet's answers block instead of demanding a line-1 warning (the report keeps one short pointer).

### Out of scope
- Actually flipping branch protection (owner/admin token; factory PAT correctly 403s).
- Any D-ID literal from the worker request that does not exist in the ledger — the block maps the
  REAL open asks (claims≠facts).
