#!/usr/bin/env bash
# deploy-staging.sh — canonical VPS staging deploy (KoraLink).
# Contract: docs/plans/environment-segregation/03-program-design.md (Contract 1)
# Order is FIXED: preflight → sync(ff-only) → deps → build → migrate → publish(all 3 apps + scripts sync) → verify.
# Exit codes: 0 ok · 1 verify fail · 2 wrong branch · 3 unsafe tree/diverged · 4 build fail · 5 migrate fail · 6 factory lock held · 7 tracked drift from HEAD · 8 unreadable worktree (git fatal on the drift probe)
# H7 note: the real-browser top-up form check (scripts/verify-topup-form.mjs) runs AFTER the
# health gate as an ADVISORY probe (P0-2, 2026-11-13): the jsdom suite stubs Moyasar.init, so
# only a real browser can prove the card form renders styled with a visible pay button.
# A red H7 does NOT fail the deploy — it prints [FAIL] H7 … for the run report to escalate.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"
TS_NET="aa.tail2948f9.ts.net"

say() { echo "==> $*"; }
die() { echo "[FAIL] $1" >&2; exit "${2:-1}"; }
probe() { # probe <name> <cmd...> — 3 tries, 2s apart
  local name="$1"; shift
  for i in 1 2 3; do
    if "$@" >/dev/null 2>&1; then echo "    [ok] $name"; return 0; fi
    [ "$i" -lt 3 ] && sleep 2
  done
  echo "    [FAIL] $name"; return 1
}

say "STEP 0: preflight"
BRANCH="$(git rev-parse --abbrev-ref HEAD)"
[ "$BRANCH" = "staging" ] || die "deploy-staging must run on branch 'staging' (HEAD=$BRANCH)" 2
if [ -f kanban/LOCK.json ]; then
  # D-20261204-12 (owner, after the run-#250 lock incident): never remove the
  # lock to get past this gate — prove it dead via the LOCK REMOVAL RULE
  # (systemd-scope liveness + executions.db terminal status + STATE.json
  # tombstone) instead. The pid inside the lock is a throwaway shell that
  # ALWAYS looks dead; the scope is the truth.
  die "factory run ACTIVE (kanban/LOCK.json present) — it owns the tree; concurrent builds corrupt .next. Do NOT remove the lock to get past this; see the LOCK REMOVAL RULE in kanban/README.md (systemd-scope liveness + tombstone, never the pid). Retry after the run releases the lock." 6
fi
command -v node >/dev/null || die "node not found" 2
command -v npm  >/dev/null || die "npm not found" 2
# P2-500 (runs #286+#287): the deploy worktree's tracked files must agree with
# HEAD before anything runs. The run-#286/#287 skew class left STAGED BLOBS OF
# AN OLDER TREE in this worktree while HEAD sat ahead; unstaged tracked edits
# are the same bytes-over-HEAD trap (runs #282+#283). Empirically verified
# (run #287): `git diff-index HEAD` flags BOTH staged-only and unstaged-only
# drift — so any tracked divergence refuses here. Untracked files are NOT
# covered by diff-index (STEP 0 already logs them as safe). This is a
# PRE-BUILD refusal: nothing was built, migrated, restarted, or synced.
# PR-Agent r3 on #413: diff-index also exits 128 on a fatal git error (index
# lock held, corrupt index) — branch on the exit code so the message names the
# REAL failure instead of telling the operator to restore a healthy index.
# PR-Agent r5 on #413: diff-index reads the index stat cache WITHOUT refreshing
# it, so an mtime-only touch (content identical to HEAD) reads as drift —
# refresh the stat cache first. Verified live (run #287 r9 probe): a stale
# cache refreshes rc 0; a HELD index.lock fails this refresh (swallowed) but
# does NOT block diff-index itself (it reads without the write lock, rc 0 —
# and STEP 1's ff-merge takes the lock and fails loud if a writer is still
# active); only a genuinely corrupt/unreadable index reaches rc 128 → exit 8.
git update-index -q --refresh >/dev/null 2>&1 || true
DRIFT_RC=0
git diff-index --quiet HEAD -- || DRIFT_RC=$?
if [ "$DRIFT_RC" -eq 1 ]; then
  die "deploy worktree tracked files diverge from HEAD (staged OR unstaged — run-#286/#287 skew class) — inspect with 'git status' + 'git diff --cached', tombstone + 'git restore --staged --worktree' first; nothing was built/restarted" 7
elif [ "$DRIFT_RC" -ne 0 ]; then
  die "git diff-index failed with rc=$DRIFT_RC (unreadable/corrupt index — a held index.lock does NOT block this read probe, and the ff-merge below fails loud on one) — refusing to deploy on an unreadable worktree; nothing was built/restarted" 8
fi
DIRTY="$(git status --porcelain || true)"
if [ -n "$DIRTY" ]; then
  # P2-500 (run #287): tracked drift already exited 7 above, so everything that
  # reaches this line is UNTRACKED — reworded accordingly (PR-Agent r2 on #413;
  # the old text also mislabeled this worktree as the "shared factory tree").
  echo "    untracked files in the deploy worktree (logged, never stashed/discarded):"
  echo "$DIRTY" | sed 's/^/      /'
  echo "    safety: tracked drift was already refused above (exit 7); --ff-only can"
  echo "    never overwrite untracked files. NOTE: the build WIPES build-output dirs"
  echo "    (.next/, dist/) in this worktree — never park WIP there (PR-Agent r4 on #413)."
fi

say "STEP 1: sync with origin/staging (fast-forward only — never clobbers dirty files)"
git fetch origin staging
HEAD_SHA="$(git rev-parse HEAD)"
ORIGIN_SHA="$(git rev-parse origin/staging)"
if [ "$HEAD_SHA" = "$ORIGIN_SHA" ]; then
  echo "    already up to date ($HEAD_SHA)"
elif git merge-base --is-ancestor "$HEAD_SHA" "$ORIGIN_SHA"; then
  git merge --ff-only origin/staging
  echo "    fast-forwarded to $ORIGIN_SHA"
elif git merge-base --is-ancestor "$ORIGIN_SHA" "$HEAD_SHA"; then
  echo "    local ahead of origin (unpushed commits) — proceeding with local tree"
else
  die "staging diverged from origin/staging (HEAD=$HEAD_SHA origin=$ORIGIN_SHA) — push or reconcile first" 3
fi

say "STEP 2: deps"
npm install --no-audit --no-fund

say "STEP 3: build (NODE_ENV unset — turbo dev-build trap)"
if ! env -u NODE_ENV npx turbo run build --filter=api --filter=player-pwa --filter=admin --force; then
  die "turbo build failed" 4
fi

say "STEP 4: migrate DB (before any restart — P0-10/P2-51 rule)"
# Anti-foot-gun (same class as the NODE_ENV trap): an ambient
# MIGRATE_DATABASE_URL (Neon runbook, CI drills) must NEVER redirect a
# staging deploy. Staging migrates the .env database, unconditionally.
unset MIGRATE_DATABASE_URL
unset RV_PROBE_RETRIES RV_PROBE_RETRY_WAIT
if ! node scripts/migrate-vps.mjs; then
  die "migration step failed" 5
fi

say "STEP 5: publish the finished builds to the stable deploy dir (atomic swap)"
# t_23169400: the served tree moved OUT of the work tree. `next build` wipes
# .next/ at build start, so serving the standalone dir from the work tree
# 404s the running process's client chunks for the whole build window (the
# 2026-12-16 staging-outage class). Each app is now published into
# ~/koralink-deploy/<app>/releases/<id> and served through the `current`
# symlink, which is moved with ONE atomic rename(2).
#
# The PWA/Admin publish scripts own their restart + health gate per app; the
# API publish below owns the API's. No bare restart step remains anywhere in
# this script (the run-#281 trap: STEP 6 restarted an API whose SERVED TREE
# was never updated by this deploy).
for app in player-pwa admin; do
  if ! node "apps/$app/scripts/publish-standalone.mjs"; then
    die "publish of $app failed — the previous release keeps serving (check the output above)" 1
  fi
done

# P2-497 (run #282): the API joins the same release-dir pattern. publish-api.mjs
# copies dist + the prod dependency subset into ~/koralink-deploy/api/releases/<id>,
# swaps `current` with one rename(2), restarts the unit, health-gates /api/v1/health
# with a poll loop (the old fixed `sleep 4` here could not catch a crash at t=6s —
# Reviewer A run #282), proves the served tree via the process's /proc cwd, and
# rolls the symlink back if the release never came up. First publish also migrates
# the unit off the shared checkout.
if ! node apps/api/scripts/publish-api.mjs; then
  die "publish of api failed — the previous release keeps serving (check the output above)" 1
fi

# P2-497 scripts twin (run #282): the backup/offsite timer units ExecStart the
# SHARED CHECKOUT's scripts/*.sh, so merged script fixes (P2-470 month-dir) only
# went live when the shared tree synced by hand. Sync the timer-exec'd scripts
# from this deploy worktree into the shared checkout — each file lands via a
# temp file + atomic rename(2), so a timer firing mid-write can never exec a
# half-written script. Every write is cmp-verified afterwards (claim-vs-fact)
# and bash -n checked (a syntax-broken sync must die loud, not ship).
SYNC_SCRIPTS="db-backup.sh db-backup-prod.sh db-offsite-push.sh uploads-offsite-push.sh"
SHARED_ROOT=/home/ubuntu/projects/koralink
for f in $SYNC_SCRIPTS; do
  SRC="scripts/$f"
  DST="$SHARED_ROOT/scripts/$f"
  if [ ! -f "$SRC" ]; then
    echo "    [FAIL] $SRC missing in the deploy worktree — NOT synced (shared checkout keeps its copy). The deploy log now carries this loudly (run #283 Reviewer A): investigate before trusting the sync step."
    continue
  fi
  # P2-501 (runs #282+#283 incident class): the sync ships WORKING-TREE bytes.
  # A worktree that sat on an older tree keeps OLD bytes even after HEAD moves,
  # so cmp against another stale copy reads "already in sync" while shipping
  # the pre-merge script. Refuse a dirty OR untracked sync source BEFORE
  # comparing (untracked files escape `git diff HEAD` — drill-proven hole).
  if ! git ls-files --error-unmatch "$SRC" >/dev/null 2>&1; then
    die "sync source $SRC is NOT tracked in the deploy worktree (bytes-over-HEAD trap, hit runs #282+#283) — commit it first; nothing was replaced" 1
  fi
  if ! git diff HEAD --quiet -- "$SRC"; then
    die "sync source $SRC is dirty in the deploy worktree (bytes-over-HEAD trap, hit runs #282+#283) — commit or reset it first; nothing was replaced" 1
  fi
  if cmp -s "$SRC" "$DST" 2>/dev/null; then
    echo "    [ok] $f already in sync"
    continue
  fi
  TMP="$(mktemp "$SHARED_ROOT/scripts/.tmp-$f.XXXXXX")" || die "mktemp failed for $f" 1
  cp "$SRC" "$TMP" || die "cp $f to temp failed" 1
  chmod --reference="$DST" "$TMP" 2>/dev/null || chmod 755 "$TMP"
  # PR-Agent r1+r3 on PR #406: EVERY check runs on the TEMP file BEFORE the
  # rename — bash -n (syntax) and cmp (byte-identity) — so a syntax-broken OR
  # truncated source never replaces the live timer script at all (the nightly
  # timers exec these paths; die-after-swap with no restore is the trap).
  bash -n "$TMP" || die "sync source $f fails bash -n — fix the script in the deploy worktree; nothing was replaced" 1
  cmp -s "$SRC" "$TMP" || die "temp copy of $f differs from the deploy worktree (truncated cp?) — nothing was replaced" 1
  mv -T "$TMP" "$DST" || die "rename of $f into the shared checkout FAILED — the shared copy is untouched (permissions?)" 1
  echo "    [ok] synced $f → shared checkout (pre-rename bash -n + cmp, atomic rename)"
done

say "STEP 6: verify the three services"
# All three restarts already happened inside their publish steps (each publish
# restarts its own unit and health-gates the new release). This step only
# proves the units are active.
for svc in koralink-api koralink-pwa koralink-admin; do
  systemctl --user is-active --quiet "$svc.service" || die "$svc not active after its publish" 1
  echo "    [ok] $svc active"
done

say "STEP 7: health matrix"
FAIL=0
probe "H1 api /api/v1/health" \
  bash -c "curl -sf --max-time 10 https://$TS_NET:8443/api/v1/health | grep -q '\"status\":\"ok\"'" || FAIL=1
probe "H2 api /health alias" \
  bash -c "curl -sf --max-time 10 https://$TS_NET:8443/health | grep -q 'ok'" || FAIL=1
probe "H3 pwa :9450" \
  bash -c "c=\$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://$TS_NET:9450/); [ \"\$c\" = 200 ] || [ \"\$c\" = 307 ]" || FAIL=1
probe "H4 admin :9451" \
  bash -c "c=\$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 https://$TS_NET:9451/); [ \"\$c\" = 200 ] || [ \"\$c\" = 307 ]" || FAIL=1
probe "H5 dev-login (staging only)" \
  bash -c "curl -sf --max-time 10 -X POST https://$TS_NET:8443/api/v1/auth/dev-login -H 'Content-Type: application/json' -d '{\"phone\":\"+966500000001\"}' | grep -q token" || FAIL=1
probe "H6 docker postgres" \
  bash -c "docker exec koralink-postgres pg_isready -U koralink -d koralink 2>&1 | grep -q 'accepting connections'" || FAIL=1

# H8 (t_c5024f74, 2026-12-17): the served login pages must reference chunk
# files that ACTUALLY answer 200. Catches the run-2025-12-16 outage class —
# an old process serving HTML that points at chunk files the new build
# deleted — which H1-H6 all miss (they never fetch the client JS).
probe "H8 served chunks (admin+pwa)" \
  bash scripts/check-served-chunks.sh || FAIL=1

if [ "$FAIL" -ne 0 ]; then
  die "health matrix has failures (see [FAIL] lines above)" 1
fi

mkdir -p scripts/artifacts
# H7 stays ADVISORY (a red H7 never fails the deploy), but its exit code now
# carries a distinction the run report needs:
#   0 = the form is fine · 1 = the payment form really is broken (escalate)
#   2 = the probe could not RUN (dev-login rate limit, no Chromium) — that is
#       an environment problem, NOT "the payment form is broken for real
#       users". Printing the escalate line for it would send the run report
#       after a phantom outage.
# `set -e` is active: the probe's exit code MUST NOT abort the deploy, so the
# call is guarded (`|| H7_EXIT=$?`) instead of being a bare command.
H7_EXIT=0
node scripts/verify-topup-form.mjs || H7_EXIT=$?
if [ "$H7_EXIT" -eq 0 ]; then
  echo "    [ok] H7 top-up card form real-browser check (screenshots: scripts/artifacts/)"
elif [ "$H7_EXIT" -eq 2 ]; then
  echo "    [SKIP] H7 top-up card form real-browser check could not run (environment: dev-login throttled or no Chromium) — the payment form was NOT proven broken; re-run manually"
else
  echo "    [FAIL] H7 top-up card form real-browser check — ESCALATE: the payment form is broken for real users (see scripts/artifacts/*.png)"
fi

# H9 (t_8f0e96d8): FRESH-device consent-banner vs bottom-sheet CTA overlap —
# the complement to H7, which seeds the consent key and so never exercises
# the fresh-device state where the banner (z-[80]) covered the top-up CTA
# (z-[70]). ADVISORY, same exit-code contract as H7:
#   0 = fresh-device top-up CTA reachable + banner yields + returns
#   1 = the consent flow is broken for real users (escalate)
#   2 = environment (throttled dev-login, no Chromium) — skip, not a defect
H9_EXIT=0
node scripts/verify-consent-overlay.mjs || H9_EXIT=$?
if [ "$H9_EXIT" -eq 0 ]; then
  echo "    [ok] H9 fresh-device consent-overlay check (screenshots: scripts/artifacts/)"
elif [ "$H9_EXIT" -eq 1 ]; then
  echo "    [FAIL] H9 consent-overlay check — ESCALATE: the consent banner blocks a bottom-sheet CTA on a fresh device (see scripts/artifacts/consent-overlay-*.png)"
elif [ "$H9_EXIT" -eq 2 ]; then
  echo "    [SKIP] H9 fresh-device consent-overlay check could not run (environment: dev-login throttled or no Chromium) — the consent flow was NOT proven broken; re-run manually"
else
  # Crash-class exit (127 = node missing, 130/137 = signal/killed): the probe
  # never produced a verdict — routing it to FAIL would escalate ops noise
  # into "the consent banner blocks a CTA" (PR #399 review r1).
  echo "    [SKIP] H9 consent-overlay check crashed with exit $H9_EXIT — no verdict, NOT a consent defect; re-run manually"
fi

echo "[OK] staging deploy complete on $(git rev-parse --short HEAD)"
