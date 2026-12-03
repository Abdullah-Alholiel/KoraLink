#!/usr/bin/env bash
# scripts/launch-sitting-check.sh — read-only launch-readiness report (P1-45-adjacent;
# Life-OS worker request D-20261202-02, run #249).
#
# Prints, WITHOUT secrets, which launch conditions wait on which owner step:
# flag presence/emptiness only (lengths, never values). Read-only: no writes,
# no restarts, no network calls. Exit 0 always (report tool, not a gate).
#
# Owner steps referenced: O3 (Moyasar dashboard), O5 (push device test),
# O6 (lawyer), O7 (Turnstile arm + A6 public go), NEW-10 (offsite repo + age-key escrow).
set -u

repo="${KORALINK_REPO:-/home/ubuntu/projects/koralink}"

masked_state() { # $1=file $2=key → EMPTY | PLACEHOLDER | SET | ABSENT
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

row() { printf "%-34s %-12s %s\n" "$1" "$2" "$3"; }

echo "== KoraLink launch-readiness (owner sittings) — $(date -u '+%Y-%m-%d %H:%MZ') =="
echo "(values never printed — presence/shape only)"
echo

echo "-- Condition 3: Moyasar payments (O3 dashboard: keys + webhook URL + flag-on) --"
row "WALLET_WEBHOOK_ENABLED (api)" "$(bool_state "$repo/apps/api/.env" WALLET_WEBHOOK_ENABLED)" "flag-on flip = owner go-live order (flag FIRST, then URL)"
row "MOYASAR_WEBHOOK_SECRET (api)" "$(masked_state "$repo/apps/api/.env" MOYASAR_WEBHOOK_SECRET)" "consumer-assigned shared secret"
row "MOYASAR_SECRET_KEY_TEST (api)" "$(masked_state "$repo/apps/api/.env" MOYASAR_SECRET_KEY_TEST)" "sandbox keys paste (O3)"
row "MOYASAR_SECRET_KEY_LIVE (api)" "$(masked_state "$repo/apps/api/.env" MOYASAR_SECRET_KEY_LIVE)" "live pair = post-go-live (dashboard regen)"
row "TURNSTILE_SECRET_KEY (api)" "$(masked_state "$repo/apps/api/.env" TURNSTILE_SECRET_KEY)" "O7 arm (F1 built flag-off)"
row "NEXT_PUBLIC_TURNSTILE_SITE_KEY (pwa)" "$(masked_state "$repo/apps/player-pwa/.env.local" NEXT_PUBLIC_TURNSTILE_SITE_KEY)" "O7 arm (bake = redeploy)"
echo

echo "-- Condition 5: comms + backup chain --"
row "VAPID keys (api, web-push)" "$(masked_state "$repo/apps/api/.env" VAPID_PUBLIC_KEY)/$(masked_state "$repo/apps/api/.env" VAPID_PRIVATE_KEY)" "O5 device test pending"
row "POSTHOG key (pwa build arg)" "$(masked_state "$repo/apps/player-pwa/.env.local" NEXT_PUBLIC_POSTHOG_KEY)" "launch posture = EMPTY per D-20261124-03 (staging SET is dev-only)"
row "GH_BACKUP_REPO (deploy-tokens)" "$(masked_state "$repo/.deploy-tokens" GH_BACKUP_REPO)" "NEW-10: owner repo + age-key escrow; factory flips + verifies"
newest_dump=$(ls -t /home/ubuntu/backups/koralink-prod/*.sql.gz 2>/dev/null | head -1)
if [ -n "$newest_dump" ]; then
  age_h=$(( ( $(date +%s) - $(stat -c %Y "$newest_dump") ) / 3600 ))
  row "nightly prod dump" "OK (${age_h}h old)" "$(basename "$newest_dump") · timer 03:20 UTC LIVE"
else
  row "nightly prod dump" "MISSING" "koralink-backup-prod.timer — investigate"
fi
echo

echo "-- Condition 4: legal (O6 lawyer — the multi-day pole) --"
row "lawyer package on disk" "$( [ -d "$repo/docs/legal/lawyer-package" ] && echo "PRESENT ($(ls "$repo/docs/legal/lawyer-package" | wc -l) files)" || echo MISSING )" "docs/legal/lawyer-package/ (PR #325)"
row "lawyer engaged" "OWNER-ONLY" "nothing on record; 4-15 business days"
echo

echo "-- Posture (already decided — no sitting needed) --"
row "COOKIE_SECURE (api)" "$(bool_state "$repo/apps/api/.env" COOKIE_SECURE)" "D-20261113-08 applied"
row "SWAGGER_ENABLED (api)" "$(bool_state "$repo/apps/api/.env" SWAGGER_ENABLED)" "off on staging"
row "DEV_LOGIN_ENABLED / ADMIN flag" "$(bool_state "$repo/apps/api/.env" DEV_LOGIN_ENABLED)/$(bool_state "$repo/apps/api/.env" DEV_LOGIN_ADMIN_ENABLED)" "staging-only; admin mints need explicit opt-in"
echo
echo "Legend: SET=present · EMPTY=not yet · PLACEHOLDER=waiting owner artifact · ABSENT/FILE-MISSING=check manually"
exit 0
