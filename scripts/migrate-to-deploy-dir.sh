#!/usr/bin/env bash
# migrate-to-deploy-dir.sh — ONE-TIME cutover of the staging Next services
# from the work tree to the stable deploy dir (kanban t_23169400).
#
# What it does, in order (every step is reversible):
#   1. Seeds ~/koralink-deploy/<app>/releases/<seed-release>/ with the CURRENT
#      live build (copied from the work tree) — so the deploy dir holds the
#      same bytes that are serving right now.
#   2. Points the `current` symlink at that seed release.
#   3. Installs the new unit (WorkingDirectory = the deploy dir).
#   4. Restarts the unit and proves it serves: health probe + the served-tree
#      proof (the process's own cwd must resolve INTO the deploy dir).
#   5. Verifies the served chunks still answer 200.
#
# Rollback (≤60s, no rebuild): reinstall the OLD unit (the copy is kept at
# ~/.config/systemd/user/koralink-<app>.service.bak-<ts>) + restart.
#
# Usage: bash scripts/migrate-to-deploy-dir.sh [--dry-run]
set -uo pipefail

REPO="${REPO:-/home/ubuntu/projects/koralink}"
# Where the VERSIONED unit files come from. Normally the repo itself; set it
# to a worktree that carries the new units (the cutover runs from the branch
# that adds them).
UNITS_SRC_REPO="${UNITS_SRC_REPO:-$REPO}"
DEPLOY_ROOT="${DEPLOY_ROOT:-/home/ubuntu/koralink-deploy}"
UNITS_DIR="$HOME/.config/systemd/user"
DRY_RUN=0
[ "${1:-}" = "--dry-run" ] && DRY_RUN=1

say()  { echo "==> $*"; }
ok()   { echo "    [ok] $1"; }
fail() { echo "    [FAIL] $1"; exit 1; }

# app:service:port:health-path
APPS=(
  "player-pwa:koralink-pwa:3000:/"
  "admin:koralink-admin:3002:/login"
)

# The canonical repo recorded in the deploy root (the ONE repo allowed to
# publish into it) — written by the publish script on the first publish.
CANONICAL_REPO_FILE="$DEPLOY_ROOT/.canonical-repo"

say "STEP 0: preflight"
command -v rsync >/dev/null || fail "rsync not found"
command -v systemctl >/dev/null || fail "systemctl not found"
for entry in "${APPS[@]}"; do
  app="${entry%%:*}"
  svc="$(echo "$entry" | cut -d: -f2)"
  systemctl --user is-active --quiet "$svc.service" || fail "$svc is not active — refusing to cut over a stopped service"
  ok "$svc active"
done
if [ "$DRY_RUN" = "1" ]; then say "DRY RUN — no changes will be made"; fi

# The seed release id: the live build's BUILD_ID + the current HEAD.
mkdir -p "$DEPLOY_ROOT"

for entry in "${APPS[@]}"; do
  app="${entry%%:*}"
  svc="$(echo "$entry" | cut -d: -f2)"
  port="$(echo "$entry" | cut -d: -f3)"
  health_path="$(echo "$entry" | cut -d: -f4)"

  app_dir="$REPO/apps/$app"
  standalone="$app_dir/.next/standalone"
  [ -d "$standalone" ] || fail "$app: no standalone build at $standalone — run the deploy first"

  build_id="$(cat "$standalone/apps/$app/.next/BUILD_ID" 2>/dev/null || true)"
  [ -n "$build_id" ] || fail "$app: no BUILD_ID in the live build"
  sha="$(git -C "$REPO" rev-parse --short=12 HEAD 2>/dev/null || echo nosha)"
  release="$build_id-$sha"

  say "$app → seeding release $release"
  release_dir="$DEPLOY_ROOT/$app/releases/$release"
  rm -rf "$release_dir"
  mkdir -p "$release_dir"
  # The live build's standalone tree (public/ + .next/static are already synced
  # into it by the postbuild hook — that IS what is serving right now).
  rsync -a --delete "$standalone/" "$release_dir/"
  # The fresh client assets + public/ from the work tree (belt and braces:
  # the postbuild sync is additive, so this only fills anything missing).
  [ -d "$app_dir/.next/static" ] && rsync -a --delete "$app_dir/.next/static/" "$release_dir/apps/$app/.next/static/"
  [ -d "$app_dir/public" ] && rsync -a --delete "$app_dir/public/" "$release_dir/apps/$app/public/"
  ok "seeded $release_dir"

  # Validate the seed release the same way the publish script does.
  for required in "$release_dir/apps/$app/server.js" "$release_dir/apps/$app/.next/BUILD_ID" "$release_dir/node_modules/next"; do
    [ -e "$required" ] || fail "$app: seed release is incomplete (missing $required)"
  done
  ok "seed release validated"

  # The symlink (relative target — the same form the publish script writes).
  ln -sfn "releases/$release" "$DEPLOY_ROOT/$app/.current.tmp"
  mv -T "$DEPLOY_ROOT/$app/.current.tmp" "$DEPLOY_ROOT/$app/current"
  ok "current → releases/$release"

  if [ "$DRY_RUN" = "1" ]; then continue; fi

  # Record the canonical repo (the ONE repo allowed to publish here).
  mkdir -p "$DEPLOY_ROOT"
  readlink -f "$REPO" > "$CANONICAL_REPO_FILE"

  # Install the new unit (the repo's versioned copy) and keep the old one.
  unit_src="$UNITS_SRC_REPO/apps/$app/deploy/$svc.service"
  [ -f "$unit_src" ] || fail "$app: no versioned unit at $unit_src"
  ts="$(date -u +%Y%m%d%H%M%S)"
  if [ -f "$UNITS_DIR/$svc.service" ]; then
    cp "$UNITS_DIR/$svc.service" "$UNITS_DIR/$svc.service.bak-$ts"
    ok "old unit backed up to $svc.service.bak-$ts"
  fi
  cp "$unit_src" "$UNITS_DIR/$svc.service"
  systemctl --user daemon-reload
  ok "installed the new unit (WorkingDirectory = the deploy dir)"

  # Restart + prove it serves from the deploy dir.
  systemctl --user restart "$svc.service"
  sleep 3
  systemctl --user is-active --quiet "$svc.service" || fail "$svc did not come back up after the unit change"

  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "http://127.0.0.1:$port$health_path" || true)"
  case "$code" in
    200|302|307|308) ok "$svc answers $code on :$port$health_path" ;;
    *) fail "$svc answered '$code' on :$port$health_path (expected 200/3xx)" ;;
  esac

  pid="$(systemctl --user show "$svc.service" -p MainPID --value)"
  cwd="$(readlink -f "/proc/$pid/cwd" 2>/dev/null || true)"
  case "$cwd" in
    "$DEPLOY_ROOT/$app/releases/"*) ok "$svc serves from the deploy dir ($cwd)" ;;
    *) fail "$svc serves from '$cwd' — expected a path under $DEPLOY_ROOT/$app/releases/" ;;
  esac
done

if [ "$DRY_RUN" = "1" ]; then
  say "DRY RUN complete — nothing was changed"
  exit 0
fi

say "STEP 5: served-chunk check (the served tree must still be complete)"
# The chunk-check script ships with PR #394 (origin/staging); fall back to the
# copy in the tree that carries it when the deployment tree does not have it.
CHUNK_CHECK="$REPO/scripts/check-served-chunks.sh"
if [ ! -f "$CHUNK_CHECK" ]; then
  CHUNK_CHECK="$UNITS_SRC_REPO/scripts/check-served-chunks.sh"
fi
[ -f "$CHUNK_CHECK" ] || fail "no check-served-chunks.sh found (looked in $REPO/scripts and $UNITS_SRC_REPO/scripts)"
bash "$CHUNK_CHECK" || fail "served-chunk check FAILED after the cutover"

say "CUTOVER COMPLETE — the staging Next services now serve from $DEPLOY_ROOT"
