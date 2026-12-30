#!/usr/bin/env bash
# check-served-chunks.sh — are the client JS chunks referenced by the SERVED
# /login HTML actually reachable? (t_c5024f74, owner release-hygiene brief
# 2026-12-17.)
#
# Why: the 2026-12-16 staging outage — an in-tree build replaced .next/
# standalone's static chunks while the OLD admin process kept running, so the
# login page served <script src> URLs pointing at deleted files (HTTP 400).
# Every health probe stayed green for ~35h because none fetched the chunks.
# This check fetches the login HTML the way a browser would and GETs every
# chunk URL it references; any non-200 answer = the served page is broken.
#
# Usage:
#   scripts/check-served-chunks.sh
#       Check BOTH staging surfaces (admin :9451/login + PWA :9450/en/login
#       on the Tailscale funnel host). Used by deploy-staging.sh (H8) and the
#       uptime watchdog (§7).
#   scripts/check-served-chunks.sh <base-url> <login-path> [label]
#       Check ONE surface. CHUNKCHECK_HTML_FILE=<path> uses that file as the
#       HTML instead of fetching the page (scratch/red-test mode: point base
#       at the origin that should serve the chunks; a doctored HTML with a
#       dead chunk URL must exit 1 WITHOUT touching any live page).
#
# Env: CHUNKCHECK_MAX_CHUNKS (default 30; the watchdog samples 8 to stay
# cheap), CHUNKCHECK_CURL_TMO (default 15s).
# Exit: 0 all chunks reachable · 1 any chunk dead/unverifiable.
set -uo pipefail
TS_NET="${TS_NET:-aa.tail2948f9.ts.net}"
MAX_CHUNKS="${CHUNKCHECK_MAX_CHUNKS:-30}"
TMO="${CHUNKCHECK_CURL_TMO:-15}"
FAIL=0
ok()  { echo "  [ok] $1"; }
bad() { echo "  [FAIL] $1"; FAIL=1; }

# check_one <label> <base> <login_path>
# Uses CHUNKCHECK_HTML_FILE as the HTML body when set (scratch tests), else
# fetches "$base$login_path". Chunk URLs are always fetched for real.
check_one() {
  local label="$1" base="$2" login_path="$3" html="" code=""
  if [ -n "${CHUNKCHECK_HTML_FILE:-}" ]; then
    if [ ! -f "$CHUNKCHECK_HTML_FILE" ]; then
      bad "$label: CHUNKCHECK_HTML_FILE not found: $CHUNKCHECK_HTML_FILE"
      return
    fi
    html="$(cat "$CHUNKCHECK_HTML_FILE")"
  else
    code="$(curl -s -o /dev/null -w '%{http_code}' -L --max-time "$TMO" "$base$login_path" || true)"
    case "$code" in
      200) : ;;
      *) bad "$label: login page $base$login_path got $code (expected 200)"; return ;;
    esac
    html="$(curl -s -L --max-time "$TMO" "$base$login_path" || true)"
  fi

  # Deduped chunk list (preload link + script tag can list the same chunk
  # twice; duplicates would burn the cap before a real dead chunk — same
  # dedupe rationale as release-verify.sh §3/§8).
  local chunks
  chunks="$(printf '%s' "$html" | grep -oE '/_next/static/[^"]+\.js' | sort -u | head -"$MAX_CHUNKS")"
  if [ -z "$chunks" ]; then
    bad "$label: served login HTML contains 0 /_next/static/*.js URLs — page is broken or not a Next page"
    return
  fi

  local total=0 dead=0 dead_list="" c hc
  while IFS= read -r c; do
    [ -z "$c" ] && continue
    total=$((total + 1))
    hc="$(curl -s -o /dev/null -w '%{http_code}' --max-time "$TMO" "$base$c" || true)"
    [ -z "$hc" ] && hc=000
    if [ "$hc" != "200" ]; then
      # One retry after 3s: an in-tree build briefly wipes/re-syncs the
      # standalone tree (and a funnel GET can flake) — a 2-second race must
      # not alarm; the 35-hour outage class persists and fails both tries.
      sleep 3
      hc="$(curl -s -o /dev/null -w '%{http_code}' --max-time "$TMO" "$base$c" || true)"
      [ -z "$hc" ] && hc=000
    fi
    if [ "$hc" != "200" ]; then
      dead=$((dead + 1))
      dead_list="$dead_list $c"
    fi
  done <<< "$chunks"

  if [ "$dead" -eq 0 ]; then
    ok "$label: $total/$total served chunk URLs answer 200"
  else
    bad "$label: $dead of $total served chunk URLs NOT reachable (got non-200):$dead_list — the running process is serving HTML that points at missing files (restart the service or redeploy)"
  fi
}

if [ "$#" -eq 0 ]; then
  echo "── served-chunk check: staging admin + PWA ($TS_NET) ──"
  check_one "admin" "https://$TS_NET:9451" "/login"
  # Both locales (PR-Agent r3 MINOR on #394): /ar/login can reference chunks
  # the /en page never loads — Arabic-only chunk breakage must alarm too.
  check_one "pwa-en" "https://$TS_NET:9450" "/en/login"
  check_one "pwa-ar" "https://$TS_NET:9450" "/ar/login"
else
  BASE="${1:?usage: check-served-chunks.sh [base_url login_path [label]]}"
  LOGIN_PATH="${2:?usage: check-served-chunks.sh [base_url login_path [label]]}"
  LABEL="${3:-surface}"
  echo "── served-chunk check: $LABEL ($BASE$LOGIN_PATH) ──"
  check_one "$LABEL" "$BASE" "$LOGIN_PATH"
fi

if [ "$FAIL" -eq 0 ]; then
  echo "CHUNK-CHECK: GREEN"
else
  echo "CHUNK-CHECK: FAILURES PRESENT"
  exit 1
fi
