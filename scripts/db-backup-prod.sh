#!/usr/bin/env bash
# KoraLink PROD nightly backup (board P1-18, owner go 2026-11-03).
#
# 2026-11-29 (post-cutover repo truth, kanban t_506240cb Card 2): production has
# run on the VPS in Coolify since 2026-11-16 (koralink-prod-pg, project `koralink`).
# The VPS target is now the DEFAULT: the dump runs INSIDE the prod database
# container via `docker exec` — the database is on the `coolify` Docker network
# only and is not reachable by URI from the host or from momentum-db, so the old
# URI path cannot reach it. NO credentials are used on the VPS path (peer auth
# inside the container); the container id is configurable through an env file.
#
# TARGET_MODE=vps (default)   — dump via docker exec in the Coolify prod container.
# TARGET_MODE=legacy-neon     — pre-cutover path: dump prod Neon (ep-rapid-mud) via
#   a PG17 pg_dump client inside the momentum-db container (pg_dump major version
#   must be >= server major). URI comes from
#   /home/ubuntu/.hermes/profiles/koralink/prod-db-uri.env (0600) and is passed to
#   the container via env — never in argv or logs. Keep for rollback archaeology:
#   Neon is quota-dead and NOT production anymore (retirement = approval A8).
#
# Scheduled by systemd user timer: koralink-backup-prod.timer (03:20 UTC daily).
# NOTE 2026-11-29: until this script reaches the staging checkout, the timer is
# re-pointed at an equivalent VPS-side script through the systemd drop-in
# ~/.config/systemd/user/koralink-prod... — removing the drop-in restores this
# repo script as the unit's ExecStart. Same folder + file pattern either way, so
# the watchdog (§4b), db-offsite-push.sh and a2-preflight.sh keep working.
#
# D-20261121-06 (run #221): ATOMIC writes. The dump lands at $OUT.tmp and is
# promoted to $OUT with mv ONLY after the gzip -t / size / table-count checks
# pass; an EXIT trap removes the tmp on every failure path. Rationale
# (2026-11-21): a Neon-quota failure left a 20-byte koralink-prod-20261121-*.sql.gz
# in the backup dir — a corrupted newest-file that a cutover restore could pick.
set -euo pipefail

ENV_FILE="/home/ubuntu/.hermes/profiles/koralink/prod-db-uri.env"   # legacy-neon only
BACKUP_DIR="/home/ubuntu/backups/koralink-prod"
RETENTION_DAYS=30
STAMP="$(date -u +%Y%m%d-%H%M%S)"
OUT="$BACKUP_DIR/koralink-prod-$STAMP.sql.gz"
TMP="$OUT.tmp"

# --- VPS target (default since the 2026-11-16 Coolify cutover) ---------------
# Coolify names database containers by uuid; never hardcode a name derived from
# "koralink-prod" (docker ps finds nothing). Resolve by the Coolify resource
# label, or let an env file override (create /home/ubuntu/.config/koralink/
# db-backup-prod.env with PG_CONTAINER=<id> — NO credentials go in it).
TARGET_MODE="${TARGET_MODE:-vps}"
PG_USER="${PG_USER:-koralink}"
PG_DB="${PG_DB:-koralink}"
VPS_ENV_FILE="${VPS_ENV_FILE:-/home/ubuntu/.config/koralink/db-backup-prod.env}"

cleanup() { rm -f "$TMP"; }
trap cleanup EXIT

if [ "$TARGET_MODE" = "vps" ]; then
  PG_CONTAINER="${PG_CONTAINER:-}"
  if [ -r "$VPS_ENV_FILE" ]; then
    # shellcheck disable=SC1090
    . "$VPS_ENV_FILE"
  fi
  if [ -z "${PG_CONTAINER:-}" ]; then
    PG_CONTAINER="$(docker ps --filter 'label=coolify.type=database' \
      --filter 'label=coolify.resourceName=koralink-prod-pg' \
      --format '{{.ID}}' | head -1)"
  fi
  [ -n "$PG_CONTAINER" ] || { echo "BACKUP FAIL: Coolify prod database container (koralink-prod-pg) not found — is Coolify's DB up?" >&2; exit 1; }
  docker inspect -f '{{.State.Running}}' "$PG_CONTAINER" 2>/dev/null | grep -q true \
    || { echo "BACKUP FAIL: container $PG_CONTAINER (koralink-prod-pg) is not running" >&2; exit 1; }
else
  CLIENT_CONTAINER="momentum-db"
  [ -r "$ENV_FILE" ] || { echo "BACKUP FAIL: cannot read $ENV_FILE" >&2; exit 1; }
  # shellcheck disable=SC1090
  . "$ENV_FILE" 2>/dev/null || true
  # Fallback: literal KEY=VALUE parse (immune to shell-special chars in the URI).
  [ -n "${MIGRATE_DATABASE_URL:-}" ] || MIGRATE_DATABASE_URL=$(python3 -c "
import sys
for line in open('$ENV_FILE'):
    k, eq, v = line.strip().partition('=')
    if k == 'MIGRATE_DATABASE_URL' and eq:
        print(v.strip().strip('\\\\\"').strip(\"'\")); break
")
  [ -n "${MIGRATE_DATABASE_URL:-}" ] || { echo "BACKUP FAIL: MIGRATE_DATABASE_URL empty" >&2; exit 1; }
fi

mkdir -p "$BACKUP_DIR"
chmod 700 "$BACKUP_DIR"

# Dump, compress on the host stream — written to the TMP name; the final name
# appears only after ALL checks pass.
if [ "$TARGET_MODE" = "vps" ]; then
  docker exec "$PG_CONTAINER" pg_dump --no-owner --no-privileges --encoding=UTF8 \
    -U "$PG_USER" -d "$PG_DB" | gzip > "$TMP"
else
  docker exec -e PGURL="$MIGRATE_DATABASE_URL" "$CLIENT_CONTAINER" \
    sh -c 'pg_dump --no-owner --no-privileges --encoding=UTF8 -d "$PGURL"' | gzip > "$TMP"
fi
chmod 600 "$TMP"

# Integrity: gzip decodes cleanly, non-trivial size, contains schema DDL.
# Size floor 4096: real prod dumps run ~12 KB gzipped (a2-preflight.sh:73-77; the
# preserved 2026-11-20 dump is 12,087 bytes). The old 10000-byte floor false-FAILed a
# healthy SMALL prod DB as "suspiciously small" (Life-OS worker D-20261129-02); 4 KB
# still catches the corrupt/truncated class (0-100 bytes). Pinned by
# apps/api/src/database/db-backup-floor.spec.ts.
gzip -t "$TMP"
SIZE=$(stat -c%s "$TMP")
if [ "$SIZE" -lt 4096 ]; then
  echo "BACKUP FAIL: dump suspiciously small ($SIZE bytes) — tmp discarded, final name untouched" >&2
  exit 1
fi
TABLES=$(zgrep -c '^CREATE TABLE' "$TMP" || true)
if [ "${TABLES:-0}" -lt 20 ]; then
  echo "BACKUP FAIL: only $TABLES CREATE TABLE statements — dump looks truncated; tmp discarded" >&2
  exit 1
fi

# Promote: the only place the final name is ever created.
mv "$TMP" "$OUT"
chmod 600 "$OUT"

# Retention: delete local prod dumps older than N days.
find "$BACKUP_DIR" -name 'koralink-prod-*.sql.gz' -mtime +$RETENTION_DAYS -delete

echo "BACKUP OK: $OUT ($SIZE bytes, $TABLES tables, retention ${RETENTION_DAYS}d)"
