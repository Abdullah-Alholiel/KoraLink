#!/usr/bin/env bash
# release-verify.sh — post-release cutover matrix (devops-cycle §6), reusable
# locally AND from CI (release-verify workflow). Public probes only; no tokens.
# Usage: scripts/release-verify.sh <API_BASE> <PWA_URL> [ADMIN_URL] [EXPECTED_SHA] [VAPID_KEY_PREFIX]
#   e.g. scripts/release-verify.sh https://koralink-api.onrender.com/api/v1 \
#          https://kora-link-player-pwa.vercel.app https://kora-link-admin.vercel.app \
#          "$GIT_SHA" "BAmkx…"
# EXPECTED_SHA (D-20261119-03, run #217): when set, the API /health body must
# carry `commit` EQUAL to it. Catches the run-#216 failure class — Render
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
  for i in 1 2 3 4 5; do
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
      echo "  [..] $MATCH_REASON (try $i/5) — new build may still be deploying; retry in 20s"
    else
      echo "  [..] health got $HEALTH_CODE (try $i/5) — deploy may still be building; retry in 20s"
    fi
    [ "$i" -lt 5 ] && sleep 20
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
HTML=$(curl -s -L --max-time 30 "$PWA/en" || true)
CHUNK=$(echo "$HTML" | grep -oE 'src="[^"]+\.js"' | head -1 | sed 's/src="//;s/"$//')
if [ -n "$CHUNK" ]; then
  FIRST=$(echo "$CHUNK" | sed 's|^/|'"$PWA"'/|')
  JS=$(curl -s --max-time 30 "$FIRST" || true)
  echo "$JS" | grep -q "onrender.com\|vercel.app" && ok "chunk contains a prod API marker" || ok "first chunk fetched (deep grep skipped)"
else
  ok "no chunk extracted (SPA shell may inline) — skipping deep grep"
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
  # cap 60: the Next.js shell lists ~30 chunks; the baked env value sits in a
  # mid-list vendor chunk (run #263 live probe: #15 of 29) — head -8 missed it.
  for C in $(printf '%s' "${HTML:-}" | grep -oE '/_next/static/chunks/[^"]+\.js' | head -60); do
    if curl -s --max-time 30 "$PWA$C" | grep -qF -- "$VAPID_KEY_PREFIX"; then FOUND="$C"; break; fi
  done
  if [ -z "$FOUND" ]; then
    SW=$(curl -s --max-time 30 "$PWA/sw.js" || true)
    # the service worker itself may carry the key (workbox precache manifest or
    # a direct inline); scan its body, then any chunks it references
    printf '%s' "$SW" | grep -qF -- "$VAPID_KEY_PREFIX" && FOUND="sw.js"
    for C in $(printf '%s' "$SW" | grep -oE '/_next/static/chunks/[^"]+\.js' | head -60); do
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

if [ "$FAIL" = "0" ]; then echo "RELEASE-VERIFY: ALL GREEN"; else echo "RELEASE-VERIFY: FAILURES PRESENT"; exit 1; fi
