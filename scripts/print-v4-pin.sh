#!/usr/bin/env bash
# print-v4-pin.sh — ONE-SOURCE release pin line (D-20261213-01, run #271)
#
# Prints the v4 release pin computed LIVE from git — never hand-edited surfaces.
# The end-of-run factory step writes this line into v4-sitting-sheet.md, the
# production plan §5, kanban/OWNER-QUEUE.md and the PR #341 body. The sitting
# sheet's step 1 re-runs this script so the owner always reads a live pin.
#
# Usage: bash scripts/print-v4-pin.sh          (from any workdir inside the repo)
#        bash scripts/print-v4-pin.sh --quiet  (line only, no header)
set -uo pipefail

REPO="$(git rev-parse --show-toplevel 2>/dev/null)" || {
  echo "ERROR: not inside the koralink git repo" >&2
  exit 1
}
cd "$REPO"

git fetch --quiet origin main staging release/v4-rc 2>/dev/null

PIN="$(git rev-parse --short=8 origin/release/v4-rc 2>/dev/null)" || {
  echo "ERROR: origin/release/v4-rc missing" >&2
  exit 1
}
TIP="$(git rev-parse --short=8 origin/staging)"
AHEAD="$(git rev-list --count origin/main..origin/staging)"
MIGS="$(ls apps/api/drizzle/*.sql 2>/dev/null | sed -E 's#.*/([0-9]{4})_.*#\1#' | sort -n | tail -1)"
RIDES="see PR #341 title"

LINE="v4 pin: ${PIN} (${AHEAD} ahead of main, staging tip ${TIP}, rides migrations up to ${MIGS:-?} — ${RIDES})"
if [ "${1:-}" = "--quiet" ]; then
  echo "$LINE"
else
  echo "$LINE"
  echo "(one-source: scripts/print-v4-pin.sh — surfaces copy this line; never hand-edit a pin)"
fi
