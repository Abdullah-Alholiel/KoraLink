#!/usr/bin/env bash
# deploy-staging.sh — canonical VPS staging deploy (KoraLink).
# Contract: docs/plans/environment-segregation/03-program-design.md (Contract 1)
# Order is FIXED: preflight → sync(ff-only) → deps → build → migrate → assets → restart → verify.
# Exit codes: 0 ok · 1 verify fail · 2 wrong branch · 3 unsafe tree/diverged · 4 build fail · 5 migrate fail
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
DIRTY="$(git status --porcelain || true)"
if [ -n "$DIRTY" ]; then
  echo "    dirty shared factory tree (logged, never stashed/discarded — builds the tree as-is):"
  echo "$DIRTY" | sed 's/^/      /'
  echo "    safety: merge --ff-only refuses to touch any dirty file git would overwrite;"
  echo "    untracked files can never be clobbered by a merge. WIP deploys to staging by design."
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
# The publish script owns the restart + health gate per app, so the restart
# step below only has to cover the API.
for app in player-pwa admin; do
  if ! node "apps/$app/scripts/publish-standalone.mjs"; then
    die "publish of $app failed — the previous release keeps serving (check the output above)" 1
  fi
done

say "STEP 6: restart the API + verify the three services"
# The PWA/Admin restarts already happened inside their publish (each publish
# restarts its own unit and health-gates the new release). The API is
# restarted here — it serves from apps/api/dist, which is NOT part of the
# deploy-dir swap. The PWA/Admin need no second restart: their new builds
# are already live and the API URL they call is unchanged by this deploy.
systemctl --user restart koralink-api.service
sleep 4
for svc in koralink-api koralink-pwa koralink-admin; do
  systemctl --user is-active --quiet "$svc.service" || die "$svc not active after restart" 1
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
