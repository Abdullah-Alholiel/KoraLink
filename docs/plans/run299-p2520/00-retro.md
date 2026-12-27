# Run #299 — Gate 0 Retrospective (DB & Infra rotation, 2026-12-27)

## Scope audited
- Rotation focus: `apps/api/drizzle` (journal + snapshots + the TWO promote-riding migrations), schema.ts comments, seed, CSP, CORS, systemd units, sw.js.
- Recent commits since run #297 tip: run #298's PR #425 (`6c0fe89e`, admin error-surfacing) + docs tails.

## Findings (evidence-cited)

| # | Finding | Class | Disposition |
|---|---------|-------|-------------|
| 1 | Live staging journal = 70 rows, repo journal = 70 entries; every live hash matches its repo .sql sha256 and order matches. No phantom rows. | DB health | CLEAN — recorded |
| 2 | `apps/api/drizzle/gist_indexes.sql` committed with NO journal entry (legacy pre-drizzle artifact, commits 0dd99cdf/efd2d7a1); its objects (matches/venues location GiST idx) EXIST live via manual application; file is fully idempotent. | DB hygiene | Record-only (this doc); do NOT add a journal entry — migrator never ran it and objects exist |
| 3 | 0067/0068 snapshots omit `attachment_path`/`deleted_at`/`deleted_by` (drift 0066→0068, confirmed programmatically). Latent-only while drizzle-kit stays dead on this VPS. | DB hygiene | Folded into existing P2-88/P2-275 class (P2-275 evidence ADD). No new row (dedup discipline). |
| 4 | Journal tripwire specs (8/8) = the real gate; pass on staging tip. | gate | GREEN |
| 5 | schema.ts withTimestamp comment states the single rule (post-#374 truth); no drift found in spot-check. | docs | CLEAN |
| 6 | Reviewer A: migrations 0067/0068 verified ADDITIVE-ONLY (ADD COLUMN IF NOT EXISTS ×3, no data mutation) — safe to ride the next promote. | promote readiness | GREEN |
| 7 | Reviewer B run-#298 verification: all 4 claims (a)-(d) CONFIRMED (ancestor, 3 surfaces' catch+alert, census tripwire bites, release dirs carry 41d59b97). | previous-run verify | VERIFIED |
| 8 | P2-523/P2-524 board rows were NEVER landed despite run #298's report claiming they were boarded (mirror card t_9bfbb87f only). | bookkeeping | FIXED this run (rows added + mirror cards t_d30c2139/t_7ef152c4 linked) |
| 9 | Sentry 24h: only the two documented wallet-topup warning classes active; every error class last fired 12-17 or older; journal err 0 ×3. | error triage | CLEAN |
| 10 | Reviewer B claimed "no calendar export" — REFUTED (ICS route matches.controller.ts:76-79 + CalendarSubscribeRow on my-games; P2-446 built+verified run #261). Reviewer claims get claims≠facts treatment. | reviewer claims | REFUTED |

## Standing bug-class sweep (Reviewer A, parent-confirmed)
All clean on tip: ::uuid casts (comments only), eq-null (isNull used), ILIKE escape, guarded mutations, console.* in API, findOne-outside-tx, withTimestamp on new .set() writes. HEX LANE: clean (10/10 at baseline).

## Fix:feat ratio
Last ~20 commits: 1 fix-class PR (#425) vs feature/docs tails — healthy; no reactive loop.

## Decision → Gate 1
Proceed: build P2-520 (DM REST read fallback) via zeroshot lane — the top buildable non-owner-gated item (small vertical slice, user-visible offline-UX gap). Admin surfaces clean (no admin item picked; P2-523/524 are admin-lane pickups for a later run).
