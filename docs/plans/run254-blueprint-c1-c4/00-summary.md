# D-20261204-13 — Factory blueprint C1-C4 (owner GO 2026-12-04 "Continue")

Deliverable per the brief (`~/projects/life-os/dispatch/koralink-factory-blueprint-c1-c4-brief.md`):
PR to staging with the kanban files; skill + prestate edits are PROFILE-SIDE files (not repo-tracked)
— this doc records what changed where, with backups.

## What changed

### C1 — Known checks (new ledger + two skill touch-points)
- NEW `kanban/KNOWN-CHECKS.md`: id/added/shipped-what/what-to-look-at/due/status/result table.
  Seeded KC-1 (Oracle bucket canary, owner-only, overdue → status `owner`) + KC-2 (this card's own
  merge check, dispositioned `ok` at close-out — rule 6 of the brief applied to its own run).
- Skill `koralink-factory-loop/SKILL.md` Phase 0 step 8: every run dispositions overdue `open`
  rows BEFORE picking build work (`problem` → board row same-run; `owner` = counted, not actionable).
- Skill Phase 5 step 0: every merge+deploy appends a KC row.

### C2 — Wake-up dates
- Skill Phase 3 step 1: any row moved to parked/deferred/blocked MUST carry `wake: YYYY-MM-DD`
  (default +14d); wake-passed rows are build candidates next run. No back-fill (per brief).

### C3 — Counter line (prestate)
- NEW profile script `~/.hermes/profiles/koralink/scripts/koralink-factory-counters.py`
  (`blueprint_counters()`): blocked / staging-ahead-of-main / owner-asks-open / known-checks-due /
  wake-passed, plus the two warnings (>30 ahead → refresh-promote top candidate; >5 asks → bold
  warning in the report's first line).
- `koralink-factory-prestate.py` imports it right under the Promote-health block
  (importlib file-load, exception-safe).
- Backups: `koralink-factory-prestate.py.bak-20261204-blueprint`,
  `SKILL.md.bak-20261204-blueprint` (next to the originals). Global fallback copies at
  `~/.hermes/scripts/` synced.
- Verified live: `python3 .../koralink-factory-prestate.py | grep -A5 'Promote health'` prints
  `- blocked=1 · staging-ahead-of-main=135 · owner-asks open=9 · known-checks due=0 · wake-passed=0`
  + the >30-ahead warning line.

### C4 — Blocking asks
- `kanban/OWNER-QUEUE.md`: the 9 still-open owner asks now carry ids ASK-1..ASK-8 (existing prose
  asks, active only) + ASK-9 (lawyer package send, due Sun 2026-12-06). Closed history left as-is.
- `kanban/BOARD.md`: the 5 owner-shape rows that those asks block are tagged
  `ASK-BLOCKS:ASK-n` (P2-325→ASK-1, P2-327→ASK-2, P2-328→ASK-3, P2-334→ASK-4, P2-345→ASK-5).
- Skill Phase 3.5 step 1: a row tagged `ASK-BLOCKS:ASK-n` with the ask still open is INELIGIBLE
  for the build pick (same rule as an open PR, P2-150); the line keeps moving.

## Out of scope (per brief)
Lock rules (done 12-04, untouched section), the promote itself, PR #341 content, other loop
phases, old-row back-fill, Monday fleet-token script.

## Rollback
Restore both `.bak-20261204-blueprint` files; revert this PR.
