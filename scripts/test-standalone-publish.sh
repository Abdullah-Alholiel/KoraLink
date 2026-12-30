#!/usr/bin/env bash
# test-standalone-publish.sh — behavioural proof of scripts/standalone-publish.mjs
# (kanban t_23169400).
#
# The script moves the SERVED tree of a running Next.js service, so it is
# tested against a FAKE systemd + a FAKE curl:
#   - a stub `systemctl` answers `show --property=LoadState` with
#     LoadState=loaded, records `restart` calls and reports a MainPID;
#   - a stub `curl` answers the health URL with a configurable code;
#   - the served-tree proof reads /proc/<MainPID>/cwd, so the test starts a
#     real `sleep` inside a release dir and reports its pid.
#
# Scenarios proven:
#   A  happy path           → release dir built, symlink swapped, restart called
#   B  gate build           → KORALINK_NO_RESTART=1 publishes nothing
#   C  lane build           → a repo OUTSIDE the canonical one publishes nothing
#   D  missing unit         → publish skipped (no crash)
#   E  health-gate failure  → symlink ROLLED BACK to the previous release
#   F  no previous release  → failure is loud, exit 1
#   G  atomic swap          → the symlink target changes in one rename
#   H  prune                → old releases removed, current + previous kept
#   I  served-tree proof    → a process still on the old release is caught
#   J  release completeness → an incomplete build is never swapped in
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# The publish script is APP-LOCAL (apps/<app>/scripts/publish-standalone.mjs)
# because the Docker build context is per-app.
SCRIPT="$ROOT/apps/player-pwa/scripts/publish-standalone.mjs"
PASS=0
FAIL=0

ok()  { echo "  [ok] $1"; PASS=$((PASS + 1)); }
bad() { echo "  [FAIL] $1"; FAIL=$((FAIL + 1)); }

WORK="$(mktemp -d "${TMPDIR:-/tmp}/kl-publish-test.XXXXXX")"
cleanup() {
  [ -n "${FAKE_PID:-}" ] && kill "$FAKE_PID" 2>/dev/null
  rm -rf "$WORK"
}
trap cleanup EXIT

# ── Build a fake repo tree that looks like a monorepo build output ──────────
# The publish script derives BOTH the app dir and the repo root from its own
# location, so the fake repo needs its own copy of the script.
# $2 = the BUILD_ID of this build (a NEW one simulates a new build; the
# release id is derived from it, which is what makes the publish idempotent).
make_repo() { # $1 = repo root, $2 = build id
  local repo="$1" build_id="${2:-build-id-1}"
  mkdir -p "$repo/apps/player-pwa/scripts" \
           "$repo/apps/player-pwa/.next/standalone/apps/player-pwa/.next/static" \
           "$repo/apps/player-pwa/.next/standalone/apps/player-pwa/public" \
           "$repo/apps/player-pwa/.next/standalone/node_modules/next" \
           "$repo/apps/player-pwa/.next/static" \
           "$repo/apps/player-pwa/public"
  cp "$SCRIPT" "$repo/apps/player-pwa/scripts/publish-standalone.mjs"
  echo "console.log('server')" > "$repo/apps/player-pwa/.next/standalone/apps/player-pwa/server.js"
  echo "$build_id" > "$repo/apps/player-pwa/.next/standalone/apps/player-pwa/.next/BUILD_ID"
  echo '{"name":"next"}' > "$repo/apps/player-pwa/.next/standalone/node_modules/next/package.json"
  echo "console.log('chunk')" > "$repo/apps/player-pwa/.next/static/chunk.js"
  echo "icon" > "$repo/apps/player-pwa/public/icon.png"
  # a stale file that must NOT survive into a release (stale public/)
  echo "STALE" > "$repo/apps/player-pwa/.next/standalone/apps/player-pwa/public/stale.txt"
}

# Change the BUILD_ID of the fake build (simulates a new build) and refresh the
# script copy (the copy is what the publisher actually runs).
new_build() { # $1 = build id
  echo "$1" > "$REPO/apps/player-pwa/.next/standalone/apps/player-pwa/.next/BUILD_ID"
}

# ── Fake systemctl + curl ────────────────────────────────────────────────────
# The stubs read their configuration from FILES (never from the heredoc's
# positional params — the stub is called with its own args, not ours).
mk_stubs() { # $1 = stub dir, $2 = health code, $3 = LoadState
  local stubs="$1" code="$2" state="$3"
  mkdir -p "$stubs"
  cat > "$stubs/systemctl" <<'STUB'
#!/usr/bin/env bash
STATE_FILE="${STUB_DIR}/loadstate"
PID_FILE="${STUB_DIR}/mainpid"
RESTART_LOG="${STUB_DIR}/restart.log"
state="$(cat "$STATE_FILE" 2>/dev/null || echo not-found)"
# `systemctl show --property=LoadState <unit>` → the property name arrives as
# `--property=LoadState`, so match on the substring, not the whole arg.
for a in "$@"; do
  case "$a" in
    *LoadState*) echo "LoadState=$state"; exit 0 ;;
  esac
done
case " $* " in
  *" MainPID "*)
    echo "$(cat "$PID_FILE" 2>/dev/null || echo 0)"
    exit 0 ;;
esac
case " $* " in
  *" restart "*)
    echo "$*" >> "$RESTART_LOG"
    exit 0 ;;
esac
exit 0
STUB
  cat > "$stubs/curl" <<'STUB'
#!/usr/bin/env bash
cat "${STUB_DIR}/healthcode" 2>/dev/null || echo 000
exit 0
STUB
  chmod +x "$stubs/systemctl" "$stubs/curl"
  echo "$state" > "$stubs/loadstate"
  echo "$code" > "$stubs/healthcode"
  echo "0" > "$stubs/mainpid"
}

REPO="$WORK/repo"
make_repo "$REPO"
DEPLOY="$WORK/deploy"
STUBS="$WORK/stubs"
mk_stubs "$STUBS" 200 loaded

export STUB_DIR="$STUBS"
export KORALINK_REPO_ROOT="$REPO"
export KORALINK_CANONICAL_REPO="$REPO"
export KORALINK_DEPLOY_ROOT="$DEPLOY"
export KORALINK_SYSTEMCTL_BIN="$STUBS/systemctl"
export KORALINK_CURL_BIN="$STUBS/curl"

run_publish() { node "$REPO/apps/player-pwa/scripts/publish-standalone.mjs" 2>&1; }
# Run the publisher that lives in a DIFFERENT tree (a worktree).
run_publish_from() { node "$1/apps/player-pwa/scripts/publish-standalone.mjs" 2>&1; }

echo "── A: happy path ──"
out="$(run_publish)"; rc=$?
if [ "$rc" -eq 0 ] && echo "$out" | grep -q "Published player-pwa"; then ok "A: publish succeeded"; else bad "A: publish failed (rc=$rc): $out"; fi
if [ -L "$DEPLOY/player-pwa/current" ]; then ok "A: current is a symlink"; else bad "A: current is not a symlink"; fi
REL="$(readlink "$DEPLOY/player-pwa/current" 2>/dev/null || true)"
case "$REL" in releases/*) ok "A: symlink points into releases/ ($REL)" ;; *) bad "A: symlink target wrong: $REL" ;; esac
if [ -f "$DEPLOY/player-pwa/$REL/apps/player-pwa/server.js" ]; then ok "A: release contains server.js"; else bad "A: release missing server.js"; fi
if [ -f "$DEPLOY/player-pwa/$REL/apps/player-pwa/.next/static/chunk.js" ]; then ok "A: release carries the client chunks"; else bad "A: release missing client chunks"; fi
if [ -f "$DEPLOY/player-pwa/$REL/apps/player-pwa/public/icon.png" ]; then ok "A: release carries public/"; else bad "A: release missing public/"; fi
if [ -f "$DEPLOY/player-pwa/$REL/apps/player-pwa/public/stale.txt" ]; then bad "A: stale public/ file leaked into the release"; else ok "A: stale public/ file did not leak"; fi
if grep -q "restart" "$STUBS/restart.log" 2>/dev/null; then ok "A: the service was restarted"; else bad "A: no restart recorded"; fi

PREV_REL="$REL"

echo "── B: gate build publishes nothing ──"
export KORALINK_NO_RESTART=1
out="$(run_publish)"
if echo "$out" | grep -q "publish skipped"; then ok "B: gate build skipped the publish"; else bad "B: gate build did not skip: $out"; fi
if [ "$(readlink "$DEPLOY/player-pwa/current")" = "$PREV_REL" ]; then ok "B: the served symlink is unchanged"; else bad "B: the served symlink moved"; fi
unset KORALINK_NO_RESTART

echo "── C: a build outside the canonical repo publishes nothing ──"
LANE="$WORK/lane"
make_repo "$LANE"
export KORALINK_REPO_ROOT="$LANE"
out="$(run_publish)"
if echo "$out" | grep -q "publish skipped"; then ok "C: lane build skipped the publish"; else bad "C: lane build did not skip: $out"; fi
if [ "$(readlink "$DEPLOY/player-pwa/current")" = "$PREV_REL" ]; then ok "C: the served symlink is unchanged"; else bad "C: the served symlink moved"; fi
export KORALINK_REPO_ROOT="$REPO"

echo "── C2: a git WORKTREE of the canonical repo IS allowed to publish ──"
# The staging deploy runs from a worktree (/home/ubuntu/worktrees/koralink-staging),
# so the canonical-repo guard must accept a worktree of the same repo (shared
# git object store) while rejecting an unrelated clone. The guard compares the
# `git rev-parse --git-common-dir` of both trees.
git -C "$REPO" init -q 2>/dev/null
git -C "$REPO" add -A >/dev/null 2>&1
git -C "$REPO" -c user.email=t@t -c user.name=t commit -q -m "test" >/dev/null 2>&1
WT="$WORK/wt"
if git -C "$REPO" worktree add -q "$WT" -b wt-test >/dev/null 2>&1; then
  mkdir -p "$WT/apps/player-pwa/scripts"
  cp "$SCRIPT" "$WT/apps/player-pwa/scripts/publish-standalone.mjs"
  # The worktree needs its own build output (the script reads the tree it is in).
  make_repo "$WT" "build-id-wt"
  export KORALINK_REPO_ROOT="$WT"
  out="$(run_publish_from "$WT")"
  if echo "$out" | grep -qi "not the canonical repo"; then
    bad "C2: a worktree of the canonical repo was REJECTED: $out"
  else
    ok "C2: a worktree of the canonical repo was accepted"
  fi
  export KORALINK_REPO_ROOT="$REPO"
  git -C "$REPO" worktree remove --force "$WT" >/dev/null 2>&1
else
  bad "C2: could not create a worktree for the test"
fi

echo "── D: an unloaded unit publishes nothing ──"
echo "not-found" > "$STUBS/loadstate"
out="$(run_publish)"
if echo "$out" | grep -q "publish skipped"; then ok "D: missing unit skipped the publish"; else bad "D: missing unit did not skip: $out"; fi
echo "loaded" > "$STUBS/loadstate"

echo "── E: a failed health gate rolls back ──"
new_build "build-id-2"          # a NEW build → a real swap happens
out="$(run_publish)"; rc=$?
REL2="$(readlink "$DEPLOY/player-pwa/current")"
if [ "$REL2" != "$PREV_REL" ]; then ok "E: a second release was published"; else bad "E: the second publish did not move the symlink"; fi
echo "000" > "$STUBS/healthcode"
new_build "build-id-3"          # a NEW build that will FAIL the health gate
out="$(run_publish)"; rc=$?
if [ "$rc" -ne 0 ]; then ok "E: the failed publish exits non-zero"; else bad "E: the failed publish exited 0"; fi
if [ "$(readlink "$DEPLOY/player-pwa/current")" = "$REL2" ]; then ok "E: the symlink stayed on the last good release"; else bad "E: the symlink moved to a bad release: $(readlink "$DEPLOY/player-pwa/current")"; fi
if echo "$out" | grep -qi "rolled back"; then ok "E: the rollback was reported"; else bad "E: no rollback message: $out"; fi
# The rollback must restore the SAME link form the normal swap writes (a
# relative link — an absolute one would not survive a moved deploy root).
case "$(readlink "$DEPLOY/player-pwa/current")" in
  /*) bad "E: the rollback wrote an ABSOLUTE symlink target" ;;
  *) ok "E: the rollback kept the relative symlink form" ;;
esac
echo "200" > "$STUBS/healthcode"

echo "── F: no previous release → loud failure ──"
FRESH="$WORK/fresh-deploy"
export KORALINK_DEPLOY_ROOT="$FRESH"
echo "000" > "$STUBS/healthcode"
new_build "build-id-fresh"
out="$(run_publish)"; rc=$?
if [ "$rc" -ne 0 ]; then ok "F: the publish exits non-zero"; else bad "F: the publish exited 0"; fi
if echo "$out" | grep -qi "no previous release"; then ok "F: the missing-rollback case is reported"; else bad "F: no report: $out"; fi
export KORALINK_DEPLOY_ROOT="$DEPLOY"
echo "200" > "$STUBS/healthcode"

echo "── G: the swap is a single atomic rename ──"
if grep -q "'mv', \['-T', tmpLink, currentLink\]" "$SCRIPT"; then ok "G: the swap uses mv -T (rename onto the link)"; else bad "G: the swap does not use mv -T"; fi
if grep -q 'unlinkSync(currentLink)' "$SCRIPT"; then bad "G: the swap unlinks current first (a non-atomic window)"; else ok "G: current is never unlinked before therename"; fi

echo "── H: pruning keeps the current + the previous release ──"
new_build "build-id-4"   # a third release → the first one becomes prunable
out="$(run_publish)"
REL3="$(readlink "$DEPLOY/player-pwa/current")"
RELEASES="$(ls "$DEPLOY/player-pwa/releases" 2>/dev/null | wc -l | tr -d ' ')"
if [ "$RELEASES" -le 2 ]; then ok "H: at most 2 releases kept ($RELEASES)"; else bad "H: $RELEASES releases kept — pruning did not run"; fi
if [ -d "$DEPLOY/player-pwa/releases/$(basename "$REL3")" ]; then ok "H: the current release exists"; else bad "H: the current release is missing"; fi

echo "── I: the served-tree proof catches a stale process ──"
# The proof compares the running process's cwd (its release id) with the new
# release id. Start a real sleep inside the OLD release dir and report its
# pid: the publish must refuse to claim success.
OLD_REL_DIR="$DEPLOY/player-pwa/releases/$(basename "$REL3")/apps/player-pwa"
if [ -d "$OLD_REL_DIR" ]; then
  ( cd "$OLD_REL_DIR" && exec sleep 300 ) &
  FAKE_PID=$!
  sleep 0.3
  echo "$FAKE_PID" > "$STUBS/mainpid"
  new_build "build-id-5"   # a NEW release → the proof compares against it
  out="$(run_publish)"; rc=$?
  if echo "$out" | grep -qi "served-tree proof\|working directory resolves to"; then ok "I: the served-tree proof ran"; else bad "I: no served-tree proof output: $out"; fi
  if [ "$rc" -ne 0 ]; then ok "I: a stale served tree fails the publish"; else bad "I: a stale served tree passed the publish"; fi
  kill "$FAKE_PID" 2>/dev/null
  echo "0" > "$STUBS/mainpid"
else
  bad "I: the release dir to fake a process was missing ($OLD_REL_DIR)"
fi

echo "── J: an incomplete build is never swapped in ──"
rm -f "$REPO/apps/player-pwa/.next/standalone/apps/player-pwa/server.js"
new_build "build-id-6"
BEFORE="$(readlink "$DEPLOY/player-pwa/current")"
out="$(run_publish)"; rc=$?
if [ "$rc" -ne 0 ]; then ok "J: an incomplete build exits non-zero"; else bad "J: an incomplete build exited 0"; fi
if [ "$(readlink "$DEPLOY/player-pwa/current")" = "$BEFORE" ]; then ok "J: the served symlink did not move"; else bad "J: the served symlink moved onto an incomplete release"; fi
echo "console.log('server')" > "$REPO/apps/player-pwa/.next/standalone/apps/player-pwa/server.js"

echo "── K: republishing the same BUILD_ID is a no-op ──"
new_build "build-id-7"
out="$(run_publish)"; rc=$?
REL7="$(readlink "$DEPLOY/player-pwa/current")"
new_build "build-id-7"      # the SAME build again
out2="$(run_publish)"; rc2=$?
if echo "$out2" | grep -qi "nothing to publish"; then ok "K: the second publish of the same build was a no-op"; else bad "K: the same build was republished: $out2"; fi
if [ "$REL7" = "$(readlink "$DEPLOY/player-pwa/current")" ]; then ok "K: the served symlink did not move"; else bad "K: the served symlink moved"; fi
COUNT="$(ls "$DEPLOY/player-pwa/releases" | wc -l | tr -d ' ')"
if [ "$COUNT" -le 2 ]; then ok "K: no duplicate release dirs piled up ($COUNT)"; else bad "K: $COUNT release dirs — the publish is not idempotent"; fi

echo
echo "PUBLISH-TEST: $PASS passed, $FAIL failed"
[ "$FAIL" -eq 0 ] || exit 1
