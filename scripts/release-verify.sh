#!/usr/bin/env bash
# release-verify.sh — post-release cutover matrix (devops-cycle §6), reusable
# locally AND from CI (release-verify workflow). Public probes only; no tokens.
# Usage: scripts/release-verify.sh <API_BASE> <PWA_URL> [ADMIN_URL] [EXPECTED_SHA] [VAPID_KEY_PREFIX]
#   e.g. scripts/release-verify.sh https://koralink-api.onrender.com/api/v1 \
#          https://kora-link-player-pwa.vercel.app https://kora-link-admin.vercel.app \
#          "$GIT_SHA" "BAmkx…"
# EXPECTED_SHA (D-20261119-03, run #217): when set, the API /health body must
# carry `commit` EQUAL to it, AND (since D-20261211-01, §8) the PWA must serve
# the same SHA via public/build-id.txt (player-pwa Dockerfile bakes GIT_SHA).
# Catches the run-#216 failure class — Render
# rolled prod back to the Sep-25 build and every HTTP probe stayed 200 while
# the WRONG build served for weeks. `commit` missing while EXPECTED_SHA is
# set = old build predating the identity field = FAIL.
# VAPID_KEY_PREFIX (D-20261209-01, run #263): when set, at least one served
# PWA JS chunk must contain this literal prefix. NEXT_PUBLIC_VAPID_PUBLIC_KEY
# is a Coolify BUILD variable (player-pwa/Dockerfile bakes it into the client
# chunks); setting it runtime-only deploys push SILENTLY OFF ("not-configured"
# in usePushNotifications) and no HTTP probe can tell — except this one.
# Leave empty to SKIP (staging runs keyless by design); provided-but-absent
# from every chunk = FAIL (the exact D-20261209-01 trap).
#
# t_c5024f74 (2026-12-17): the poll budgets below are env-tunable so CI can
# cover the ~12 min of sequential Coolify deploys (3-5 min x3) from ONE run
# without weakening any check — same number of tries, longer patience between
# them. Defaults stay 5 x 20s (~2 min) for every existing caller.
RV_RETRIES="${RV_PROBE_RETRIES:-5}"         # tries per SHA/build-id poll (§1/§8)
RV_RETRY_WAIT="${RV_PROBE_RETRY_WAIT:-20}" # seconds between tries
set -uo pipefail
API="${1:?api base url (…/api/v1)}"
PWA="${2:?pwa url}"
ADMIN="${3:-}"
EXPECTED_SHA="${4:-}"
VAPID_KEY_PREFIX="${5:-}"
FAIL=0
ok()   { echo "  [ok] $1"; }
bad()  { echo "  [FAIL] $1"; FAIL=1; }

echo "── 1. API health (+ build identity when EXPECTED_SHA given) ──"
if [ -n "$EXPECTED_SHA" ]; then
  # PR-Agent r1 (run #217): during a Render build window the OLD build keeps
  # answering 200 — so missing/mismatched SHA is RETRYABLE, not an immediate
  # FAIL. PASS only on an exact match; FAIL only when the budget is exhausted
  # (that covers both "still building past the CI wait" and "rolled back").
  # Parse with grep/sed only (no python3 dependency — r1 finding 2).
  HEALTH_CODE=""
  MATCH_REASON=""
  for i in $(seq 1 "$RV_RETRIES"); do
    RESP=$(curl -s -w '\n%{http_code}' --max-time 30 "$API/health" || true)
    HEALTH_CODE=$(printf '%s' "$RESP" | tail -n1)
    if [ "$HEALTH_CODE" = "200" ]; then
      BODY=$(printf '%s' "$RESP" | sed '$d')
      COMMIT=$(printf '%s' "$BODY" | grep -o '"commit":"[^"]*"' | head -1 | sed 's/.*:"//;s/"$//')
      if [ "$COMMIT" = "$EXPECTED_SHA" ]; then
        ok "health 200 · build ${COMMIT:0:12} matches expected SHA"
        MATCH_REASON="match"
        break
      fi
      if [ -z "$COMMIT" ]; then
        MATCH_REASON="health 200 but body has NO build SHA — API build predates the identity field (stale/rolled-back deploy)"
      else
        MATCH_REASON="SERVING STALE BUILD: ${COMMIT:0:12} deployed, ${EXPECTED_SHA:0:12} expected — deploy rolled back or still building"
      fi
      echo "  [..] $MATCH_REASON (try $i/$RV_RETRIES) — new build may still be deploying; retry in ${RV_RETRY_WAIT}s"
    else
      echo "  [..] health got $HEALTH_CODE (try $i/$RV_RETRIES) — deploy may still be building; retry in ${RV_RETRY_WAIT}s"
    fi
    [ "$i" -lt "$RV_RETRIES" ] && sleep "$RV_RETRY_WAIT"
  done
  if [ "$MATCH_REASON" = "match" ]; then :; else bad "${MATCH_REASON:-health never reached 200 (last: $HEALTH_CODE)}"; fi
else
  H=$(curl -s -o /dev/null -w '%{http_code}' --max-time 30 "$API/health")
  [ "$H" = "200" ] && ok "health 200" || bad "health got $H"
fi

echo "── 2. PWA reachable ──"
P=$(curl -s -o /dev/null -w '%{http_code}' -L --max-time 30 "$PWA/")
case "$P" in 200|307) ok "PWA $P";; *) bad "PWA got $P";; esac

echo "── 3. deployed bundle serves the right API URL ──"
# The HTML shell is shared by §3/§4/§7 — fetch once, WITH a retry window:
# during a Coolify/CI deploy the OLD (or absent) shell can still be serving
# when §3 first runs; treating an empty/mini shell as instant-FAIL would
# false-fail exactly the deploy §1/§8 patiently retry (Reviewer A, run #267).
HTML=""
for i in $(seq 1 "$RV_RETRIES"); do
  HTML=$(curl -s -L --max-time 30 "$PWA/en" || true)
  NCH=$(printf '%s' "${HTML:-}" | grep -cE '/_next/static/chunks/[^"]+\.js' || true)
  [ "${NCH:-0}" -ge 1 ] && break
  echo "  [..] shell served $NCH chunks (try $i/$RV_RETRIES) — deploy may still be building; retry in ${RV_RETRY_WAIT}s"
  [ "$i" -lt "$RV_RETRIES" ] && sleep "$RV_RETRY_WAIT"
done
# D-20261211-01 (run #267): the old form grepped ONLY the first <script> chunk
# for onrender.com|vercel.app and printed "[ok] first chunk fetched (deep grep
# skipped)" when the marker was absent — a build against the WRONG API base
# (localhost, staging origin, or a bare host without onrender/vercel) passed
# the release gate. Now: scan up to 60 served chunks for the API base's OWN
# host (extracted from the API_BASE argument, so any environment works) —
# ABSENT = FAIL (the D-20261209-01 direction: an unverifiable bake is a
# failure, not a skip). A shell that never serves a chunk list FAILS.
API_HOST=$(printf '%s' "$API" | sed -E 's#^[a-z]+://##; s#/.*$##')
if [ -z "$API_HOST" ]; then
  bad "could not derive the API host from API_BASE ('$API') — pass a scheme-qualified URL like https://host/api/v1"
else
  FOUND_API=""
  N=0
  # sort -u: Next lists the same chunk under BOTH a preload link and a script
  # tag — duplicates would burn the head -60 budget before the real chunk
  # (PR-Agent r2 on #372: false-negative release gate). §8 dedupes the same way.
  for C in $(printf '%s' "${HTML:-}" | grep -oE '/_next/static/chunks/[^"]+\.js' | sort -u | head -60); do
    N=$((N+1))
    if curl -s --max-time 30 "$PWA$C" | grep -qF -- "$API_HOST"; then FOUND_API="$C"; break; fi
  done
  if [ -n "$FOUND_API" ]; then
    ok "API host ($API_HOST) baked into served chunk $FOUND_API (scanned $N chunks)"
  elif [ "${N:-0}" -eq 0 ]; then
    # Retry window exhausted with an empty/mini shell: the cause is a deploy
    # still in flight (or a downed PWA), NOT a wrong-URL build — name it
    # truthfully so the operator remediates the right thing (PR-Agent r1 #372).
    bad "served shell contained 0 verifiable chunks after 5 tries — the PWA is likely still deploying or DOWN (retry later); if a shell IS serving, re-run this probe"
  else
    bad "API host '$API_HOST' NOT found in any of $N served chunks — the deployed bundle was built against a DIFFERENT API URL (NEXT_PUBLIC_API_URL must be a BUILD variable on the PWA app; runtime vars never reach the bundle)"
  fi
fi

echo "── 4. NO dev-login markers in prod bundle ──"
if echo "${HTML:-}" | grep -qi 'dev-login\|devLogin'; then
  bad "dev-login marker found in HTML shell"
else
  ok "no dev-login markers in shell"
fi

if [ -n "$ADMIN" ]; then
  echo "── 5. Admin reachable ──"
  A=$(curl -s -o /dev/null -w '%{http_code}' -L --max-time 30 "$ADMIN/")
  case "$A" in 200|307) ok "Admin $A";; *) bad "Admin got $A";; esac
fi

echo "── 6. CORS: API must NOT echo arbitrary origins ──"
# grep/sed parse of %{header_json} — NO python3 dependency. The previous
# python3 -c parse was wrapped in `2>/dev/null || true` (Reviewer A, run #263):
# on a host without python3 the whole probe silently degraded to ACAO="" and
# FALSE-PASSED ("foreign origin not echoed") — the release gate losing its
# teeth exactly when the parser is missing. header_json emits
# "key":["value"] pairs; sed extracts the ACAO value.
# PR-Agent r1 on #365 (run #263): a FAILED/TIMED-OUT curl also yields an empty
# ACAO — probe the HTTP code too and treat 000 (no response) as a FAIL, never
# a pass. header_json may contain "|", so split on the FIRST pipe only (code
# is 3 chars or 000 and can never contain one).
CORS_RESP=$(curl -s -o /dev/null -w '%{http_code}|%{header_json}' --max-time 30 -X OPTIONS "$API/auth/dev-login" -H "Origin: https://evil.example" -H "Access-Control-Request-Method: POST" || true)
CORS_CODE="${CORS_RESP%%|*}"
CORS_HEADERS="${CORS_RESP#*|}"
if [ "$CORS_CODE" = "000" ]; then
  bad "CORS probe could not complete (curl error/timeout, code 000) — probe inconclusive, NOT a pass"
else
  ACAO=$(printf '%s' "$CORS_HEADERS" | sed -n 's/.*"access-control-allow-origin":\["\{0,1\}\([^"]*\)"\{0,1\}\].*/\1/p' | head -1)
  [ "$ACAO" != "https://evil.example" ] && ok "foreign origin not echoed (ACAO='${ACAO:-<none>}')" || bad "CORS echoes evil origin!"
fi

if [ -n "$VAPID_KEY_PREFIX" ]; then
  echo "── 7. Push VAPID public key baked into served PWA chunks (D-20261209-01) ──"
  # PR-Agent r1 on #365 (run #263): a short/generic prefix (2-3 chars) collides
  # with unrelated minified JS and green-lights a runtime-only deploy. Real web
  # push public keys are 87 chars and START with a fixed draft; base64url can
  # technically start with any alnum/-/_, so enforce length 8+ (uniqueness in
  # minified bundles) + no chars outside the base64url alphabet + no shell
  # metacharacters (the prefix is grepped with -F, but keep the arg inert).
  case "$VAPID_KEY_PREFIX" in
    *[!A-Za-z0-9_-]*) bad "VAPID_KEY_PREFIX must be plain base64url characters (letters, digits, _ or -)"; VAPID_KEY_PREFIX="" ;;
  esac
  if [ -n "$VAPID_KEY_PREFIX" ] && [ "${#VAPID_KEY_PREFIX}" -lt 8 ]; then
    bad "VAPID_KEY_PREFIX too short (${#VAPID_KEY_PREFIX} chars) — use at least 8 chars of the key's START (real keys are 87 chars); a short prefix collides with minified JS and false-passes"
    VAPID_KEY_PREFIX=""
  fi
  if [ -n "$VAPID_KEY_PREFIX" ]; then
  # NEXT_PUBLIC_* is inlined as a VALUE by the Next.js compiler — the variable
  # NAME never appears in the bundle, so the check greps the literal key
  # prefix. Scan the shell's chunk list first (already fetched in §3), then
  # fall back to a fetch of the built service worker's import list if needed.
  FOUND=""
  # cap 60 of the DEDUPED chunk list (sort -u): preload+script tags list the
  # same chunk twice and duplicates would burn the budget before the baked
  # key's chunk (PR-Agent r2 on #372, same class as the §3 dedupe).
  for C in $(printf '%s' "${HTML:-}" | grep -oE '/_next/static/chunks/[^"]+\.js' | sort -u | head -60); do
    if curl -s --max-time 30 "$PWA$C" | grep -qF -- "$VAPID_KEY_PREFIX"; then FOUND="$C"; break; fi
  done
  if [ -z "$FOUND" ]; then
    SW=$(curl -s --max-time 30 "$PWA/sw.js" || true)
    # the service worker itself may carry the key (workbox precache manifest or
    # a direct inline); scan its body, then any chunks it references
    printf '%s' "$SW" | grep -qF -- "$VAPID_KEY_PREFIX" && FOUND="sw.js"
    for C in $(printf '%s' "$SW" | grep -oE '/_next/static/chunks/[^"]+\.js' | sort -u | head -60); do
      [ -n "$FOUND" ] && break
      if curl -s --max-time 30 "$PWA$C" | grep -qF -- "$VAPID_KEY_PREFIX"; then FOUND="$C"; break; fi
    done
  fi
  if [ -n "$FOUND" ]; then
    ok "push public key prefix present in $FOUND"
  else
    bad "push key prefix NOT found in served chunks — NEXT_PUBLIC_VAPID_PUBLIC_KEY was set as a RUNTIME variable (it must be a Coolify BUILD variable on the PWA app; player-pwa/Dockerfile bakes it at build) — push ships silently OFF"
  fi
  fi
else
  echo "── 7. Push VAPID bake check: SKIPPED (no VAPID_KEY_PREFIX given) ──"
fi

echo "── 8. PWA build identity (D-20261211-01, run #267) ──"
# The API health probe (§1) pins only the API build. The PWA had NO identity
# check at all: a failed or rolled-back PWA build kept every §2-§7 probe green
# while the WRONG bundle served (run-#216 class, PWA side). The player-pwa
# Dockerfile bakes GIT_SHA to public/build-id.txt at build time; §8 fetches it
# over HTTP and compares. Same semantics as §1: exact match = PASS, absent =
# retry window (a Coolify build may still be running, or an OLD pre-identity
# image is serving), exhausted = FAIL. A non-matching body is ALSO retried
# (code follows §1's proven shape: a mismatch is indistinguishable from a
# deploy still in flight — §1's own comment, run #217).
if [ -n "$EXPECTED_SHA" ]; then
  BID_CODE=""
  BID_REASON=""
  for i in $(seq 1 "$RV_RETRIES"); do
    BRESP=$(curl -s -w '\n%{http_code}' --max-time 30 "$PWA/build-id.txt" || true)
    BID_CODE=$(printf '%s' "$BRESP" | tail -n1)
    if [ "$BID_CODE" = "200" ]; then
      BID=$(printf '%s' "$BRESP" | sed '$d' | tr -d '[:space:]')
      if [ "$BID" = "$EXPECTED_SHA" ]; then
        ok "PWA build-id ${BID:0:12} matches expected SHA"
        BID_REASON="match"
        break
      fi
      if [ -z "$BID" ]; then
        BID_REASON="build-id.txt served EMPTY — image built without the GIT_SHA build-arg (pre-identity image, or Coolify build args not wired)"
      else
        BID_REASON="PWA SERVING STALE BUILD: build-id ${BID:0:12}, expected ${EXPECTED_SHA:0:12} — deploy rolled back or still building"
      fi
      echo "  [..] $BID_REASON (try $i/$RV_RETRIES) — new build may still be deploying; retry in ${RV_RETRY_WAIT}s"
    else
      echo "  [..] build-id.txt got $BID_CODE (try $i/$RV_RETRIES) — deploy may still be building; retry in ${RV_RETRY_WAIT}s"
    fi
    [ "$i" -lt "$RV_RETRIES" ] && sleep "$RV_RETRY_WAIT"
  done
  if [ "$BID_REASON" = "match" ]; then :; else bad "${BID_REASON:-build-id.txt never reached 200 (last: $BID_CODE)}"; fi
else
  echo "  [..] SKIPPED (no EXPECTED_SHA given) — pass arg 4 to pin the PWA build"
fi

if [ "$FAIL" = "0" ]; then echo "RELEASE-VERIFY: ALL GREEN"; else echo "RELEASE-VERIFY: FAILURES PRESENT"; exit 1; fi
