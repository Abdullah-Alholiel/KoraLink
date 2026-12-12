#!/usr/bin/env bash
# Watchdog §4c-bis helper: UPLOADS-offsite freshness (D-20261206-02, run #258).
# Red: no successful uploads-offsite push ever, or newest success >48h old.
# Amber: newest success >26h old (pipeline ran but offsite push lagging).
# State file: /home/ubuntu/backups/koralink-uploads/.offsite/last-success
# (written by uploads-offsite-push.sh only after remote verification).
# Same thresholds + output contract as offsite-freshness.sh (the DB offsite).
set -u
UPLOADS_STATE_DIR="${UPLOADS_OFFSITE_STATE_DIR:-/home/ubuntu/backups/koralink-uploads/.offsite}"
STATE="$UPLOADS_STATE_DIR/last-success"

if [ ! -f "$STATE" ]; then
  echo "UPLOADS OFFSITE RED: no successful uploads-offsite push recorded (state file missing)"
  exit 0
fi
LAST=$(cat "$STATE" 2>/dev/null)
[ -n "$LAST" ] || { echo "UPLOADS OFFSITE RED: empty uploads-offsite state"; exit 0; }
LAST_TS=$(date -u -d "$LAST" +%s 2>/dev/null) || { echo "UPLOADS OFFSITE RED: unparseable state '$LAST'"; exit 0; }
AGE_S=$(( $(date -u +%s) - LAST_TS ))
if [ "$AGE_S" -ge 172800 ]; then
  echo "UPLOADS OFFSITE RED: last successful uploads-offsite push $((AGE_S/3600))h ago (>48h)"
elif [ "$AGE_S" -ge 93600 ]; then
  echo "UPLOADS OFFSITE AMBER: last successful uploads-offsite push $((AGE_S/3600))h ago (>26h)"
fi
exit 0
