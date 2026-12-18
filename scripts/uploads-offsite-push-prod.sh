#!/usr/bin/env bash
# KoraLink PRODUCTION uploads offsite backup (D-20261207-03, owner default
# "add prod storage + backup before the first venue", executed 2026-12-18
# under the owner's delegated-session authorization).
#
# Production media lives in the Coolify-managed SeaweedFS service
# (`koralink-prod-storage`), reachable only on the Coolify docker network —
# no host port. This wrapper:
#   1. finds the RUNNING prod API container (Coolify app uuid prefix) and reads
#      its S3_* settings straight from `docker inspect` (no copy of the prod
#      credentials is kept on disk — only a 0600 temp file for the duration of
#      the run, removed by the trap);
#   2. rewrites the docker-DNS endpoint host to the storage container's current
#      IP so the host-side boto3 client can reach it;
#   3. runs scripts/uploads-offsite-push.sh with UPLOADS_OFFSITE_LABEL=prod
#      (remote dir uploads-prod/…, archive koralink-uploads-prod-<stamp>) and a
#      separate state dir, so it never shares a lock, cache or path with the
#      staging backup.
#
# Restore check B (canary PUT/GET/DELETE) is OFF by default here: it would
# write into the production venues bucket. Override with
# UPLOADS_OFFSITE_RESTORE_TEST=1 only in an owner-approved window. The
# restore proof for prod is the offsite pull+decrypt+manifest check
# documented in docs/ops/prod-uploads-storage.md.
#
# Env overrides:
#   KORALINK_PROD_API_UUID   Coolify app uuid of the prod API (default below)
#   UPLOADS_OFFSITE_STATE_DIR  default /home/ubuntu/backups/koralink-uploads-prod/.offsite
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
API_UUID="${KORALINK_PROD_API_UUID:-8twxxdh6yppcxvriafmixnyr}"

fail() { echo "UPLOADS OFFSITE (prod) FAIL: $*" >&2; exit 1; }
log() { echo "[uploads-offsite-prod] $*"; }

command -v docker >/dev/null || fail "docker not on PATH"

API_CTR="$(docker ps --filter "name=^${API_UUID}-" --filter status=running \
  --format '{{.CreatedAt}}\t{{.Names}}' | sort -r | head -1 | cut -f2)"
[ -n "$API_CTR" ] || fail "no running prod API container (name prefix ${API_UUID}-)"

# RAM-backed (never hits disk; gone on reboot) + sweep leftovers from a run
# that was SIGKILLed before its EXIT trap fired (PR-Agent r2 #402).
TMPBASE=/dev/shm
{ [ -d "$TMPBASE" ] && [ -w "$TMPBASE" ]; } || fail "/dev/shm not writable — refusing to write prod S3 keys to a disk-backed temp file"
find "$TMPBASE" -maxdepth 1 -name 'koralink-uploads-prod-env.*' -user "$(id -u)" -mmin +120 -delete 2>/dev/null || true
TMPENV="$(mktemp "$TMPBASE/koralink-uploads-prod-env.XXXXXX")"
trap 'rm -f "$TMPENV"' EXIT
chmod 600 "$TMPENV"

docker inspect "$API_CTR" --format '{{range .Config.Env}}{{println .}}{{end}}' \
  | grep -E '^S3_(ENDPOINT|BUCKET_VENUES|BUCKET_AVATARS|ACCESS_KEY|SECRET_KEY|REGION)=' > "$TMPENV" \
  || fail "prod API container carries no S3_* settings"
for K in S3_ENDPOINT S3_BUCKET_VENUES S3_BUCKET_AVATARS S3_ACCESS_KEY S3_SECRET_KEY; do
  grep -qE "^${K}=.+" "$TMPENV" || fail "prod API container: ${K} missing or empty"
done

ENDPOINT="$(grep -m1 '^S3_ENDPOINT=' "$TMPENV" | cut -d= -f2-)"
[ -n "$ENDPOINT" ] || fail "S3_ENDPOINT empty on the prod API"
# http://<host>:<port>  ->  host part
EP_HOST="$(printf '%s' "$ENDPOINT" | sed -E 's#^[a-z]+://([^:/]+).*#\1#')"
EP_PORT="$(printf '%s' "$ENDPOINT" | sed -E -n 's#^[a-z]+://[^:/]+:([0-9]+).*#\1#p')"
EP_PORT="${EP_PORT:-8333}"
case "$EP_HOST" in
  *[!a-zA-Z0-9._-]*|'') fail "unexpected S3_ENDPOINT host shape" ;;
esac

# The API reaches storage over the Coolify network: pick the storage
# container's IP on a network it SHARES with the API container.
API_NETS="$(docker inspect "$API_CTR" --format '{{range $k,$v := .NetworkSettings.Networks}}{{$k}} {{end}}')"
STORE_IP=""
for NET in $API_NETS; do
  IP="$(docker inspect "$EP_HOST" --format "{{with index .NetworkSettings.Networks \"$NET\"}}{{.IPAddress}}{{end}}" 2>/dev/null || true)"
  if [ -n "$IP" ]; then STORE_IP="$IP"; break; fi
done
[ -n "$STORE_IP" ] || fail "storage container '$EP_HOST' not found on the API's networks ($API_NETS)"

# Swap ONLY the host part; scheme, port and any path are preserved.
sed -i -E "s#^(S3_ENDPOINT=[a-z]+://)${EP_HOST//./\\.}(:|/|\$)#\1${STORE_IP}\2#" "$TMPENV"
grep -q "^S3_ENDPOINT=[a-z]*://${STORE_IP//./\\.}" "$TMPENV" || fail "S3_ENDPOINT host rewrite did not apply"
log "prod API ${API_CTR}; storage ${EP_HOST} -> ${STORE_IP}:${EP_PORT}"

UPLOADS_S3_ENV_FILE="$TMPENV" \
UPLOADS_OFFSITE_LABEL=prod \
UPLOADS_OFFSITE_STATE_DIR="${UPLOADS_OFFSITE_STATE_DIR:-/home/ubuntu/backups/koralink-uploads-prod/.offsite}" \
UPLOADS_OFFSITE_RESTORE_TEST="${UPLOADS_OFFSITE_RESTORE_TEST:-0}" \
  bash "$SCRIPT_DIR/uploads-offsite-push.sh"
