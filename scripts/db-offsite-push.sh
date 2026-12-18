#!/usr/bin/env bash
# KoraLink PROD offsite encrypted backup (board F9 / launch condition 5;
# D-20261124-01, target decided D-20261113-15: private GitHub repo).
#
# Pipeline (verify-then-push):
#   1. encrypt newest local prod dump with `age` (X25519 recipient key;
#      private key NEVER leaves the VPS)
#   2. restore check A — decrypt its own ciphertext, byte-compare with the
#      source dump (proves keypair + ciphertext)
#   3. restore check B — canary-restore the decrypted dump into a throwaway
#      DB inside koralink-postgres, assert the schema surfaced, drop it
#      (the drop lives in cleanup() so even a mid-restore kill cannot leave
#      plaintext prod data behind)
#   4. push ciphertext to the private GitHub backup repo via
#      `gh api --input` (JSON body in a FILE — a base64 argv would hit the
#      ~128 KiB single-argument limit on real dumps). The body's `content`
#      is base64-encoded OUTSIDE jq (`base64 -w0`): age output is binary,
#      and jq --rawfile would read it as UTF-8 text and corrupt it (the
#      2026-11-29 bug). Then re-fetch the RAW blob (Accept:
#      application/vnd.github.raw — the Contents JSON .content field is
#      empty for files >1MB) and decrypt-verify the REMOTE copy.
#      If an existing remote blob fails that verification, it is OVERWRITTEN
#      once (PUT carrying the stale remote sha) and re-verified — recovery
#      for the corrupt 2026-11-29 first push — failing loud only if the
#      second verification also fails.
#   5. mark the dump pushed (digest + last-success state for watchdog §8b)
#
# No data leaves the VPS except ciphertext. Local dumps are never modified.
#
# Keys / env (agent-managed, 0600):
#   /home/ubuntu/.config/koralink/koralink-offsite.key   age private key
#   /home/ubuntu/.config/koralink/koralink-offsite.pub   age recipient
#   /home/ubuntu/.config/koralink/offsite.env            GH_BACKUP_REPO=owner/repo
#
# Failure policy: any stage failure exits non-zero with a loud OFFSITE FAIL
# marker; earlier stages' artifacts are tmp-only and cleaned by the trap.
# Idempotent per dump: the digest file marks what was already pushed.
# Concurrency: flock on $STATE_DIR/.lock — a second overlapping run exits 0.
# Schedule: koralink-offsite.timer (DISABLED until the owner creates the
# backup repo; enable = the OWNER-QUEUE NEW-10 close step).
set -euo pipefail
umask 077

BACKUP_DIR="/home/ubuntu/backups/koralink-prod"
AGE_BIN="/home/ubuntu/.local/bin/age"
KEY_FILE="/home/ubuntu/.config/koralink/koralink-offsite.key"
PUB_FILE="/home/ubuntu/.config/koralink/koralink-offsite.pub"
# Testability seams (defaults are the real production paths — unchanged):
# OFFSITE_ENV_FILE / OFFSITE_STATE_DIR / OFFSITE_BACKUP_DIR let an
# end-to-end test run against a scratch backup repo, scratch state dir and
# scratch dump dir WITHOUT touching any owner-managed file under
# ~/.config/koralink, the real .offsite state (a scratch-run digest mark
# would make the REAL push SKIP its dump) or the real dumps.
ENV_FILE="${OFFSITE_ENV_FILE:-/home/ubuntu/.config/koralink/offsite.env}"
STATE_DIR="${OFFSITE_STATE_DIR:-/home/ubuntu/backups/koralink-prod/.offsite}"
BACKUP_DIR="${OFFSITE_BACKUP_DIR:-/home/ubuntu/backups/koralink-prod}"
DB_CONTAINER="koralink-postgres"
FINAL_DB="offsite_restore_check"
MAX_CIPHER_BYTES=$((95 * 1024 * 1024))   # GitHub hard-rejects blobs >100MB
STAMP="$(date -u +%Y%m%d-%H%M%S)"
WORK="$(mktemp -d /tmp/koralink-offsite.XXXXXX)"

cleanup() {
  # Drop the canary DB on EVERY exit path — a kill mid-restore must not
  # leave plaintext prod data in a stray database.
  docker exec "$DB_CONTAINER" psql -U koralink -d postgres \
    -c "DROP DATABASE IF EXISTS $FINAL_DB" >/dev/null 2>&1 || true
  rm -rf "$WORK"
}
trap cleanup EXIT

log() { echo "[offsite] $*"; }
fail() { echo "OFFSITE FAIL: $*" >&2; exit 1; }
# fail-shard: same loudness as fail(), distinct tag for shard-config errors.
fail-shard() { echo "OFFSITE FAIL (shard config): $*" >&2; exit 1; }

# --- single-flight lock ----------------------------------------------------
mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/.lock"
flock -n 9 || { log "SKIP: another offsite run holds the lock"; exit 0; }

# --- prerequisites ---------------------------------------------------------
[ -x "$AGE_BIN" ] || fail "age binary missing at $AGE_BIN"
[ -r "$KEY_FILE" ] || fail "age private key missing ($KEY_FILE)"
[ -r "$PUB_FILE" ] || fail "age recipient missing ($PUB_FILE)"
[ -r "$ENV_FILE" ] || fail "offsite.env missing ($ENV_FILE) — GH_BACKUP_REPO not configured (owner step)"
# shellcheck disable=SC1090
. "$ENV_FILE"
[ -n "${GH_BACKUP_REPO:-}" ] || fail "GH_BACKUP_REPO empty in $ENV_FILE (owner step: create the private backup repo)"
# D-20261201-02 (run #247): the placeholder VALUE is a documented owner step,
# but fail LOUD here instead of silently pushing to a junk repo path.
case "${GH_BACKUP_REPO}" in
  OWNER-STEP-PENDING*) fail "GH_BACKUP_REPO still holds the OWNER-STEP-PENDING placeholder (owner step: create the private backup repo and set owner/repo in $ENV_FILE)" ;;
esac

RECIPIENT="$(tr -d '[:space:]' < "$PUB_FILE")"
case "$RECIPIENT" in age1*) ;; *) fail "recipient file does not contain an age1... public key" ;; esac

command -v gh >/dev/null || fail "gh CLI not on PATH"
NEWEST="$(ls -1t "$BACKUP_DIR"/koralink-prod-*.sql.gz 2>/dev/null | head -1 || true)"
[ -n "$NEWEST" ] && [ -s "$NEWEST" ] || fail "no prod dump found in $BACKUP_DIR"
# A dump still being written would canary-fail confusingly — require 5min age.

# P2-452 (run #268): ENCRYPT-THEN-SPLIT — see scripts/uploads-offsite-push.sh
# for the full rationale. The WHOLE ciphertext is produced and verified first
# (checks 1-3 unchanged), then split into byte-range parts pushed as
# `<path>.part-NNN-of-MMM` and remote-verified RAW per part. Restore:
#   cat koralink-prod-<date>.sql.gz.age.part-* \   # zero-padded = glob order
#     | age -d -i /home/ubuntu/.config/koralink/koralink-offsite.key \
#     > koralink-prod-<date>.sql.gz
PART_BYTES="${OFFSITE_PART_BYTES:-$((64 * 1024 * 1024))}"
case "$PART_BYTES" in ''|*[!0-9]*) fail-shard "OFFSITE_PART_BYTES must be a positive integer (got '$PART_BYTES')" ;; esac
[ "$PART_BYTES" -ge 4096 ] || fail-shard "OFFSITE_PART_BYTES must be >= 4096 (got $PART_BYTES)"
# r5 MINOR (PR #373): an override ABOVE the single-blob ceiling would make
# every part PUT fail at runtime — recreating the exact failure this sharding
# removes. Cap the override at the legacy ceiling.
[ "$PART_BYTES" -le "$MAX_CIPHER_BYTES" ] || fail-shard "OFFSITE_PART_BYTES must be <= $MAX_CIPHER_BYTES (got $PART_BYTES) — a part larger than the GitHub blob limit cannot push"
DUMP_MTIME=$(stat -c %Y "$NEWEST")
[ $(( $(date +%s) - DUMP_MTIME )) -ge 300 ] || fail "newest dump modified <5min ago (still being written?) — run later"

BASE="$(basename "$NEWEST")"
DIGEST_FILE="$STATE_DIR/$BASE.sha256"
LOCAL_SHA="$(sha256sum "$NEWEST" | cut -d' ' -f1)"

if [ -f "$DIGEST_FILE" ] && [ "$(cut -d' ' -f1 "$DIGEST_FILE")" = "$LOCAL_SHA" ]; then
  log "SKIP: $BASE already pushed (digest match)"
  exit 0
fi

ENC="$WORK/$BASE.age"
ENC_TMP="$WORK/$BASE.age.tmp"
DEC="$WORK/$BASE.dec.sql.gz"

# --- 1) encrypt (atomic: tmp → mv) ----------------------------------------
# Per-dump ciphertext cache (P2-452): age is NON-deterministic — re-encrypting
# the same dump yields different bytes, which would make a mid-push retry
# overwrite every already-pushed part and leave a mixed-ciphertext remote
# during the retry window. The cache pins ONE ciphertext per dump digest: a
# retry reuses it (byte-identical parts → the per-part SKIP path works), and
# the cache is only trusted after proving it decrypts to THIS dump.
CACHED_ENC="$STATE_DIR/$BASE.age"
if [ -s "$CACHED_ENC" ]; then
  if "$AGE_BIN" -d -i "$KEY_FILE" "$CACHED_ENC" 2>/dev/null \
    | sha256sum | cut -d' ' -f1 | grep -q "$LOCAL_SHA"; then
    cp "$CACHED_ENC" "$ENC"
    log "REUSING cached ciphertext for $BASE (decrypts to the source dump)"
  else
    log "cached ciphertext does not match this dump — re-encrypting"
    rm -f "$CACHED_ENC"
  fi
fi
if [ ! -s "$ENC" ]; then
  "$AGE_BIN" -r "$RECIPIENT" -o "$ENC_TMP" "$NEWEST"
  [ -s "$ENC_TMP" ] || fail "encryption produced empty output"
  mv "$ENC_TMP" "$ENC"
fi
ENC_SIZE=$(stat -c%s "$ENC")
log "ENCRYPTED $BASE ($(du -h "$ENC" | cut -f1) ciphertext, age X25519)"

# --- 1b) split the ciphertext into byte-range parts (P2-452, run #268) ----
# Local reassembly proof BEFORE any push: cat parts in order must equal the
# ciphertext byte-for-byte (restore path proven with the exact pushed bytes).
# Round-trip + canary checks 2-3 still run on the WHOLE ciphertext.
split -b "$PART_BYTES" -d -a 3 "$ENC" "$ENC.part-"
PARTS=( "$ENC.part-"* )
[ "${#PARTS[@]}" -ge 1 ] || fail-shard "split produced no parts"
[ "${#PARTS[@]}" -le 999 ] || fail-shard "ciphertext needs ${#PARTS[@]} parts (split -a 3 caps at 999) — not shardable, redesign needed"
N_PARTS="${#PARTS[@]}"
# Streaming proof (r7 MINOR, PR #373): pipe the parts straight into
# cmp — never materializes a second ciphertext copy (a large archive
# would transiently need ~2x its size on the backup host).
cat "${PARTS[@]}" | cmp - "$ENC" \
  || fail-shard "local reassembly proof FAILED — parts do not rebuild the ciphertext"
log "SHARDED: $N_PARTS part(s) x $PART_BYTES bytes (reassembly proof OK)"
if [ "$ENC_SIZE" -gt "$MAX_CIPHER_BYTES" ]; then
  log "SHARD NOTE: ciphertext $ENC_SIZE bytes exceeds the $MAX_CIPHER_BYTES single-blob ceiling — sharded layout keeps every push under GitHub's 100MB blob limit (P2-452)"
fi

# --- 2) restore check A: decrypt-own-ciphertext round-trip -----------------
"$AGE_BIN" -d -i "$KEY_FILE" -o "$DEC" "$ENC" || fail "decrypt FAILED — keypair/ciphertext mismatch"
DEC_SHA="$(sha256sum "$DEC" | cut -d' ' -f1)"
[ "$DEC_SHA" = "$LOCAL_SHA" ] || fail "round-trip mismatch: local $LOCAL_SHA vs decrypted $DEC_SHA"
log "ROUNDTRIP OK: decrypted ciphertext byte-identical to source dump"
# persist the ciphertext cache only after the round-trip proof (atomic tmp+mv)
cp "$ENC" "$ENC.cache.tmp" && mv "$ENC.cache.tmp" "$CACHED_ENC"

# --- 3) restore check B: canary restore into a throwaway DB ----------------
# Defense-in-depth: a dump that switches databases (\connect / CREATE
# DATABASE) could redirect the restore into the live staging koralink DB.
if grep -qE '^(\\connect|CREATE DATABASE)' "$DEC"; then
  fail "dump contains \\connect/CREATE DATABASE — refusing canary restore (unexpected dump format)"
fi
docker exec "$DB_CONTAINER" psql -U koralink -d postgres -v ON_ERROR_STOP=1 \
  -c "DROP DATABASE IF EXISTS $FINAL_DB" -c "CREATE DATABASE $FINAL_DB" >/dev/null \
  || fail "could not create throwaway DB in $DB_CONTAINER"
restore_ok=0
TABLES=0
# Neon (PG17) dumps emit `SET transaction_timeout` — a PG17-only GUC the
# local PG16 staging canary rejects. The cutover target (Coolify) runs PG17,
# where the dump restores UNFILTERED; dropping exactly this line only scopes
# the canary to schema+data fidelity.
if gunzip -c "$DEC" | sed '/^SET transaction_timeout/d' \
  | docker exec -i "$DB_CONTAINER" psql -U koralink -d "$FINAL_DB" -v ON_ERROR_STOP=1 -q \
    > "$WORK/restore.log" 2>&1; then
  TABLES=$(docker exec "$DB_CONTAINER" psql -U koralink -d "$FINAL_DB" -tAc \
    "select count(*) from information_schema.tables where table_schema='public'" | tr -d '[:space:]')
  [ "${TABLES:-0}" -ge 20 ] && restore_ok=1
fi
if [ "$restore_ok" != "1" ]; then
  tail -5 "$WORK/restore.log" >&2 || true
  fail "canary restore failed or schema assertion (<20 tables)"
fi
log "RESTORE OK: $TABLES public tables restored in throwaway DB (dropped by trap)"

# --- 4) push ciphertext parts to the private GitHub repo (gh api, no git) --
# P2-452 (run #268): every part of the split ciphertext pushes through the
# SAME primitive and is remote-verified RAW byte-identical (an age decrypt of
# a mid-stream slice is undefined — the whole-ciphertext integrity was proven
# by checks 1-3 + the local reassembly proof). Per-part idempotency: a part
# that already exists remotely and raw-compares identical is SKIPPED, so a
# retry after a mid-push failure re-pushes only the missing parts.
# Path derives from the DUMP's date (in its filename), not the run date — a
# month-boundary retry must land on the same path the original push used.
# P2-470 (run #281): the old fixed-offset substring arithmetic was off by
# two — EVERY real dump name missed ('koralink-prod-20261218-…' has a 14-char
# prefix, 'koralink-staging-…' 16), the case-validation below silently fell
# back to the RUN date, and this documented guarantee never engaged.
# Extract the 8-digit stamp by regex instead of arithmetic (prefix-length
# agnostic); the validated run-date fallback stays as the guard.
YM_STAMP="$(printf '%s' "$BASE" | grep -oE '20[0-9]{6}' | head -1 || true)"
YYYY="${YM_STAMP:0:4}"; MM="${YM_STAMP:4:2}"
case "$YYYY$MM" in [0-9][0-9][0-9][0-9][0-9][0-9]) ;; *) YYYY="$(date -u +%Y)"; MM="$(date -u +%m)" ;; esac

# GitHub Contents PUT takes a JSON body whose `content` field is the file
# base64-encoded. The ciphertext is BINARY — it must NEVER pass through jq's
# --rawfile: --rawfile reads the file as UTF-8 TEXT and silently replaces
# every invalid byte sequence with U+FFFD before @base64 runs, which uploads
# a corrupted, undecryptable blob (found on the first real push, 2026-11-29:
# 23,374-byte blob with 42 U+FFFD runs, age -d rejects the payload chunk).
# So: base64 OUTSIDE jq with `base64 -w0` (pure ASCII, always valid UTF-8) —
# jq only ever touches ASCII text.
push_part_fresh() {
  # $1 = local encrypted part, $2 = repo path; echoes the commit sha
  local LOCAL_ENC="$1" REPO_PATH="$2" B64 BODY
  B64="$WORK/part.b64"; BODY="$WORK/part-body.json"
  base64 -w0 "$LOCAL_ENC" > "$B64"
  [ -s "$B64" ] || fail "base64 encoding produced empty output ($REPO_PATH)"
  jq -n --arg msg "offsite backup ${BASE}: ${REPO_PATH} (age-encrypted part)" \
        --rawfile content "$B64" \
        '{message: $msg, content: $content}' > "$BODY"
  gh api --method PUT "repos/${GH_BACKUP_REPO}/contents/${REPO_PATH}" --input "$BODY" \
    --jq '.commit.sha'
}

verify_remote_part() {
  # $1 = repo path, $2 = local part file. Fetch RAW (Contents JSON .content
  # is empty for files >1MB) and byte-compare. Non-zero on any mismatch.
  gh api "repos/${GH_BACKUP_REPO}/contents/$1" -H "Accept: application/vnd.github.raw" \
    > "$WORK/remote-part.age" 2>/dev/null || return 1
  [ -s "$WORK/remote-part.age" ] || return 1
  cmp -s "$WORK/remote-part.age" "$2"
}

remote_sha_of() {
  # 40-char hex blob sha, or empty for a true 404 (file absent). A transient
  # API failure must NOT read as "absent" (r6 MINOR, PR #373) — that would
  # fire a sha-less Contents PUT (422) and kill the nightly on a network
  # blip. 404 = genuinely absent (jq emits the literal "null" on a 404 body);
  # anything else retries once, then fails loud — uniform with the r4
  # fail-safe listing guard.
  local ATTEMPT=0 ERR="$WORK/sha.err"
  while :; do
    if SHA="$(gh api "repos/${GH_BACKUP_REPO}/contents/$1" --jq .sha 2>"$ERR")"; then
      if [ ${#SHA} -eq 40 ]; then printf '%s' "$SHA"; else printf ''; fi
      return 0
    fi
    if grep -q "HTTP 404" "$ERR" 2>/dev/null; then
      printf ''   # file genuinely absent
      return 0
    fi
    ATTEMPT=$((ATTEMPT + 1))
    if [ "$ATTEMPT" -ge 2 ]; then
      fail "existence probe FAILED twice for $1 — cannot verify whether a part is already pushed (a blind PUT would 422); resolve the API/network issue and retry"
    fi
    sleep 5
  done
}

# --- stale-part guard (r2 IMPORTANT, PR #373) -------------------------------
# A PART_BYTES change between a failed push and its retry of the SAME dump
# leaves the OLD part-set on the remote next to the new one — the restore
# recipe (`cat <file>.age.part-*`) would interleave both sets into a corrupt
# reassembly that only surfaces during disaster recovery. Before pushing,
# delete remote parts of THIS dump that do not belong to the current set
# (replaceable data: the local ciphertext is proven intact and fully
# re-pushable; the guard is a no-op unless a stale set actually exists).
# Fail-safe listing (r4 IMPORTANT, PR #373): a transient API failure must
# NEVER read as "nothing to prune" — a silent skip is exactly the mixed-set
# state the guard exists to prevent. 404 = the month dir does not exist yet
# (first push — legitimately nothing to prune); anything else retries once,
# then fails loud.
LIST_RETRY=0
while :; do
  if LISTING="$(gh api "repos/${GH_BACKUP_REPO}/contents/${YYYY}/${MM}" --jq '.[] | .name + " " + .sha' 2>"$WORK/list.err")"; then
    break
  fi
  if grep -q "HTTP 404" "$WORK/list.err" 2>/dev/null; then
    LISTING=""  # month dir does not exist yet — nothing to prune
    break
  fi
  LIST_RETRY=$((LIST_RETRY + 1))
  if [ "$LIST_RETRY" -ge 2 ]; then
    fail "remote listing FAILED twice (${YYYY}/${MM}) — cannot verify the remote part-set state before pushing; resolve manually (a stale set from a part-size change would corrupt the restore glob)"
  fi
  sleep 5
done
if [ -n "$LISTING" ]; then
  while read -r NAME SHA; do
    [ -n "$NAME" ] || continue
    case "$NAME" in
      "${BASE}.age.part-"*)
        case "$NAME" in
          *"-of-${N_PARTS}") ;;  # current set — keep
          *)
            gh api -X DELETE "repos/${GH_BACKUP_REPO}/contents/${YYYY}/${MM}/${NAME}" \
              -f "message=offsite backup ${BASE}: prune stale part ${NAME} (part-size changed between attempts)" \
              -f "sha=${SHA}" >/dev/null \
              && log "PRUNED stale remote part ${NAME}" \
              || fail "stale-part prune FAILED for ${NAME} — a mixed part-set would corrupt the restore glob; resolve manually before retrying"
            ;;
        esac
        ;;
    esac
  done <<< "$LISTING"
fi

IDX=0
for PART in "${PARTS[@]}"; do
  IDX=$((IDX + 1))
  SUF="${PART##*.part-}"
  REPO_PATH="${YYYY}/${MM}/${BASE}.age.part-${SUF}-of-${N_PARTS}"
  EXISTING_SHA="$(remote_sha_of "$REPO_PATH")"
  if [ -n "$EXISTING_SHA" ]; then
    if verify_remote_part "$REPO_PATH" "$PART"; then
      log "SKIP part ${IDX}/${N_PARTS}: ${REPO_PATH} exists, raw byte-identical"
      continue
    fi
    # RECOVERY OVERWRITE (the 2026-11-29 corrupt-blob lesson, per part): the
    # remote part exists but does NOT match the locally proven ciphertext —
    # overwrite via Contents PUT carrying the CURRENT remote sha, then
    # re-verify; fail loud only if the SECOND verification fails too.
    log "part ${IDX}/${N_PARTS} corrupt remotely — RECOVERY OVERWRITE (remote sha ${EXISTING_SHA})"
    # reuse $B64/$BODY (fresh-push vars): the branches are sequential per part
    B64="$WORK/part.b64"; BODY="$WORK/part-body.json"
    base64 -w0 "$PART" > "$B64"
    [ -s "$B64" ] || fail "base64 encoding produced empty output ($REPO_PATH)"
    jq -n --arg msg "offsite backup ${BASE}: ${REPO_PATH} (recovery overwrite of corrupt part)" \
          --arg sha "$EXISTING_SHA" \
          --rawfile content "$B64" \
          '{message: $msg, sha: $sha, content: $content}' > "$BODY"
    gh api --method PUT "repos/${GH_BACKUP_REPO}/contents/${REPO_PATH}" --input "$BODY" \
      --jq '.commit.sha' > "$WORK/part.sha" \
      || fail "recovery overwrite PUT failed for ${REPO_PATH} (remote sha moved? re-run the push)"
    log "RECOVERY OVERWRITE DONE: new commit $(cat "$WORK/part.sha")"
  else
    COMMIT="$(push_part_fresh "$PART" "$REPO_PATH")" \
      || fail "gh api push failed for $REPO_PATH (repo created? PAT has Contents:write? network?)"
    log "PUSHED part ${IDX}/${N_PARTS}: ${REPO_PATH} commit ${COMMIT}"
  fi
  verify_remote_part "$REPO_PATH" "$PART" \
    || fail "remote part verification FAILED for $REPO_PATH — upload not provably intact; run NOT marked pushed"
  log "REMOTE OK: part ${IDX}/${N_PARTS} raw byte-identical"
done

# --- 5) mark done ----------------------------------------------------------
printf '%s  %s\n' "$LOCAL_SHA" "$BASE" > "$DIGEST_FILE"
date -u '+%Y-%m-%dT%H:%M:%SZ' > "$STATE_DIR/last-success"
# prune ciphertext caches older than 14 days (r1 MINOR on PR #373: the cache
# must outlive a failed run for the retry-resume, but must not grow forever —
# 14 nightly caches ≈ tens of MB at current dump sizes)
find "$STATE_DIR" -name 'koralink-prod-*.age' -mtime +14 -delete 2>/dev/null || true
log "OFFSITE OK: $BASE encrypted+restored+pushed+remote-verified"
