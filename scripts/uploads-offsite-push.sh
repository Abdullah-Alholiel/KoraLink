#!/usr/bin/env bash
# KoraLink UPLOADS offsite encrypted backup (Life-OS WORKER request
# D-20261206-02, run #258): the SeaweedFS S3 upload buckets (venue photos +
# avatars) had NO offsite copy — a disk loss would lose every venue photo
# while the DB dump alone restores only the metadata rows.
#
# Pipeline (verify-then-push):
#   0. prerequisites: age keypair + GH_BACKUP_REPO (same owner-authorized
#      destination repo as the DB offsite) + S3 creds from apps/api/.env
#   1. list + download every object from BOTH buckets into a tmpdir
#      (boto3, ContinuationToken pagination; boto3 is on the VPS — verified)
#   2. write an object manifest (bucket, key, size, sha256) — the manifest
#      is the verify source of truth, not the archive bytes
#   3. tar.gz the downloads; age-encrypt archive + manifest (X25519,
#      private key NEVER leaves the VPS)
#   4. restore check A — decrypt both ciphertexts, byte-compare the archive
#      with the plaintext tar and the manifest with its plaintext
#   5. restore check B (default ON) —
#      a. extract the decrypted archive into a temp dir
#      b. canary: PUT a marked object into the venues bucket scratch prefix,
#         GET it back, byte-assert, DELETE it (proves the WRITE path too)
#      c. sample: re-verify the manifest sha256 of objects FROM THE EXTRACTED
#         COPY on disk (every object when <200, else a deterministic sample)
#   6. push all ciphertexts (parts + manifest) to the private GitHub backup
#      repo via `gh api --input` (base64 OUTSIDE jq — age output is binary; the
#      2026-11-29 U+FFFD corruption lesson is inherited from
#      db-offsite-push.sh, which this script is modeled on) through the
#      P2-498 idempotent ladder (run #283, ported from the db script):
#      remote-sha probe → byte-identical SKIP → RECOVERY OVERWRITE carrying
#      the current remote sha → sha-less fresh PUT — a retry of an
#      already-pushed blob no longer 422s ("sha wasn't supplied") and kills
#      the nightly. A foreign stale part-set in the month dir (part-size
#      change between attempts) is PRUNED before pushing, behind a fail-safe
#      listing guard (transient API failure never reads as "nothing to prune").
#   7. remote verification: re-fetch each blob RAW (git/blobs endpoint —
#      charset-safe per D-20261207-03), compare byte-identical; a corrupt
#      remote blob is overwritten once (recovery overwrite) and re-verified
#      (same as the DB script)
#   8. mark the run pushed (manifest digest + last-success state for the
#      watchdog §4c-bis freshness check via uploads-offsite-freshness.sh)
#
# No data leaves the VPS except ciphertext. Local downloads are tmp-only and
# cleaned by the trap.
#
# Keys / env (agent-managed, 0600):
#   /home/ubuntu/.config/koralink/koralink-offsite.key   age private key (SHARED with the DB offsite)
#   /home/ubuntu/.config/koralink/koralink-offsite.pub   age recipient
#   /home/ubuntu/.config/koralink/offsite.env            GH_BACKUP_REPO=owner/repo
#   apps/api/.env                                        S3_ENDPOINT/S3_BUCKET_VENUES/S3_BUCKET_AVATARS/S3_ACCESS_KEY/S3_SECRET_KEY
#
# Failure policy: any stage failure exits non-zero with a loud
# UPLOADS OFFSITE FAIL marker; artifacts are tmp-only and cleaned by the trap.
# Concurrency: flock on $STATE_DIR/.lock — a second overlapping run exits 0.
# Schedule: koralink-uploads-offsite.timer (daily 04:47 UTC — after the 04:00
# DB offsite slot; a different state dir, so the flocks never collide).
#
# Test seams (defaults are the real production paths):
#   UPLOADS_S3_ENV_FILE         override the S3 env file (default apps/api/.env
#                               next to this script's checkout)
#   UPLOADS_OFFSITE_STATE_DIR   override the state dir
#   UPLOADS_OFFSITE_SKIP_PUSH=1 run everything except the GitHub push + remote
#                               verify (list/download/encrypt/restore checks all
#                               real; verification without a remote write)
#   UPLOADS_OFFSITE_RESTORE_TEST=0  skip restore check B (canary + sample)
#   OFFSITE_PART_BYTES=N  override the shard part size (default 64MB, floor 4096)
#   UPLOADS_OFFSITE_LABEL=<name>  (D-20261207-03, 2026-12-18) tag a SECOND
#                               source (e.g. `prod`): archives become
#                               koralink-uploads-<name>-<stamp> under
#                               uploads-<name>/YYYY/MM/ in the backup repo, so a
#                               prod copy can never be confused with (or
#                               overwrite) a staging copy. Empty (default) =
#                               the original staging names + paths, unchanged.
#                               Allowed: [a-z0-9-], 1-20 chars.
#
# RESTORE (P2-452 sharded layout): reassemble the parts IN ORDER, then decrypt:
#   cat koralink-uploads-<stamp>.tar.gz.age.part-* \   # zero-padded = glob order
#     | age -d -i /home/ubuntu/.config/koralink/koralink-offsite.key \
#     > koralink-uploads-<stamp>.tar.gz
set -euo pipefail
umask 077

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
AGE_BIN="/home/ubuntu/.local/bin/age"
KEY_FILE="/home/ubuntu/.config/koralink/koralink-offsite.key"
PUB_FILE="/home/ubuntu/.config/koralink/koralink-offsite.pub"
ENV_FILE="${OFFSITE_ENV_FILE:-/home/ubuntu/.config/koralink/offsite.env}"
S3_ENV_FILE="${UPLOADS_S3_ENV_FILE:-$SCRIPT_DIR/../apps/api/.env}"
STATE_DIR="${UPLOADS_OFFSITE_STATE_DIR:-/home/ubuntu/backups/koralink-uploads/.offsite}"
SKIP_PUSH="${UPLOADS_OFFSITE_SKIP_PUSH:-0}"
RESTORE_TEST="${UPLOADS_OFFSITE_RESTORE_TEST:-1}"
STAMP="$(date -u +%Y%m%d-%H%M%S)"
LABEL="${UPLOADS_OFFSITE_LABEL:-}"
case "$LABEL" in
  '') ;;
  # explicit list, not a range: [a-z] is locale-collation dependent in bash
  *[!abcdefghijklmnopqrstuvwxyz0123456789-]*) echo "UPLOADS OFFSITE FAIL: UPLOADS_OFFSITE_LABEL must match [a-z0-9-] (got '$LABEL')" >&2; exit 1 ;;
esac
[ "${#LABEL}" -le 20 ] || { echo "UPLOADS OFFSITE FAIL: UPLOADS_OFFSITE_LABEL longer than 20 chars" >&2; exit 1; }
WORK="$(mktemp -d /tmp/koralink-uploads-offsite.XXXXXX)"
ARCHIVE_BASE="koralink-uploads-${LABEL:+${LABEL}-}${STAMP}"
REMOTE_DIR="uploads${LABEL:+-${LABEL}}"
# P2-452 (run #268): ENCRYPT-THEN-SPLIT. The archive ciphertext is produced
# exactly as before (age over the whole tar.gz), then split into
# OFFSITE_PART_BYTES (default 64MB, floor 4096) byte-range parts pushed as
# `<path>.part-NNN-of-MMM`. GitHub's 100MB blob limit no longer bounds the
# ARCHIVE size — only the part size. The old 95MB hard-fail is now a NOTE
# (the ceiling trips = the archive crosses one part, not a backup failure).
MAX_CIPHER_BYTES=$((95 * 1024 * 1024))
PART_BYTES="${OFFSITE_PART_BYTES:-$((64 * 1024 * 1024))}"  # validated after helpers are defined

cleanup() { rm -rf "$WORK"; }
trap cleanup EXIT

log() { echo "[uploads-offsite] $*"; }
fail() { echo "UPLOADS OFFSITE FAIL: $*" >&2; exit 1; }
# fail-shard: same loudness as fail(), distinct tag for shard-config errors
# (used BEFORE fail() is needed elsewhere; same exit discipline).
fail-shard() { echo "UPLOADS OFFSITE FAIL (shard config): $*" >&2; exit 1; }

# --- shard config validation (P2-452) ----------------------------------------
case "$PART_BYTES" in ''|*[!0-9]*) fail-shard "OFFSITE_PART_BYTES must be a positive integer (got '$PART_BYTES')" ;; esac
[ "$PART_BYTES" -ge 4096 ] || fail-shard "OFFSITE_PART_BYTES must be >= 4096 (got $PART_BYTES)"
# r5 MINOR (PR #373): an override ABOVE the single-blob ceiling would make
# every part PUT fail at runtime — recreating the exact failure this sharding
# removes. Cap the override at the legacy ceiling.
[ "$PART_BYTES" -le "$MAX_CIPHER_BYTES" ] || fail-shard "OFFSITE_PART_BYTES must be <= $MAX_CIPHER_BYTES (got $PART_BYTES) — a part larger than the GitHub blob limit cannot push"

# --- single-flight lock ------------------------------------------------------
mkdir -p "$STATE_DIR"
exec 9>"$STATE_DIR/.lock"
flock -n 9 || { log "SKIP: another uploads-offsite run holds the lock"; exit 0; }

# --- prerequisites -----------------------------------------------------------
[ -x "$AGE_BIN" ] || fail "age binary missing at $AGE_BIN"
[ -r "$KEY_FILE" ] || fail "age private key missing ($KEY_FILE)"
[ -r "$PUB_FILE" ] || fail "age recipient missing ($PUB_FILE)"
[ -r "$ENV_FILE" ] || fail "offsite.env missing ($ENV_FILE) — GH_BACKUP_REPO not configured (owner step)"
# shellcheck disable=SC1090
. "$ENV_FILE"
[ -n "${GH_BACKUP_REPO:-}" ] || fail "GH_BACKUP_REPO empty in $ENV_FILE (owner step: create the private backup repo)"
case "${GH_BACKUP_REPO}" in
  OWNER-STEP-PENDING*) fail "GH_BACKUP_REPO still holds the OWNER-STEP-PENDING placeholder (owner step)" ;;
esac
[ -r "$S3_ENV_FILE" ] || fail "S3 env file missing ($S3_ENV_FILE)"

RECIPIENT="$(tr -d '[:space:]' < "$PUB_FILE")"
case "$RECIPIENT" in age1*) ;; *) fail "recipient file does not contain an age1... public key" ;; esac

command -v gh >/dev/null || fail "gh CLI not on PATH"
command -v python3 >/dev/null || fail "python3 not on PATH"
python3 -c "import boto3" 2>/dev/null || fail "boto3 not importable by python3"

B_VENUES="$(grep -E '^S3_BUCKET_VENUES=' "$S3_ENV_FILE" | head -1 | cut -d= -f2-)"
B_AVATARS="$(grep -E '^S3_BUCKET_AVATARS=' "$S3_ENV_FILE" | head -1 | cut -d= -f2-)"
[ -n "$B_VENUES" ] && [ -n "$B_AVATARS" ] || fail "S3_BUCKET_VENUES / S3_BUCKET_AVATARS missing in $S3_ENV_FILE"

# --- helper: shared env-file reader (python) ---------------------------------
cat > "$WORK/read_s3_env.py" <<'PYEOF'
import json, os, re, sys

env = {}
with open(os.environ["S3_ENV_FILE"]) as f:
    for line in f:
        m = re.match(r"^(S3_[A-Z_]+)=(.*)$", line)
        if m:
            env[m.group(1)] = m.group(2).strip()
required = ["S3_ENDPOINT", "S3_BUCKET_VENUES", "S3_BUCKET_AVATARS", "S3_ACCESS_KEY", "S3_SECRET_KEY"]
missing = [k for k in required if not env.get(k)]
if missing:
    print(json.dumps({"error": f"missing S3 keys: {missing}"}))
    sys.exit(1)

def client():
    import boto3
    return boto3.client(
        "s3",
        endpoint_url=env["S3_ENDPOINT"],
        aws_access_key_id=env["S3_ACCESS_KEY"],
        aws_secret_access_key=env["S3_SECRET_KEY"],
        region_name=env.get("S3_REGION", "us-east-1"),
    )
PYEOF

# --- 1) list + download both buckets ------------------------------------------
cat > "$WORK/fetch_objects.py" <<'PYEOF'
import hashlib, json, os, sys

sys.path.insert(0, os.path.dirname(os.environ["FETCH_HELPER"]))
from read_s3_env import client

OUT_DIR = os.environ["OUT_DIR"]
MANIFEST = os.environ["MANIFEST"]
B_VENUES = os.environ["B_VENUES"]
B_AVATARS = os.environ["B_AVATARS"]
s3 = client()

def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    return h.hexdigest()

def fetch_bucket(bucket):
    objects = []
    paginator = s3.get_paginator("list_objects_v2")
    for page in paginator.paginate(Bucket=bucket):
        for obj in page.get("Contents", []):
            key = obj["Key"]
            if key.endswith("/"):
                continue
            dest = os.path.join(OUT_DIR, bucket, key)
            os.makedirs(os.path.dirname(dest), exist_ok=True)
            s3.download_file(bucket, key, dest)
            objects.append({
                "bucket": bucket,
                "key": key,
                "size": os.path.getsize(dest),
                "sha256": sha256_file(dest),
            })
    return objects

manifest = {
    "created_at": os.environ["STAMP_UTC"],
    "buckets": [B_VENUES, B_AVATARS],
    "objects": fetch_bucket(B_VENUES) + fetch_bucket(B_AVATARS),
}
with open(MANIFEST, "w") as f:
    json.dump(manifest, f, indent=1)
print(json.dumps({"ok": True, "objects": len(manifest["objects"]),
                  "bytes": sum(o["size"] for o in manifest["objects"])}))
PYEOF

OUT_DIR="$WORK/objects"
MANIFEST="$WORK/manifest.json"
mkdir -p "$OUT_DIR"
FETCH_HELPER="$WORK" \
S3_ENV_FILE="$S3_ENV_FILE" \
OUT_DIR="$OUT_DIR" \
MANIFEST="$MANIFEST" \
B_VENUES="$B_VENUES" \
B_AVATARS="$B_AVATARS" \
STAMP_UTC="$STAMP" \
python3 "$WORK/fetch_objects.py" > "$WORK/fetch_result.json" \
  || fail "bucket fetch failed (S3 endpoint/creds? tmpdir removed on exit)"
N_OBJECTS="$(python3 -c 'import json; print(json.load(open("'"$WORK"'/fetch_result.json"))["objects"])')"
N_BYTES="$(python3 -c 'import json; print(json.load(open("'"$WORK"'/fetch_result.json"))["bytes"])')"
log "FETCHED $N_OBJECTS objects ($N_BYTES bytes) from both buckets"

# --- 2) archive + encrypt ------------------------------------------------------
tar -czf "$WORK/$ARCHIVE_BASE.tar.gz" -C "$OUT_DIR" . || fail "archive creation failed"

# Per-archive ciphertext cache (r5 IMPORTANT on PR #373): age is
# NON-deterministic — a mid-push retry that re-encrypts produces different
# bytes, overwrites already-pushed parts, and (after an OFFSITE_PART_BYTES
# change) can strand a stale part-set beside the new one. The cache pins ONE
# ciphertext per run stamp (retry of the same run == same archive), trusted
# only after a decrypt round-trip to THIS plaintext archive, persisted only
# after the full round-trip proof passes (check 3).
CACHED_ENC="$STATE_DIR/$ARCHIVE_BASE.tar.gz.age"
if [ -s "$CACHED_ENC" ]; then
  if "$AGE_BIN" -d -i "$KEY_FILE" "$CACHED_ENC" 2>/dev/null \
    | cmp -s - "$WORK/$ARCHIVE_BASE.tar.gz"; then
    cp "$CACHED_ENC" "$WORK/$ARCHIVE_BASE.tar.gz.age"
    log "REUSING cached ciphertext for $ARCHIVE_BASE (decrypts to this archive)"
  else
    log "cached ciphertext does not match this archive — re-encrypting"
    rm -f "$CACHED_ENC"
  fi
fi
if [ ! -s "$WORK/$ARCHIVE_BASE.tar.gz.age" ]; then
  "$AGE_BIN" -r "$RECIPIENT" -o "$WORK/$ARCHIVE_BASE.tar.gz.age.tmp" "$WORK/$ARCHIVE_BASE.tar.gz" \
    || fail "archive encryption failed"
  mv "$WORK/$ARCHIVE_BASE.tar.gz.age.tmp" "$WORK/$ARCHIVE_BASE.tar.gz.age"
fi
"$AGE_BIN" -r "$RECIPIENT" -o "$WORK/$ARCHIVE_BASE.manifest.json.age.tmp" "$MANIFEST" \
  || fail "manifest encryption failed"
mv "$WORK/$ARCHIVE_BASE.manifest.json.age.tmp" "$WORK/$ARCHIVE_BASE.manifest.json.age"
ENC_BYTES="$(stat -c%s "$WORK/$ARCHIVE_BASE.tar.gz.age")"
log "ENCRYPTED $ARCHIVE_BASE ($(du -h "$WORK/$ARCHIVE_BASE.tar.gz.age" | cut -f1) archive, $(du -h "$WORK/$ARCHIVE_BASE.manifest.json.age" | cut -f1) manifest, age X25519)"

# --- 2b) split the verified ciphertext into byte-range parts (P2-452) ----
# Local reassembly proof BEFORE any push: cat parts in order must equal the
# ciphertext byte-for-byte (the restore path is proven with the exact bytes
# that get pushed). Round-trip decrypt (check 3) runs on the WHOLE file.
split -b "$PART_BYTES" -d -a 3 "$WORK/$ARCHIVE_BASE.tar.gz.age" "$WORK/$ARCHIVE_BASE.tar.gz.age.part-"
PARTS=( "$WORK/$ARCHIVE_BASE.tar.gz.age.part-"* )
[ "${#PARTS[@]}" -ge 1 ] || fail-shard "split produced no parts"
[ "${#PARTS[@]}" -le 999 ] || fail-shard "archive needs ${#PARTS[@]} parts (split -a 3 caps at 999) — not shardable, redesign needed"
N_PARTS="${#PARTS[@]}"
# Streaming proof (r7 MINOR, PR #373): pipe the parts straight into
# cmp — never materializes a second ciphertext copy (a large archive
# would transiently need ~2x its size on the backup host).
cat "${PARTS[@]}" | cmp - "$WORK/$ARCHIVE_BASE.tar.gz.age" \
  || fail-shard "local reassembly proof FAILED — parts do not rebuild the ciphertext"
log "SHARDED: $N_PARTS part(s) x $PART_BYTES bytes (reassembly proof OK)"
if [ "$ENC_BYTES" -gt "$MAX_CIPHER_BYTES" ]; then
  log "SHARD NOTE: ciphertext $ENC_BYTES bytes exceeds the $MAX_CIPHER_BYTES single-blob ceiling — sharded layout keeps every push under GitHub's 100MB blob limit (P2-452)"
fi

# --- 3) restore check A: decrypt round-trip ------------------------------------
"$AGE_BIN" -d -i "$KEY_FILE" -o "$WORK/roundtrip.tar.gz" "$WORK/$ARCHIVE_BASE.tar.gz.age" \
  || fail "archive decrypt FAILED — keypair/ciphertext mismatch"
cmp -s "$WORK/roundtrip.tar.gz" "$WORK/$ARCHIVE_BASE.tar.gz" \
  || fail "archive round-trip mismatch (decrypted != plaintext archive)"
"$AGE_BIN" -d -i "$KEY_FILE" -o "$WORK/roundtrip.manifest.json" "$WORK/$ARCHIVE_BASE.manifest.json.age" \
  || fail "manifest decrypt FAILED"
cmp -s "$WORK/roundtrip.manifest.json" "$MANIFEST" || fail "manifest round-trip mismatch"
log "ROUNDTRIP OK: decrypted archive + manifest byte-identical"
cp "$WORK/$ARCHIVE_BASE.tar.gz.age" "$WORK/cached.age.tmp" && mv "$WORK/cached.age.tmp" "$CACHED_ENC"

# --- 4) restore check B: extraction + canary + sampled sha verify --------------
if [ "$RESTORE_TEST" = "1" ]; then
  mkdir -p "$WORK/extract"
  tar -xzf "$WORK/roundtrip.tar.gz" -C "$WORK/extract" || fail "archive extraction failed"

  cat > "$WORK/restore_test.py" <<'PYEOF'
import hashlib, json, os, sys

sys.path.insert(0, os.path.dirname(os.environ["FETCH_HELPER"]))
from read_s3_env import client

s3 = client()
stamp = os.environ["RT_STAMP"]
bucket = os.environ["B_VENUES"]

# b. canary put/get/delete — proves the WRITE path is alive (a read-only
#    credential would pass stages 1-4 silently)
key = f"__restore_test/{stamp}/canary.bin"
payload = os.urandom(4096)
s3.put_object(Bucket=bucket, Key=key, Body=payload)
got = s3.get_object(Bucket=bucket, Key=key)["Body"].read()
if got != payload:
    print("UPLOADS OFFSITE FAIL: canary round-trip mismatch", file=sys.stderr)
    sys.exit(1)
s3.delete_object(Bucket=bucket, Key=key)
leftover = s3.list_objects_v2(Bucket=bucket, Prefix=key)
if leftover.get("KeyCount", 0) != 0:
    print("UPLOADS OFFSITE FAIL: canary delete did not land", file=sys.stderr)
    sys.exit(1)

# c. sample: verify manifest shas from the EXTRACTED copy
with open(os.environ["RT_MANIFEST"]) as f:
    manifest = json.load(f)
objects = manifest["objects"]
if not objects:
    print(json.dumps({"canary": "ok", "sampled": 0,
                      "note": "buckets empty — nothing to sample yet"}))
    sys.exit(0)
sample = sorted(objects, key=lambda o: o["sha256"])[:200]
extract_root = os.environ["RT_ARCHIVE_EXTRACT"]
bad = []
for obj in sample:
    relpath = os.path.join(extract_root, obj["bucket"], obj["key"])
    if not os.path.exists(relpath):
        bad.append(f"missing: {obj['bucket']}/{obj['key']}")
        continue
    h = hashlib.sha256()
    with open(relpath, "rb") as fh:
        for chunk in iter(lambda: fh.read(1 << 20), b""):
            h.update(chunk)
    if h.hexdigest() != obj["sha256"]:
        bad.append(f"sha-mismatch: {obj['bucket']}/{obj['key']}")
if bad:
    print("UPLOADS OFFSITE FAIL: extraction verification failed:\n" + "\n".join(bad[:5]),
          file=sys.stderr)
    sys.exit(1)
print(json.dumps({"canary": "ok", "sampled": len(sample), "sha_match": True}))
PYEOF

  FETCH_HELPER="$WORK" \
  S3_ENV_FILE="$S3_ENV_FILE" \
  B_VENUES="$B_VENUES" \
  RT_STAMP="$STAMP" \
  RT_MANIFEST="$WORK/roundtrip.manifest.json" \
  RT_ARCHIVE_EXTRACT="$WORK/extract" \
  python3 "$WORK/restore_test.py" > "$WORK/restore_test.json" \
    || fail "restore test failed (see stderr above)"
  log "RESTORE TEST OK: $(cat "$WORK/restore_test.json")"
fi

# --- 5) push ciphertexts (gh api; base64 OUTSIDE jq) ----------------------------
# P2-498 (run #283): the db script's push ladder (remote_sha_of → byte-identical
# SKIP → RECOVERY OVERWRITE with the current remote sha → re-verify) is ported
# here. The old uploads path did a blind Contents PUT with no `sha`: any retry
# of an already-pushed blob (network blip mid-run, timer retry, operator re-run)
# died on GitHub 422 "sha was not supplied" and the nightly failed hard.
# jq --rawfile is SAFE here because it reads the BASE64 output (pure ASCII),
# never raw ciphertext — the db script's 2026-11-29 U+FFFD lesson.
push_blob() {
  # $1 = local file, $2 = repo path, $3 = OPTIONAL existing blob sha —
  # carrying it makes the PUT an idempotent recovery overwrite instead of a 422.
  local LOCAL="$1" REPO_PATH="$2" EXISTING_SHA="${3:-}" API_URL
  API_URL="repos/${GH_BACKUP_REPO}/contents/${REPO_PATH}"
  local ENC_B64 BODY_JSON
  ENC_B64="$WORK/push.b64"
  base64 -w0 "$LOCAL" > "$ENC_B64"
  [ -s "$ENC_B64" ] || fail "base64 encoding produced empty output ($REPO_PATH)"
  BODY_JSON="$WORK/push-body.json"
  if [ -n "$EXISTING_SHA" ]; then
    jq -n --arg msg "uploads offsite backup ${ARCHIVE_BASE}: ${REPO_PATH} (recovery overwrite of corrupt blob)" \
          --arg sha "$EXISTING_SHA" \
          --rawfile content "$ENC_B64" \
          '{message: $msg, sha: $sha, content: $content}' > "$BODY_JSON"
  else
    jq -n --arg msg "uploads offsite backup ${ARCHIVE_BASE}: ${REPO_PATH}" \
          --rawfile content "$ENC_B64" \
          '{message: $msg, content: $content}' > "$BODY_JSON"
  fi
  gh api --method PUT "$API_URL" --input "$BODY_JSON" --jq '.commit.sha'
}

remote_sha_of() {
  # 40-char hex blob sha, or empty for a true 404 (file absent). A transient
  # API failure must NOT read as "absent" — that would fire a sha-less
  # Contents PUT (422) and kill the nightly on a network blip. 404 = genuinely
  # absent; anything else retries once, then fails loud — uniform with the
  # fail-safe stale-set listing guard below.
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
      fail "remote sha lookup FAILED twice for $1 — cannot verify whether a blob is already pushed (a blind PUT would 422); resolve the API/network issue and retry"
    fi
    sleep 5
  done
}

verify_remote_raw() {
  # $1 = blob sha, $2 = local ciphertext file. Fetch RAW through the GIT BLOB
  # endpoint (charset-safe per D-20261207-03 — the contents endpoint
  # charset-transcodes small binary blobs) and byte-compare. Non-zero on any
  # mismatch or fetch failure; the caller's recovery-overwrite branch re-pushes
  # the locally proven bytes and re-verifies, so a flaky probe degrades to an
  # idempotent overwrite — never to a false SKIP.
  gh api "repos/${GH_BACKUP_REPO}/git/blobs/$1" -H "Accept: application/vnd.github.raw" \
    > "$WORK/remote-skip.age" 2>/dev/null || return 1
  [ -s "$WORK/remote-skip.age" ] || return 1
  cmp -s "$WORK/remote-skip.age" "$2"
}

if [ "$SKIP_PUSH" = "1" ]; then
  log "SKIP PUSH (UPLOADS_OFFSITE_SKIP_PUSH=1) — local pipeline verified; remote push skipped"
  log "UPLOADS OFFSITE OK (skip-push mode): $N_OBJECTS objects, $ENC_BYTES archive ciphertext, $N_PARTS part(s), remote push skipped"
  exit 0
fi

# P2-470 (run #281): the month dir derives from the ARCHIVE's OWN stamp
# (embedded in ARCHIVE_BASE at :92), not the run date — a month-boundary
# retry (archive stamped 12-31 23:59, push landing 01-01) must land on the
# SAME path the original push used, or restore lookups by name miss the
# parts (the stale-part prune is also scoped to one month dir).
YM_STAMP="$(printf '%s' "$ARCHIVE_BASE" | grep -oE '20[0-9]{6}' | head -1 || true)"
YYYY="${YM_STAMP:0:4}"; MM="${YM_STAMP:4:2}"
case "$YYYY$MM" in [0-9][0-9][0-9][0-9][0-9][0-9]) ;; *) YYYY="$(date -u +%Y)"; MM="$(date -u +%m)" ;; esac
ARCHIVE_PATH="${REMOTE_DIR}/${YYYY}/${MM}/${ARCHIVE_BASE}.tar.gz.age"
MANIFEST_PATH="${REMOTE_DIR}/${YYYY}/${MM}/${ARCHIVE_BASE}.manifest.json.age"

# P2-498 (run #283): stale-set prune, ported from the db script (r2+r4
# IMPORTANT on PR #373). A PART_BYTES change between a failed push and its
# retry of the SAME archive leaves the OLD part-set on the remote next to the
# new one — the restore recipe (`cat <file>.age.part-*`) would interleave both
# sets into a corrupt reassembly that only surfaces during disaster recovery.
# Before pushing, delete remote parts of THIS archive that do not belong to
# the current set (replaceable data: the local ciphertext is proven intact and
# fully re-pushable; the guard is a no-op unless a stale set actually exists).
# Fail-safe listing (r4): a transient API failure must NEVER read as
# "nothing to prune" — 404 = the month dir does not exist yet (first push —
# legitimately nothing to prune); anything else retries once, then fails loud.
LIST_RETRY=0
while :; do
  if LISTING="$(gh api "repos/${GH_BACKUP_REPO}/contents/${REMOTE_DIR}/${YYYY}/${MM}" --jq '.[] | .name + " " + .sha' 2>"$WORK/list.err")"; then
    break
  fi
  if grep -q "HTTP 404" "$WORK/list.err" 2>/dev/null; then
    LISTING=""  # month dir does not exist yet — nothing to prune
    break
  fi
  LIST_RETRY=$((LIST_RETRY + 1))
  if [ "$LIST_RETRY" -ge 2 ]; then
    fail "remote listing FAILED twice (${REMOTE_DIR}/${YYYY}/${MM}) — cannot verify the remote part-set state before pushing; resolve manually (a stale set from a part-size change would corrupt the restore glob)"
  fi
  sleep 5
done
if [ -n "$LISTING" ]; then
  while read -r NAME SHA; do
    [ -n "$NAME" ] || continue
    case "$NAME" in
      "${ARCHIVE_BASE}.tar.gz.age.part-"*)
        case "$NAME" in
          *"-of-${N_PARTS}") ;;  # current set — keep
          *)
            gh api -X DELETE "repos/${GH_BACKUP_REPO}/contents/${REMOTE_DIR}/${YYYY}/${MM}/${NAME}" \
              -f "message=uploads offsite backup ${ARCHIVE_BASE}: prune stale part ${NAME} (part-size changed between attempts)" \
              -f "sha=${SHA}" >/dev/null \
              && log "PRUNED stale remote part ${NAME}" \
              || fail "stale-part prune FAILED for ${NAME} — a mixed part-set would corrupt the restore glob; resolve manually before retrying"
            ;;
        esac
        ;;
    esac
  done <<< "$LISTING"
fi

# P2-452: every ciphertext file (archive parts + manifest) pushes through the
# SAME primitive; parts verify RAW byte-identical (an age decrypt of a
# mid-stream slice is undefined — integrity was proven on the WHOLE ciphertext
# by checks 1-3 and the local reassembly proof).
push_verified() {
  # $1 = local ENCRYPTED file, $2 = repo path. $3 must stay EMPTY: the fetched
  # remote blob is the ciphertext, so it raw-compares against the local
  # ciphertext file (never the plaintext — r1 CRITICAL on PR #373). Plaintext
  # integrity was already proven locally by checks 1-3 (age round-trip).
  # P2-498 ladder (ported from the db script): sha-probe first — a byte-identical
  # remote blob is SKIPped (idempotent re-run), a DIFFERENT one is recovered by
  # an overwrite PUT carrying the CURRENT remote sha (the 2026-11-29
  # corrupt-blob lesson), and the fresh path is the sha-less first PUT. Every
  # branch ends in the same raw re-verify; fail loud only if that fails.
  local LOCAL_ENC="$1" REPO_PATH="$2" LOCAL_PLAIN="${3:-}"
  local EXISTING_SHA COMMIT
  EXISTING_SHA="$(remote_sha_of "$REPO_PATH")"
  if [ -n "$EXISTING_SHA" ] && verify_remote_raw "$EXISTING_SHA" "$LOCAL_ENC"; then
    log "SKIP: ${REPO_PATH} exists, raw byte-identical"
    return 0
  fi
  if [ -n "$EXISTING_SHA" ]; then
    log "remote blob differs/corrupt — RECOVERY OVERWRITE (remote sha ${EXISTING_SHA})"
    COMMIT="$(push_blob "$LOCAL_ENC" "$REPO_PATH" "$EXISTING_SHA")" \
      || fail "recovery overwrite PUT failed for $REPO_PATH (remote sha moved? re-run the push)"
    log "RECOVERY OVERWRITE DONE: commit ${COMMIT}"
  else
    COMMIT="$(push_blob "$LOCAL_ENC" "$REPO_PATH")" \
      || fail "gh api push failed for $REPO_PATH (repo exists? PAT has Contents:write? network?)"
    log "PUSHED ${REPO_PATH} commit ${COMMIT}"
  fi
  local CMP_SRC="${LOCAL_PLAIN:-$LOCAL_ENC}" BLOB_SHA
  API_URL="repos/${GH_BACKUP_REPO}/contents/${REPO_PATH}"
  # 2026-12-18 (D-20261207-03 prod run): fetch through the GIT BLOB endpoint,
  # not contents/ — GitHub's contents API (raw AND base64) charset-detects
  # small binary blobs and served a ~300-byte age file transcoded as UTF-16,
  # while the stored blob was byte-identical (proved via git/blobs). The
  # blob endpoint returns the stored bytes verbatim.
  BLOB_SHA="$(gh api "$API_URL" --jq '.sha' 2>/dev/null)" \
    || fail "remote sha lookup FAILED for $REPO_PATH"
  [ -n "$BLOB_SHA" ] || fail "remote sha empty for $REPO_PATH"
  gh api "repos/${GH_BACKUP_REPO}/git/blobs/${BLOB_SHA}" -H "Accept: application/vnd.github.raw" \
    > "$WORK/remote-verify.age" 2>/dev/null \
    || fail "remote fetch FAILED for $REPO_PATH"
  [ -s "$WORK/remote-verify.age" ] || fail "remote fetch empty for $REPO_PATH"
  cmp -s "$WORK/remote-verify.age" "$CMP_SRC" \
    || fail "remote blob verification FAILED for $REPO_PATH — upload not provably intact; run NOT marked pushed"
}

IDX=0
for PART in "${PARTS[@]}"; do
  IDX=$((IDX + 1))
  SUF="${PART##*.part-}"
  push_verified "$PART" "${ARCHIVE_PATH}.part-${SUF}-of-${N_PARTS}" ""
  log "REMOTE OK: part ${IDX}/${N_PARTS} raw byte-identical"
done
# P2-498: the manifest rides the SAME ladder as the parts — it is a blob like
# any other, so a retry of a pushed manifest 422s under a blind PUT too.
push_verified "$WORK/$ARCHIVE_BASE.manifest.json.age" "$MANIFEST_PATH" ""
log "REMOTE OK: ${MANIFEST_PATH} raw byte-identical (decryptability proven locally by the round-trip check)"

# --- 6) mark done ----------------------------------------------------------------
printf '%s\n' "$ARCHIVE_BASE" > "$STATE_DIR/last-archive"
date -u '+%Y-%m-%dT%H:%M:%SZ' > "$STATE_DIR/last-success"
# prune ciphertext caches older than 14 days (same policy as the db script)
find "$STATE_DIR" -name 'koralink-uploads-*.age' -mtime +14 -delete 2>/dev/null || true
log "UPLOADS OFFSITE OK: $N_OBJECTS objects, $ENC_BYTES archive ciphertext, remote-verified"
