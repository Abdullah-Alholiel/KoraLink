#!/usr/bin/env bash
# KoraLink uptime watchdog — CTO review 2026-09-02 (board P1-20)
# Checks every 5 min (systemd timer): the three app services, disk space,
# last-nightly-backup freshness. Status lines append to
# /home/ubuntu/.local/state/koralink-watchdog.log (rotated by size below).
# Abdullah-facing escalation (Telegram/email) attaches when the observability
# slice lands — board P1-20 rider; for now failures are visible in the log
# and in `systemctl --user status koralink-watchdog.timer`.
set -u

STATE_DIR="/home/ubuntu/.local/state"
LOG="$STATE_DIR/koralink-watchdog.log"
BACKUP_DIR="/home/ubuntu/backups/koralink"
MAXLOG=1048576 # 1 MiB

mkdir -p "$STATE_DIR"
[ -f "$LOG" ] && [ "$(stat -c%s "$LOG" 2>/dev/null || echo 0)" -gt "$MAXLOG" ] && : > "$LOG"

say() { echo "$(date -u '+%Y-%m-%dT%H:%M:%SZ') $*" >> "$LOG"; }

FAIL=0

# 1. App services must be 'active'.
for svc in koralink-api koralink-pwa koralink-admin; do
  if systemctl --user is-active --quiet "$svc"; then
    say "OK $svc active"
  else
    say "FAIL $svc NOT active"
    FAIL=1
  fi
done

# 2. Postgres container must be running.
if docker inspect -f '{{.State.Running}}' koralink-postgres 2>/dev/null | grep -q true; then
  say "OK koralink-postgres running"
else
  say "FAIL koralink-postgres NOT running"
  FAIL=1
fi

# 3. Disk: root filesystem >85% used is a warning, >92% a failure.
DISK=$(df --output=pcent / | tail -1 | tr -dc '0-9')
if [ "$DISK" -gt 92 ]; then
  say "FAIL disk ${DISK}% full"
  FAIL=1
elif [ "$DISK" -gt 85 ]; then
  say "WARN disk ${DISK}% full"
else
  say "OK disk ${DISK}%"
fi

# 4. Backup freshness: newest dump must be <26h old (nightly + slack).
if [ -d "$BACKUP_DIR" ]; then
  LATEST=$(ls -t "$BACKUP_DIR"/koralink-*.sql.gz 2>/dev/null | head -1)
  if [ -n "$LATEST" ]; then
    AGE=$(( $(date -u +%s) - $(stat -c%Y "$LATEST") ))
    if [ "$AGE" -gt 93600 ]; then
      say "FAIL last backup ${AGE}s old (>26h): $LATEST"
      FAIL=1
    else
      say "OK backup age ${AGE}s"
    fi
  else
    say "FAIL no backups found in $BACKUP_DIR"
    FAIL=1
  fi
fi

# 4b. PROD backup freshness (P2-303, run #184): the prod dumps land via
# koralink-backup-prod.timer (03:20 UTC → /home/ubuntu/backups/koralink-prod).
# Since 2026-11-16 production runs on the VPS (Coolify koralink-prod-pg) and the
# timer dumps THAT database (repo script default TARGET_MODE=vps / VPS-side
# drop-in) — this check reads the same dir, so it is target-agnostic.
# Section 4 only watches the STAGING dir — a silently dead prod timer would
# never alarm here. Same threshold (nightly + slack); one shared literal.
MAX_BACKUP_AGE_S=93600 # 26h
PROD_BACKUP_DIR="/home/ubuntu/backups/koralink-prod"
if [ -d "$PROD_BACKUP_DIR" ]; then
  PROD_LATEST=$(ls -t "$PROD_BACKUP_DIR"/koralink-prod-*.sql.gz 2>/dev/null | head -1)
  if [ -n "$PROD_LATEST" ]; then
    PROD_AGE=$(( $(date -u +%s) - $(stat -c%Y "$PROD_LATEST") ))
    if [ "$PROD_AGE" -gt "$MAX_BACKUP_AGE_S" ]; then
      say "FAIL last PROD backup ${PROD_AGE}s old (>26h): $PROD_LATEST"
      FAIL=1
    else
      say "OK prod backup age ${PROD_AGE}s"
    fi
  else
    say "FAIL no prod backups found in $PROD_BACKUP_DIR"
    FAIL=1
  fi
else
  say "FAIL prod backup dir missing: $PROD_BACKUP_DIR"
  FAIL=1
fi

# 4c. OFFSITE freshness (F9, Life-OS worker D-20261125-02): run the repo's
# offsite-freshness.sh; OFFSITE RED fails the unit. Disabled until the owner
# sets GH_BACKUP_REPO in /home/ubuntu/.config/koralink/offsite.env
# (OWNER-QUEUE NEW-10) — until then the push script has no target and an
# alarm here would be permanent noise, so we log the disabled state instead.
OFFSITE_ENV="/home/ubuntu/.config/koralink/offsite.env"
OFFSITE_FRESH="/home/ubuntu/projects/koralink/scripts/offsite-freshness.sh"
# A real repo slug looks like owner/repo; run #227 wrote the placeholder
# "OWNER-STEP-PENDING/..." to hold the file shape until the owner acts —
# the placeholder counts as NOT set (a bogus slug would arm a permanent RED).
GH_REPO_VAL="$(grep '^GH_BACKUP_REPO=' "$OFFSITE_ENV" 2>/dev/null | cut -d= -f2- | tr -d '[:space:]')"
GH_REPO_VAL="$(printf '%s' "$GH_REPO_VAL" | tr -d '"')"
GH_REPO_VAL="$(printf '%s' "$GH_REPO_VAL" | tr -d "'")"
if [ -n "$GH_REPO_VAL" ] \
   && [ "${GH_REPO_VAL#OWNER-STEP-PENDING}" = "$GH_REPO_VAL" ] \
   && printf '%s' "$GH_REPO_VAL" | grep -qE '^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+$'; then
  if [ -x "$OFFSITE_FRESH" ]; then
    OFFSITE_OUT="$(bash "$OFFSITE_FRESH" 2>/dev/null || true)"
    if printf '%s' "$OFFSITE_OUT" | grep -q "OFFSITE RED"; then
      say "FAIL $OFFSITE_OUT"
      FAIL=1
    elif [ -n "$OFFSITE_OUT" ]; then
      say "WARN $OFFSITE_OUT"
    else
      say "OK offsite fresh"
    fi
  else
    say "FAIL offsite-freshness.sh missing: $OFFSITE_FRESH"
    FAIL=1
  fi
else
  say "OK offsite check disabled (GH_BACKUP_REPO not set — owner step NEW-10)"
fi

# 4c-bis. UPLOADS-offsite freshness (D-20261206-02, run #258): the venue-photo
# and avatar buckets now have their own encrypted offsite push
# (uploads-offsite-push.sh, daily 04:47 UTC timer). Same gate shape as §4c:
# a state file that only lands after remote verification, RED/AMBER by age.
# The DB-offsite §4c gate stays independent — a DB-push failure must not mask
# an uploads failure (or vice versa).
UPLOADS_FRESH="/home/ubuntu/projects/koralink/scripts/uploads-offsite-freshness.sh"
if [ -x "$UPLOADS_FRESH" ]; then
  UPLOADS_OUT="$(bash "$UPLOADS_FRESH" 2>/dev/null || true)"
  if printf '%s' "$UPLOADS_OUT" | grep -q "UPLOADS OFFSITE RED"; then
    say "FAIL $UPLOADS_OUT"
    FAIL=1
  elif [ -n "$UPLOADS_OUT" ]; then
    say "WARN $UPLOADS_OUT"
  else
    say "OK uploads-offsite fresh"
  fi
else
  say "WARN uploads-offsite-freshness.sh missing: $UPLOADS_FRESH"
fi

# 6. PRODUCTION health + identity probes (Life-OS worker D-20261203-02, run #251):
# nothing watched production before this section — a dead prod app only showed
# up when someone happened to open it. Public probes only (no tokens, names
# never printed). Expected states: API /health = 200; PWA /en = 200;
# admin root = 200 or 307 (307 = redirect to /login — Coolify container health
# checks hit the same route, see promote-flow.md "Health checks").
# PROD expected SHA (optional): when KORALINK_PROD_SHA is set (exported by the
# operator after a release), the API body must carry commit == SHA; mismatch
# logs WARN (old build still serving — Coolify unhealthy-deploy behavior per
# promote-flow.md), not FAIL, so a mid-deploy window does not false-alarm.
PROD_API="https://api.145.241.109.213.sslip.io/api/v1/health"
PROD_PWA="https://app.145.241.109.213.sslip.io/en"
PROD_PWA_AR="https://app.145.241.109.213.sslip.io/ar"
PROD_ADMIN="https://admin.145.241.109.213.sslip.io"
PROD_TMO="${KORALINK_PROD_PROBE_TIMEOUT:-10}"
# r1-hygiene: mktemp (never a predictable /tmp path — unattended cron, symlink
# class), trap-cleaned; the API body is only read for the optional SHA check.
PROD_API_TMP="$(mktemp "${TMPDIR:-/tmp}/uw-prod-api.XXXXXX" 2>/dev/null)" || PROD_API_TMP=""
if [ -z "$PROD_API_TMP" ]; then
  # mktemp failure must not garble the probe into a false FAIL (r2 minor):
  # /dev/null absorbs the body; the optional SHA check is then skipped below.
  PROD_API_TMP="/dev/null"
fi
# r3 IMPORTANT: the trap must NEVER rm the /dev/null fallback (a root-run cron
# would unlink the device node system-wide). Track whether we own the file.
# r7: if/fi (not &&-short-circuit) — a short-circuited test leaves status 1 in
# the trap, which would override a healthy run's exit 0.
PROD_API_TMP_OURS=1
[ "$PROD_API_TMP" = "/dev/null" ] && PROD_API_TMP_OURS=0
trap 'if [ "$PROD_API_TMP_OURS" = "1" ]; then rm -f "$PROD_API_TMP" 2>/dev/null; fi' EXIT
# r2 "missing for optimal": one retry per prod probe — the first network check
# in a 5-min cron through sslip/Traefik will occasionally flake; a single
# 5s-later retry kills the transient FAIL lines without masking a real outage
# (a dead host fails both attempts).
prod_probe() { # $1=URL → prints final http_code (000 on total failure)
  local url="$1" c
  # NO -k (r4): the prod hosts carry a real certificate (verified live run
  # #251 — all three probe clean with verification ON); dropping -k means a
  # forged/self-signed answer can no longer silence an outage alarm.
  # r6: the retry also covers transient 5xx (one 502/503/504 from Traefik or
  # a Coolify container restart must not alarm on the first sight).
  c="$(curl -s -m "$PROD_TMO" -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
  [ -z "$c" ] && c=000
  if [ "$c" = "000" ] || [ "$c" = "502" ] || [ "$c" = "503" ] || [ "$c" = "504" ]; then
    sleep 5
    c="$(curl -s -m "$PROD_TMO" -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    [ -z "$c" ] && c=000
  fi
  printf '%s' "$c"
}

# r5: redirect-following variant with the same one-retry transient protection
# (incl. transient 5xx — r7 parity).
prod_probe_L() { # $1=URL → prints final http_code (000 on total failure)
  local url="$1" c
  c="$(curl -s -L -m "$PROD_TMO" -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
  [ -z "$c" ] && c=000
  if [ "$c" = "000" ] || [ "$c" = "502" ] || [ "$c" = "503" ] || [ "$c" = "504" ]; then
    sleep 5
    c="$(curl -s -L -m "$PROD_TMO" -o /dev/null -w '%{http_code}' "$url" 2>/dev/null || true)"
    [ -z "$c" ] && c=000
  fi
  printf '%s' "$c"
}

# API probe WITH retry (r3 minor: the primary production check deserves the
# same transient-flake protection as the other probes; the body file is
# rewritten on each attempt — only the final body is read for the SHA check).
api_probe() { # → sets CODE; writes body to $PROD_API_TMP
  # cert-verified (r4) — same reasoning as prod_probe; r6/r7: retry covers
  # transient 5xx too (parity with prod_probe — the PRIMARY check must not
  # alarm on one Traefik blip).
  CODE="$(curl -s -m "$PROD_TMO" -o "$PROD_API_TMP" -w '%{http_code}' "$PROD_API" 2>/dev/null || true)"
  [ -z "$CODE" ] && CODE=000
  if [ "$CODE" = "000" ] || [ "$CODE" = "502" ] || [ "$CODE" = "503" ] || [ "$CODE" = "504" ]; then
    sleep 5
    CODE="$(curl -s -m "$PROD_TMO" -o "$PROD_API_TMP" -w '%{http_code}' "$PROD_API" 2>/dev/null || true)"
    [ -z "$CODE" ] && CODE=000
  fi
}
api_probe
code="$CODE"
if [ "$code" = "200" ]; then
  if [ -n "${KORALINK_PROD_SHA:-}" ] && [ "$PROD_API_TMP" != "/dev/null" ]; then
    served="$(grep -o '"commit":"[a-f0-9]\{7,40\}"' "$PROD_API_TMP" 2>/dev/null | cut -d'"' -f4)"
    if [ -z "$served" ]; then
      say "WARN prod api health 200 but no commit field (build predates identity?)"
    elif [ -n "$KORALINK_PROD_SHA" ] && case "$served" in "$KORALINK_PROD_SHA"*) true ;; *) false ;; esac; then
      # prefix match: an operator may export the 7-12 char short SHA; the body
      # carries the full 40-char commit (r2 minor)
      say "OK prod api 200 commit matches"
    else
      say "WARN prod api serving commit ${served} != expected ${KORALINK_PROD_SHA} (old build still serving — check Coolify app health, then redeploy)"
    fi
  else
    say "OK prod api 200"
  fi
else
  say "FAIL prod api health got $code (expected 200) — ${PROD_API}"
  FAIL=1
fi

code="$(prod_probe "$PROD_PWA")"
if [ "$code" = "200" ]; then
  say "OK prod pwa 200"
else
  say "FAIL prod pwa got $code (expected 200) — ${PROD_PWA}"
  FAIL=1
fi

# ar/en parity probe (PR-Agent r1): an Arabic-locale-only regression must alarm
# even while /en stays 200 (same monitoring parity the staging matrix H-checks keep).
code="$(prod_probe "$PROD_PWA_AR")"
if [ "$code" = "200" ]; then
  say "OK prod pwa-ar 200"
else
  say "FAIL prod pwa-ar got $code (expected 200) — ${PROD_PWA_AR}"
  FAIL=1
fi

code="$(prod_probe_L "$PROD_ADMIN")"
# -L variant: follow the redirect (r4 — a locale-matcher-style 307→404
# regression must alarm, not read as healthy) with the r5/r7 retry.
# r9: accept the FINAL 200 only — with -L in play a terminating 307 means a
# redirect loop (curl hit its redirect cap), not a healthy admin; that alarms.
case "$code" in
  200) say "OK prod admin 200" ;;
  *) say "FAIL prod admin got $code (expected final 200 after redirects) — ${PROD_ADMIN}"; FAIL=1 ;;
esac

# 7. SERVED-CHUNK reachability (t_c5024f74, 2026-12-17): the 2026-12-16
# staging outage class — an old process serving /login HTML whose chunk URLs
# point at files a newer in-tree build deleted (HTTP 400 on the JS) — kept
# every probe above green for ~35h because none fetched the client chunks.
# Cheap fix: sample 8 chunk URLs per surface (CHUNKCHECK_MAX_CHUNKS) and fail
# if any answer non-200. Staging-only (the prod sslip surfaces are checked in
# §6 with their own page probes; prod builds run in Coolify containers whose
# files cannot be wiped by an in-tree build).
#
# t_23169400: the served tree now lives in the stable deploy dir
# (~/koralink-deploy/<app>/current → releases/<id>), which NO build writes to.
# The mid-build chunk-404 window is therefore GONE — a build cannot wipe the
# served chunks any more. So the old coarse deferral (a 20-minute LOCK.json
# freshness window, which suppressed this check for the WHOLE build and
# blind-sided the 35h outage) is REMOVED: the check now runs on every fire.
#
# The only remaining window is the sub-second restart inside the publish
# itself, which the publish script marks with
# ~/koralink-deploy/.in-progress/<app>. That marker is precise (seconds,
# not minutes) and is only honoured while it is FRESH (<120s).
DEPLOY_IN_PROGRESS=/home/ubuntu/koralink-deploy/.in-progress
SWAP_MARKER_MAX_AGE_S=120
# The marker is PER APP (the publish writes one file per app), so the check is
# skipped only while ANY of them is fresh.
if ls "$DEPLOY_IN_PROGRESS"/* >/dev/null 2>&1 \
   && [ "$(( $(date +%s) - $(stat -c%Y "$(ls -t "$DEPLOY_IN_PROGRESS"/* 2>/dev/null | head -1)" 2>/dev/null || echo 0) ))" -lt "$SWAP_MARKER_MAX_AGE_S" ]; then
  say "OK served-chunk check deferred (publish swap in progress — marker fresher than ${SWAP_MARKER_MAX_AGE_S}s)"
else
  CHUNKCHECK_MAX_CHUNKS=8 bash "$(dirname "$0")/check-served-chunks.sh" \
    || { say "FAIL served-chunk check: a staging login page references chunk files that answer non-200 (restart the stale service or redeploy)"; FAIL=1; }
fi

if [ "$FAIL" -eq 1 ]; then
  say "=== WATCHDOG: FAILURES DETECTED ==="
  exit 1
fi
exit 0
