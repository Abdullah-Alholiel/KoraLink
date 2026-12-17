#!/usr/bin/env bash
# prove-midbuild-chunks.sh — PROVE that the staging PWA keeps serving its
# client chunks THROUGHOUT an in-tree `next build` (kanban t_23169400).
#
# The 2026-12-16 staging outage class: during a build, `next build` wipes
# `.next/`, and the running server (served from the work tree) 404'd its
# client chunks for the WHOLE build window — a dead login page while every
# health probe stayed green.
#
# This probe:
#   1. captures the chunk URLs the LIVE /en/login page references;
#   2. starts a REAL `next build` in the work tree (the thing that used to
#      wipe the served tree);
#   3. polls every chunk URL CONTINUOUSLY during the build window and after;
#   4. reports the worst observed state.
#
# The claim "the mid-build window is closed" is only true if EVERY sample
# during the build answered 200. A single non-200 fails the proof.
#
# Usage:
#   bash scripts/prove-midbuild-chunks.sh [--app player-pwa]
# Env: PROBE_INTERVAL (default 3s), BUILD_TIMEOUT (default 900s)
set -uo pipefail

REPO="${REPO:-/home/ubuntu/projects/koralink}"
APP="${APP:-player-pwa}"
PORT=3000
BASE="http://127.0.0.1:$PORT"
INTERVAL="${PROBE_INTERVAL:-3}"
BUILD_TIMEOUT="${BUILD_TIMEOUT:-900}"
LOG="${LOG:-/tmp/midbuild-chunk-probe.log}"

case "${1:-}" in
  --app) APP="$2"; ;;
esac

say() { echo "$*"; }
say "── mid-build chunk probe: $APP ──"

# 1. The chunk URLs the live page references.
HTML="$(curl -s -L --max-time 10 "$BASE/en/login" || true)"
CHUNKS="$(printf '%s' "$HTML" | grep -oE '/_next/static/[^"]+\.js' | sort -u)"
COUNT="$(printf '%s' "$CHUNKS" | grep -c . || true)"
[ "${COUNT:-0}" -gt 0 ] || { echo "❌ the live page references 0 chunk URLs — cannot probe"; exit 1; }
say "   probing $COUNT chunk URLs every ${INTERVAL}s"

# 2. Start the real build in the work tree (this is what used to wipe the
#    served tree).
cd "$REPO" || exit 1
BUILD_LOG="/tmp/midbuild-build.log"
: > "$BUILD_LOG"
say "   starting a real build in $REPO (log: $BUILD_LOG)"
(
  cd "$REPO/apps/$APP" || exit 1
  env -u NODE_ENV npx next build >> "$BUILD_LOG" 2>&1
  echo "BUILD_EXIT=$?" >> "$BUILD_LOG"
) &
BUILD_PID=$!

# 3. Poll the chunks throughout the build window.
: > "$LOG"
SAMPLES=0
FAILURES=0
FIRST_FAILURE=""
BUILD_STARTED=1
while kill -0 "$BUILD_PID" 2>/dev/null; do
  while IFS= read -r c; do
    [ -z "$c" ] && continue
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE$c" 2>/dev/null || echo 000)"
    [ -z "$code" ] && code=000
    SAMPLES=$((SAMPLES + 1))
    if [ "$code" != "200" ]; then
      FAILURES=$((FAILURES + 1))
      [ -z "$FIRST_FAILURE" ] && FIRST_FAILURE="$c → $code"
      echo "$(date -u +%H:%M:%S) FAIL $c → $code" >> "$LOG"
    else
      echo "$(date -u +%H:%M:%S) ok $c" >> "$LOG"
    fi
  done <<< "$CHUNKS"
  sleep "$INTERVAL"
done
wait "$BUILD_PID" 2>/dev/null
BUILD_EXIT="$(grep -oE 'BUILD_EXIT=[0-9]+' "$BUILD_LOG" | tail -1 | cut -d= -f2)"
BUILD_STARTED=0

# 4. One more sweep after the build (the postbuild sync/restart window).
for _ in 1 2 3; do
  while IFS= read -r c; do
    [ -z "$c" ] && continue
    code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 5 "$BASE$c" 2>/dev/null || echo 000)"
    [ -z "$code" ] && code=000
    SAMPLES=$((SAMPLES + 1))
    if [ "$code" != "200" ]; then
      FAILURES=$((FAILURES + 1))
      [ -z "$FIRST_FAILURE" ] && FIRST_FAILURE="$c → $code"
      echo "$(date -u +%H:%M:%S) FAIL(after) $c → $code" >> "$LOG"
    fi
  done <<< "$CHUNKS"
  sleep 2
done

echo
echo "── RESULT ──"
echo "   build exit:      ${BUILD_EXIT:-unknown}"
echo "   chunk samples:   $SAMPLES"
echo "   failed samples:  $FAILURES"
echo "   first failure:   ${FIRST_FAILURE:-none}"
echo "   log:             $LOG"
if [ "$FAILURES" -eq 0 ]; then
  echo "   MIDBUILD-PROBE: GREEN — every chunk answered 200 throughout the build window"
  exit 0
fi
echo "   MIDBUILD-PROBE: RED — $FAILURES chunk samples failed during the build window"
exit 1
