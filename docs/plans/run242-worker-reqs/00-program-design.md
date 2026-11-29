# Run #242 — Worker-Request Batch (D-20261129-01 + D-20261129-02)

**Mode:** autonomous 4-Gate, compact (one doc for both items — both are docs/scripts, no
contracts to freeze). Step-0 launch-first pick: these two Life-OS WORKER requests are the
only unbuilt rows in kanban/DECISIONS.md (both appended 2026-11-29T03:43Z) and outrank the
board's notepad CSV pick per factory-loop skill step 0. The CSV 7-page batch (~2h sized in
run #241) does NOT fit the 12:15 slot after step-0 work — deferred to #243+ (recorded in
STATE notes + notepad, per Phase 3.5 "small completed beats large half-done" and the
release-lock-by-14:45 rule).

## Gate 0 — Retro (targeted)

- Area = cutover docs + backup script. Recent relevant commits: run #239 built
  `scripts/a2-preflight.sh` (restore drill, EXPECT_TABLES=30 base tables, dump floor
  4096 bytes); run #227 built F9 offsite push; run #221 built `docs/plans/cutover-flip-checklist.md`.
- Drift found: `docs/plans/prod-on-vps.md` §4 + C3/C4 + A4 row still tell the owner to
  DUMP from prod Neon. Neon is quota-dead (run #227 evidence: 1C events, last good dump
  2026-11-20 03:23Z, nightly backup failing since 2026-11-20/21; D-20261122-01 decided
  the no-Neon path). Following the doc would burn the owner's session on a dead DB.
- `scripts/db-backup-prod.sh` size floor (10000 bytes) contradicts the verified real dump
  size (~12 KB gzipped; a2-preflight.sh:73-77 documents ~12 KB / floor 4096). A healthy
  small DB would fail the backup as "suspiciously small" — false alarm on the very
  pipeline that protects prod.
- Both drifts were flagged by the Life-OS worker (D-20261129-01/-02). No admin-surface
  touched; ADMIN STATE CHECK n/a. DECISIONS.md read first: no owner decision contradicts
  these fixes (D-20261122-01 cutover decision SUPPORTS the no-Neon docs).

## Gates 1–3 (compact)

**Item A — D-20261129-01 cutover docs truth-fix (docs-only):**
- Problem: prod-on-vps.md §4 step 1 + C3 + C4 + §10 A4 assume a live Neon dump at cutover.
- Fix (docs/plans/prod-on-vps.md):
  1. §4 step 1: restore the PRESERVED dump `~/backups/koralink-prod-preserved/koralink-prod-20261120-032325.sql.gz`
     (12087 bytes, gzip -t verified run #239) using the `scripts/a2-preflight.sh` pattern.
     No Neon dump happens. Floor numbers stay (32 relations incl. 2 PostGIS views; 30 base
     tables per a2-preflight EXPECT_TABLES).
  2. §4 step 4 rollback: "flip back to Neon" → re-restore into a fresh container or hold
     DNS. Plus the explicit data-loss line: writes after 2026-11-20 03:23Z are lost on
     restore — owner accepts (the point of the restore basis).
  3. C3 row: same restore basis + data-loss line. C4 rollback cell: same re-restore wording.
  4. §10 A4 approval row: dump-from-Neon wording → restore-of-preserved wording.
  5. §10 A2 env-checklist block: link `scripts/a2-preflight.sh` (pre-session drill) +
     `docs/plans/cutover-flip-checklist.md` (the flip shopping list).
- Fix 2 (profile skill `koralink-cutover-runbook` SKILL.md A4 quick card step 1): restore
  of the preserved dump instead of dump-from-Neon. Profile-side edit, factory-owned skill
  (author: Hermes Agent (koralink profile)) — NOT in the PR; recorded in the run report.
- Fix 3 (new `docs/plans/cutover-session-sheet.md`): one-page owner session sheet — paste
  order (A1→A8), env NAMES only (values are owner-pasted), health URLs, the 4 in-session
  approvals (A2/A4/A5/A6; A7/A8 later). Mirrors §10 of prod-on-vps.md; links preflight +
  flip checklist + F9 offsite.

**Item B — D-20261129-02 backup floor + cadence text + phase-0 grep:**
- Fix 1 (scripts/db-backup-prod.sh): floor 10000 → 4096, comment cites a2-preflight
  73-77 + the preserved dump's 12087 bytes; CREATE TABLE >= 20 check untouched.
  Tripwire: `apps/api/src/database/db-backup-floor.spec.ts` (static structure spec,
  migrate-vps-atomicity pattern — script not importable in jest) pins floor 4096 +
  the CREATE TABLE 20 guard, so the floor cannot silently regress.
- Fix 2 (factory-loop SKILL.md line 3 + title context): description says
  "01:15/12:15/15:15 UTC" → "01:15/15:15 UTC" effective after the 2026-11-29 15:35Z
  revert (one-shot 790398993135). Cron job itself NOT touched (worker instruction).
- Fix 3 (factory-loop SKILL.md Phase 0): new preflight grep flagging "dump from/dump
  live Neon" wording still present in prod-on-vps.md / cutover-runbook skill after
  D-20261122-01 — prevents regression of exactly the drift item A fixes.

**Contract check (docs+scripts — the API/TS contract checklist is N/A):**
- [x] No code/surface change in the PWA/API/admin → no DTO/i18n/adapter deltas.
- [x] db-backup-prod.sh behavior change is ONE numeric constant + comment; runtime
      effect = fewer false FAIL alarms; CREATE TABLE guard unchanged.
- [x] All doc edits cite real artifacts (dump filename/size verified live; skill paths
      verified; grep anchors verified in-file).

## Verification plan
- `bash -n` both scripts; grep proofs (no 'dump from prod Neon' in prod-on-vps.md;
  floor 4096 present; session sheet exists).
- Lane gates: `npx jest src/database/db-backup-floor.spec.ts` (2 pins) +
  `npx tsc --noEmit` (api) — docs don't gate, but the spec does.
- PR flow: lane/run242-worker-reqs → PR → bot checks → squash → shared tree ff →
  shared-tree turbo --concurrency=1 (sanity) + report + restart n/a (no dist change).
