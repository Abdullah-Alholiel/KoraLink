# Factory Run #287 — 2026-12-21T15:15Z (rotation 287%4=3 → DB & Infra lane)

## Gate 0 — Retrospective (P2-500 area: publish/deploy pipeline)

**Ledger read (DECISIONS.md first):** worker requests D-20261212-01 … D-20261216-02 — all BUILT
(run #284–#286 reports + board rows carry the PRs). No owner decision contradicts this item.
Launch-first: production-plan §2 — conditions 1/2/6 DONE; 3 (Moyasar), 4 (lawyer), push-half of 5
= owner-gated waits. **No F-item is buildable** (all remaining launch blockers need Abdullah's
sitting). Small launch items: none open on the factory side. Polish: P2-500 remaining leg.

**Admin state check:** `apps/admin` + partner API surface CLEAN (no uncommitted changes);
admin service active; admin lane items eligible.

**Recent commits on the touched area** (publish/deploy chain):
- `0f7e9807` P2-499 admin offline guards (#412) — the KC-33 item
- `ba3d8e32` P2-424a bearer allowlist (#410)
- `6ad8fd29` P2-501 deploy-sync guards + publish-api rollback proof (#409)
- `678099da` deploy-dir atomic swap (t_23169400, #395/#396)

**Tech-debt audit of the exact area:**
1. **INDEX-only skew REAPPEARED in `koralink-deploy-staging`** (the run-#286 class): its index
   held f59f16f2-era staged blobs of 4 kanban files + a staged DELETION of the run286 report,
   while HEAD was 2 commits ahead. The runbook's `git diff HEAD` guard does NOT catch this
   (index-only divergence is invisible to it... actually `git diff HEAD` DOES cover the index,
   but the guard only runs on the 4 sync-source SCRIPTS — kanban/ paths were never guarded,
   and STEP 1's ff-merge happily fast-forwarded over a stale index). Cleaned this run
   (tombstone /tmp/run287-deploy-worktree-skew.patch, 156 lines); **guard extension is this
   run's build item** per the runbook directive + run #286 recommendation 3.
2. **P2-500 remaining leg:** the twins' `⚠ Could not restart` line reads as success; the
   `KORALINK_PUBLISH_SKIP_RESTART` semantics are undocumented for callers (does the caller
   still owe a health gate? yes — and the script says nothing).
3. Working-tree drift in `scripts/db-offsite-push.sh` + `scripts/uploads-offsite-push.sh` in
   the SHARED checkout (f59f16f2-era? no — checked: those are unstaged modifications matching
   origin/staging tip content... verified below in Findings; NOT staged anywhere).

**fix:feat ratio:** last 15 commits on staging = 4 fix / 3 feat / 8 docs — healthy.

**CRITICAL/IMPORTANT findings:** none new beyond (1)/(2). Recommend Gate 1 proceed.

## Gate 1 — Product Spec

**Problem (operator-visibility):** two operators read the same deploy differently:
- A restart failure inside `publish-standalone.mjs` logs `⚠ Could not restart …` and then the
  script CONTINUES into the health loop. If the health gate then passes (the old process still
  serves — which answers 200!), the script prints `✅ Published`. An operator skimming the log
  sees success although the NEW release was never picked up... except the served-tree proof
  (P2-501) catches the cwd mismatch and flips `serving=false` → rollback. So the final line is
  truthful, but the mid-log line still reads as success and the runbook must be consulted to
  learn SKIP_RESTART semantics.
- A deploy worktree whose INDEX holds stale staged blobs fast-forwards cleanly (STEP 1) and
  ships nothing wrong today (the sync sources are content-guarded), but the next merge/resets
  can resurrect the run-#286 reversal illusion for the next operator/session.

**User story:** as Abdullah (operator), when a deploy's restart fails I want the log to say so
loudly (and say what happens next), and I want the deploy to REFUSE to run from a worktree
whose index contradicts its HEAD — because both silence has already cost run-#286-class
confusion twice.

**Scope:** IN — twins' restart line + failure path, SKIP_RESTART doc-note (script headers +
comments), deploy-staging.sh index-vs-HEAD divergence guard on the whole worktree (pre-STEP-1,
die loud before any build/migrate), **AND apps/api/scripts/publish-api.mjs's restart line
(scope added MID-RUN: the house sweep-the-whole-tree rule found the SAME misleading `⚠ Could
not restart` line there; the PR-Agent r1 human-verification ask confirmed — all three publish
scripts are pinned together now)**. OUT — watchdog changes, new env vars.

**Success criteria:**
1. A restart failure in either twin logs an explicit `[FAIL]`-class line (still non-fatal —
   the health gate + served-tree proof own the verdict) that names the consequence.
2. `KORALINK_PUBLISH_SKIP_RESTART=1` is documented at BOTH use sites (header + consumption
   point) with the caller-obligation wording.
3. deploy-staging.sh refuses (`exit 7`) when the deploy worktree's index disagrees with HEAD
   on ANY tracked file (`git diff-index --quiet HEAD`), with the tombstone/restore guidance.
4. Static tripwire pins cover all of the above (jest, apps/api).
5. Full gates green (turbo 3/3 sequential, api jest, pwa vitest, tsc).

## Gate 2 — Architecture

**Files changed:**
| File | Change |
|---|---|
| apps/player-pwa/scripts/publish-standalone.mjs | restart-catch line → explicit failure wording; SKIP_RESTART doc |
| apps/admin/scripts/publish-standalone.mjs | same (twin) |
| apps/api/scripts/publish-api.mjs | same [FAIL] line (scope added mid-run — same misleading line found by the tree sweep; keeps its restartFailed double-failure guard) |
| scripts/deploy-staging.sh | new STEP 0.5 tracked-drift guard (rc-branching + stat-cache refresh) |
| apps/api/src/database/p2-497-api-publish.spec.ts | extend with P2-500 + guard pins (3-script sweep) |

**Data flow:** none (build/deploy tooling only; no API/UI surface). No schema, no i18n (the
restart line is an operator log, not user copy — deploy logs are EN-only by convention).

**Risks:** (a) the new deploy guard must NOT false-positive on untracked files (gitignore'd
artifacts like scripts/artifacts/*.png are untracked, never staged) — `git diff-index HEAD`
covers tracked files only; untracked stays allowed (STEP 0 already logs untracked as safe);
(b) the twins' restart-failure wording must keep the health loop running (non-fatal catch).

## Gate 3 — Program Design (contract gate)

**Exact log-line shapes (the "API" of this item):**
1. Restart failure (both twins, catch of the `systemctl --user restart` call):
   ```
   [FAIL] restart of koralink-pwa.service failed: <err.message>
          → the health gate + served-tree proof now decide whether the swap sticks
            (they roll back if the new release never comes up).
   ```
   (multi-line, prefix `[FAIL]` — greppable failure marker the deploy-log convention uses.)
2. SKIP_RESTART consumption log (unchanged text) + new header comment:
   ```
   *   KORALINK_PUBLISH_SKIP_RESTART=1  swap the symlink but do NOT restart the
   *                             service (the caller owns the restart order AND the
   *                             health gate — a SKIP_RESTART publish is NOT proven
   *                             serving until the caller health-gates it).
   ```
3. deploy-staging.sh new guard (between STEP 0 and STEP 1, after the LOCK check):
   ```bash
   DRIFT_RC=0
   git update-index -q --refresh >/dev/null 2>&1 || true   # stat-cache refresh (r5)
   git diff-index --quiet HEAD -- || DRIFT_RC=$?
   if [ "$DRIFT_RC" -eq 1 ]; then
     die "deploy worktree tracked files diverge from HEAD (staged OR unstaged — run-#286/#287 skew class) — inspect with 'git status' + 'git diff --cached', tombstone + 'git restore --staged --worktree' first; nothing was built/restarted" 7
   elif [ "$DRIFT_RC" -ne 0 ]; then
     die "git diff-index failed with rc=$DRIFT_RC (unreadable/corrupt index — a held index.lock does NOT block this read probe, and the ff-merge below fails loud on one) — refusing to deploy on an unreadable worktree; nothing was built/restarted" 8
   fi
   ```
   Position contract: BEFORE STEP 1's ff-merge (a merge over a stale index can resurrect the
   reversal illusion); untracked files unaffected (STEP 0's untracked log stays informative).
   Empirically verified (run #287, scratch-file probe): `git diff-index HEAD` flags BOTH
   staged-only and unstaged-only tracked drift (baseline 0 → unstaged 1 → staged 1 → clean 0).
   rc semantics verified live (r9 probe): a HELD index.lock does NOT make diff-index fail
   (it reads without the write lock, rc 0 — the ff-merge below fails loud on a real lock);
   only a genuinely corrupt/unreadable index reaches rc 128 → the DEDICATED exit 8
   (PR-Agent r7: exit 3 stays "unsafe tree/diverged"; r5: the stat-cache refresh kills the
   mtime-only false positive; exit-codes header documents 6/7/8).
4. **Spec pins (static source assertions, the p2-497 pattern):**
   - all THREE publish scripts match `/\[FAIL\] restart of .* failed/` (twins + publish-api;
     run-#287 tree-sweep extension) and no log call emits the old `⚠ Could not restart`;
   - all THREE carry the SKIP_RESTART caller-obligation wording
     (`caller owns the restart order AND the` + `NOT proven`);
   - DEPLOY matches `/git diff-index --quiet HEAD --/` and the drift die message contains
     `tracked files diverge from HEAD` (revised from the original `INDEX diverges from HEAD`
     after the run-#287 empirical verification — diff-index covers staged AND unstaged);
   - DEPLOY carries the rc-branch (`DRIFT_RC=0` + `|| DRIFT_RC=$?` + a separate
     `git diff-index failed with rc` fatal-git message, exit 3);
   - the guard sits BEFORE the ff-merge (ordering pinned on the structural
     `git merge --ff-only origin/staging` line).
**Contract checklist:** mutation returns N/A (no API method); frontend types N/A; adapters
N/A; no field silently undefined N/A; i18n keys N/A (operator logs, EN-only by house rule).
✓ All applicable items pass (no API/UI surface in this item).
