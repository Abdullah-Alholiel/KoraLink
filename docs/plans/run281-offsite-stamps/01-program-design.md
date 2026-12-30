# Run #281 — Offsite stamp anchoring + heartbeat Logger (P2-470 + P2-495)

## Gate 0 — Retro (2026-12-18, API lane, rotation 281%4=1)

- Context: run #280 shipped P2-488 (PR #401); owner-delegated session D-20261218-03 merged PRs
  #402/#403 (prod uploads backup, lawyer QC). No journal errors on any service (5h scan clean);
  Sentry zero new signatures.
- Reviewer A (run #281) confirmed the two boarded picks and found the shared root cause:
  **BOTH offsite scripts fail to anchor the remote month dir to the artifact's own stamp.**
  - `db-offsite-push.sh` extracted the stamp with fixed offsets that are off by two for every
    real dump name (`koralink-prod-…` = 14-char prefix, `koralink-staging-…` = 16) — the
    case-validation silently fell back to the run date EVERY run, so the documented
    "month-boundary retry lands on the same path" guarantee (comment at :223) never engaged.
  - `uploads-offsite-push.sh` never even attempted extraction (`:407` read the wall clock).
  - A single fixed offset CANNOT serve both dump names → regex extraction is the only correct shape.
  - Also: dead duplicate SKIP_PUSH block in uploads (second copy unreachable; first always exits).
- Fix:feat ratio healthy (fix-only lane); no new feature surface. No DECISIONS.md conflicts
  (D-20261218-03 owner-delegation covers OTHER clusters; this is reversible code work).

## Gates 1-3 — Program design (compact)

**Problem:** a month-boundary retry of an offsite backup push (or a run straddling midnight on
the 1st) writes ciphertext parts under the NEW month dir while the original push (and restore
docs, which glob by artifact name under the original dir) expects the OLD one; stale-part prune
is scoped to one month dir, so the old parts are never cleaned and restores miss by name.

**User story:** as the operator, a retried offsite backup must land its parts in the same repo
path as the original attempt — restore recipes must keep working across retries.

**Scope IN:** (1) regex stamp extraction (`grep -oE '20[0-9]{6}'`, first match) feeding
YYYY/MM in BOTH scripts, validated fallback to run date retained; (2) remove the dead duplicate
SKIP_PUSH block in uploads; (3) heartbeat.service.ts console.warn ×2 → Nest Logger (P2-495,
same messages); (4) tripwire pins in offsite-sharded-push.spec.ts + heartbeat spec spies moved
to Logger.prototype.
**Scope OUT:** uploads idempotency/digest state (Reviewer A MINOR — unbounded re-push; board
row follow-up); media.service.ts manual updated_at stamps (MINOR, P3); wallet TTL sweep
(P2-493 — needs owner-noise posture); chat-cap prose branch (P2-488 territory).

**Contracts:** no API surface changes; no migrations; no schema/i18n/DTO deltas. Gate 3
checklist: N/A (no endpoint/type/frontend touchpoints) — verified zero-diff surface:
`git diff --stat` = 2 shell scripts + 1 TS service + 2 spec files.

## Gate 4 — Slices & verification

1. Slice 1 (P2-470): db script regex extraction + uploads regex extraction + dead-block removal
   + bash -n + simulation matrix (12-31 archive → 2026/12 regardless of run date; junk name →
   run-date fallback; first-match semantics pinned).
2. Slice 2 (P2-495): Logger injection + this.logger.warn ×2 + spec spy migration + source
   tripwire (no console.* in the service, Logger constructed with service name).
3. Gates: scoped jest 4 suites (50 tests), full API jest, `npx tsc --noEmit` 0,
   `npx turbo run build --concurrency=1` (KORALINK_NO_RESTART=1, gate-build only).
