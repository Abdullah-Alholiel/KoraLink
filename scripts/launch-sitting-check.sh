#!/usr/bin/env bash
# scripts/launch-sitting-check.sh — read-only launch-readiness report (P1-45-adjacent;
# Life-OS worker requests D-20261202-02 + D-20261203-02, runs #249/#251).
#
# Prints, WITHOUT secrets, which launch conditions wait on which owner step:
# flag presence/emptiness only (lengths, never values). Read-only: no writes,
# no restarts, no config changes. The only network traffic is the public
# production /health probe (no tokens — the same endpoint any browser hits).
# Exit 0 always (report tool, not a gate).
#
# Owner steps referenced: O3 (Moyasar dashboard), O5 (push device test),
# O6 (lawyer), O7 (Turnstile arm + A6 public go), NEW-10 (offsite repo + age-key escrow).
#
# D-20261203-02 corrections (run #251) — the env NAMES now match what the code
# actually reads (verified by grep at authoring time):
#   - Moyasar canonical secret is MOYASAR_SECRET_KEY
#     (resolveMoyasarSecretKey: MOYASAR_SECRET_KEY ?? MOYASAR_SECRET_KEY_TEST —
#     moyasar.client.ts); the _TEST fallback and MOYASAR_LIVE_ALLOWED are the
#     two other real names. The old MOYASAR_SECRET_KEY_LIVE row watched a name
#     nothing reads.
#   - Turnstile names are TURNSTILE_SECRET_KEY + TURNSTILE_SITE_KEY
#     (turnstile.service.ts; the PWA receives the site key via /health —
#     NEXT_PUBLIC_TURNSTILE_SITE_KEY has no PWA consumer). Live ARMED state is
#     read from the PRODUCTION /health payload (turnstile.enabled + siteKey),
#     so the row reflects the real prod posture, not a staging file.
#   - GH_BACKUP_REPO lives in ~/.config/koralink/offsite.env
#     (db-offsite-push.sh ENV_FILE) — the old path $repo/.deploy-tokens no
#     longer exists. Override the location with OFFSITE_ENV_FILE.
set -u

repo="${KORALINK_REPO:-/home/ubuntu/projects/koralink}"
offsite_env="${OFFSITE_ENV_FILE:-$HOME/.config/koralink/offsite.env}"
PROD_API_BASE="${KORALINK_PROD_API:-https://api.145.241.109.213.sslip.io/api/v1}"

masked_state() { # $1=file $2=key → SET | EMPTY | ABSENT | FILE-MISSING (value never printed)
  local f="$1" k="$2" line
  [ -f "$f" ] || { echo "FILE-MISSING"; return; }
  line=$(grep -E "^${k}=" "$f" | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | sed 's/[[:space:]]*$//')
  if [ -z "$line" ]; then echo "EMPTY";
  elif [ "$line" = "OWNER-STEP-PENDING" ]; then echo "PLACEHOLDER";
  else echo "SET"; fi
}

bool_state() { # $1=file $2=key → prints the literal boolean (true/false/EMPTY) — booleans are not secrets
  local f="$1" k="$2" line
  [ -f "$f" ] || { echo "FILE-MISSING"; return; }
  line=$(grep -E "^${k}=" "$f" | tail -1 | cut -d= -f2- | tr -d '"' | tr -d "'" | sed 's/[[:space:]]*$//')
  case "$line" in
    "") echo "EMPTY" ;;
    true|false) echo "$line" ;;
    *) echo "SET(non-bool)" ;;
  esac
}

# Live prod /health truth (public endpoint, no tokens): turnstile armed state.
# Output: ENABLED/PAYLOAD-MISSING/UNREACHABLE + siteKey PRESENT/ABSENT.
prod_turnstile_state() {
  local body segment
  # -f: a 5xx/HTML error page must read UNREACHABLE, not "DISABLED" (r2 fix —
  # curl exits 0 on HTTP errors without it).
  # cert-verified (r5 parity with the watchdog): no -k; a forged self-signed
  # /health payload can no longer fake "Turnstile armed".
  body="$(curl -sf -m 8 "${PROD_API_BASE}/health" 2>/dev/null)" || { echo "UNREACHABLE"; return; }
  [ -z "$body" ] && { echo "UNREACHABLE"; return; }
  # Anchor to the turnstile OBJECT (r3 minor: an unanchored grep would
  # false-match other flags' "enabled":true — e.g. sms.enabled once SMS turns
  # on — and report Turnstile ARMED when it is not). Take everything after
  # "turnstile": and cut at the first }, boundary → exactly the object value.
  case "$body" in
    *'"turnstile":'*)
      segment="${body#*'"turnstile":'}"
      segment="${segment%%},*}"
      ;;
    *) segment="" ;;
  esac
  if [ -z "$segment" ]; then
    echo "DISABLED siteKey=ABSENT"
    return
  fi
  local en site
  printf '%s' "$segment" | grep -q '"enabled":true' && en="ENABLED" || en="DISABLED"
  # -E: BRE treats + literally — the plain-grep form could NEVER match a real
  # site key and reported a false ABSENT (r2 IMPORTANT; Opus verified against
  # live prod: the key IS present, the check was the bug).
  if printf '%s' "$segment" | grep -qE '"siteKey":"[^"]+"'; then site="siteKey=PRESENT"; else site="siteKey=ABSENT"; fi
  echo "$en $site"
}

# Redis trio state (PR #335: prod-like boots FAIL without a real redis store).
# REDIS_PASSWORD may legitimately be EMPTY (network-internal redis) — shown, not judged.
redis_state() { # $1=file
  local f="$1" out="" s k
  for k in REDIS_HOST REDIS_PORT REDIS_PASSWORD; do
    s="$(masked_state "$f" "$k")"
    out="$out $k=$s"
  done
  echo "${out# }"
}

row() { printf "%-38s %-22s %s\n" "$1" "$2" "$3"; }

echo "== KoraLink launch-readiness (owner sittings) — $(date -u '+%Y-%m-%d %H:%MZ') =="
echo "(values never printed — presence/shape only; prod rows read the public /health)"
echo
echo "-- Production live posture (public /health: $PROD_API_BASE/health) --"
row "Turnstile (PROD, live)" "$(prod_turnstile_state)" "O7: enabled+siteKey = captcha ARMED in production"
echo
echo "-- Payments (O3; staging .env shows sandbox posture) --"
row "WALLET_TOPUP_ENABLED (api)" "$(bool_state "$repo/apps/api/.env" WALLET_TOPUP_ENABLED)" "flag-on flip = owner go-live order"
row "WALLET_WEBHOOK_ENABLED (api)" "$(bool_state "$repo/apps/api/.env" WALLET_WEBHOOK_ENABLED)" "flag-on flip = owner go-live order (flag FIRST, then URL)"
row "MOYASAR_WEBHOOK_SECRET (api)" "$(masked_state "$repo/apps/api/.env" MOYASAR_WEBHOOK_SECRET)" "consumer-assigned shared secret"
row "MOYASAR_SECRET_KEY (canonical)" "$(masked_state "$repo/apps/api/.env" MOYASAR_SECRET_KEY)" "live pair pastes here post-go-live (dashboard regen)"
row "MOYASAR_SECRET_KEY_TEST (sandbox)" "$(masked_state "$repo/apps/api/.env" MOYASAR_SECRET_KEY_TEST)" "sandbox keys paste (O3)"
row "MOYASAR_LIVE_ALLOWED (api)" "$(bool_state "$repo/apps/api/.env" MOYASAR_LIVE_ALLOWED)" "sk_live_ boot-guard opt-in (D-20261127-02) — stays false until go-live"
echo
echo "-- Captcha (O7) --"
row "TURNSTILE_SECRET_KEY (api)" "$(masked_state "$repo/apps/api/.env" TURNSTILE_SECRET_KEY)" "real secret from Cloudflare dashboard (dummy secret = boot refusal in prod)"
row "TURNSTILE_SITE_KEY (api)" "$(masked_state "$repo/apps/api/.env" TURNSTILE_SITE_KEY)" "PWA receives it via /health (no NEXT_PUBLIC_ name in code)"
echo
echo "-- Redis trio in the STAGING api .env (production gate = release-preflight on the REAL prod env) --"
# r6 label clarity: this row reads the LOCAL staging file, NOT the production
# Coolify env. The production gate is `release-preflight.sh --env-file
# <production-api.env>` (promote-flow precondition); this row is context only.
row "REDIS_HOST/PORT/PASSWORD (staging api)" "$(redis_state "$repo/apps/api/.env")" "staging posture; PROD gate = scripts/release-preflight.sh on the prod env (PASSWORD must be SET in prod)"
echo
echo "-- Push (O5) --"
row "VAPID keys (api, web-push)" "$(masked_state "$repo/apps/api/.env" VAPID_PUBLIC_KEY)/$(masked_state "$repo/apps/api/.env" VAPID_PRIVATE_KEY)" "O5 device test pending"
echo
echo "-- Analytics (launch posture = EMPTY per D-20261124-03) --"
row "POSTHOG key (pwa build arg)" "$(masked_state "$repo/apps/player-pwa/.env.local" NEXT_PUBLIC_POSTHOG_KEY)" "launch posture = EMPTY (staging SET is dev-only)"
echo
echo "-- Offsite backup (NEW-10; launch condition 5) --"
row "GH_BACKUP_REPO (offsite.env)" "$(masked_state "$offsite_env" GH_BACKUP_REPO)" "owner repo + age-key escrow; file: $offsite_env (override: OFFSITE_ENV_FILE)"
echo
echo "-- Condition 4: legal (O6 lawyer — the multi-day pole) --"
row "lawyer package on disk" "$( [ -d "$repo/docs/legal/lawyer-package" ] && echo "PRESENT ($(ls "$repo/docs/legal/lawyer-package" | wc -l) files)" || echo MISSING )" "docs/legal/lawyer-package/ (PR #325)"
row "lawyer engaged" "OWNER-ONLY" "nothing on record; 4-15 business days"
echo
echo "-- Staging posture (context) --"
row "COOKIE_SECURE (api)" "$(bool_state "$repo/apps/api/.env" COOKIE_SECURE)" "D-20261113-08 applied"
row "SWAGGER_ENABLED (api)" "$(bool_state "$repo/apps/api/.env" SWAGGER_ENABLED)" "off on staging"
row "DEV_LOGIN_ENABLED / ADMIN flag" "$(bool_state "$repo/apps/api/.env" DEV_LOGIN_ENABLED)/$(bool_state "$repo/apps/api/.env" DEV_LOGIN_ADMIN_ENABLED)" "staging-only; admin mints need explicit opt-in"

echo
newest_dump=$(ls -t /home/ubuntu/backups/koralink-prod/*.sql.gz 2>/dev/null | head -1)
if [ -n "$newest_dump" ]; then
  age_h=$(( ( $(date +%s) - $(stat -c %Y "$newest_dump") ) / 3600 ))
  echo "prod backup: newest dump ${age_h}h old ($(basename "$newest_dump" | sed 's/koralink-prod-//; s/\.sql\.gz//'))"
else
  echo "prod backup: NO dump found in /home/ubuntu/backups/koralink-prod (watchdog §4b alarms)"
fi

exit 0
