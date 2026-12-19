/**
 * P2-452 tripwire (run #268): the offsite push scripts must SHARD, not die,
 * when the archive ciphertext crosses GitHub's 100MB blob limit.
 *
 * The old behavior `fail "…exceeds the GitHub 100MB blob limit — shard/retention
 * needed"` turned the nightly backup RED exactly when data growth made backups
 * matter most (first ~50 venue photos / a growing prod dump). The fix:
 * ENCRYPT-THEN-SPLIT — the whole ciphertext is produced and verified exactly as
 * before (age round-trip + canary), then split into byte-range parts pushed as
 * `<path>.part-NNN-of-MMM` and remote-verified RAW per part.
 *
 * These pins are STATIC (readFileSync source assertions) following the
 * db-backup-floor.spec.ts / db-offsite-body-builder.spec.ts discipline — the
 * scripts are not importable modules.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const SCRIPTS = join(__dirname, '..', '..', '..', '..', 'scripts');
const UPLOADS = readFileSync(join(SCRIPTS, 'uploads-offsite-push.sh'), 'utf8');
const DB = readFileSync(join(SCRIPTS, 'db-offsite-push.sh'), 'utf8');

describe('P2-452 offsite sharded push (run #268)', () => {
  it('uploads: the old hard-fail on the blob ceiling is GONE', () => {
    expect(UPLOADS).not.toContain('exceeds the GitHub 100MB blob limit');
  });

  it('db: the old hard-fail on the blob ceiling is GONE', () => {
    expect(DB).not.toContain('exceeds the GitHub 100MB blob limit');
  });

  it('uploads: MAX_CIPHER_BYTES retained as the NOTE threshold (not removed)', () => {
    expect(UPLOADS).toContain('MAX_CIPHER_BYTES=$((95 * 1024 * 1024))');
    expect(UPLOADS).toContain('SHARD NOTE');
  });

  it('db: MAX_CIPHER_BYTES retained as the NOTE threshold (not removed)', () => {
    expect(DB).toContain('MAX_CIPHER_BYTES');
    expect(DB).toContain('SHARD NOTE');
  });

  it('uploads: splits the ciphertext into byte-range parts (split -b -d -a 3)', () => {
    expect(UPLOADS).toContain(
      'split -b "$PART_BYTES" -d -a 3 "$WORK/$ARCHIVE_BASE.tar.gz.age" "$WORK/$ARCHIVE_BASE.tar.gz.age.part-"',
    );
  });

  it('db: splits the ciphertext into byte-range parts (split -b -d -a 3)', () => {
    expect(DB).toContain('split -b "$PART_BYTES" -d -a 3 "$ENC" "$ENC.part-"');
  });

  it('both: local reassembly proof runs BEFORE any push', () => {
    for (const [name, src] of [['uploads', UPLOADS], ['db', DB]] as const) {
      const reassembly = src.indexOf('local reassembly proof');
      const pushSection = src.indexOf('# --- 4) push');
      const upPushSection = src.indexOf('push_verified()');
      const firstPush = pushSection === -1 ? upPushSection : pushSection;
      expect(firstPush).toBeGreaterThan(-1);
      expect(reassembly).toBeGreaterThan(-1);
      expect(reassembly).toBeLessThan(firstPush);
    }
  });

  it('both: reassembly proof STREAMS into cmp (r7 MINOR — never materializes a second ciphertext copy)', () => {
    for (const src of [UPLOADS, DB]) {
      expect(src).toMatch(/cat "\$\{PARTS\[@\]\}" \| cmp - /);
      expect(src).not.toContain('reassembled.age');
    }
  });

  it('uploads: push/verify loop never decrypts a part (raw compare only)', () => {
    expect(UPLOADS).toContain('cmp -s "$WORK/remote-verify.age" "$CMP_SRC"');
    // per-part age decrypt is undefined — the PUSH LOOP region (from the part
    // loop to the done-mark) must contain no age invocation at all; the
    // header's documented RESTORE recipe is the only place age -d touches parts.
    const loopStart = UPLOADS.indexOf('for PART in "${PARTS[@]}"');
    const loopEnd = UPLOADS.indexOf('# --- 6) mark done');
    expect(loopStart).toBeGreaterThan(-1);
    expect(loopEnd).toBeGreaterThan(loopStart);
    expect(UPLOADS.slice(loopStart, loopEnd)).not.toContain('age -d');
  });

  it('db: per-part push loop carries idempotent skip + recovery overwrite', () => {
    expect(DB).toContain('SKIP part ${IDX}/${N_PARTS}');
    expect(DB).toContain('RECOVERY OVERWRITE');
    expect(DB).toContain("'{message: $msg, sha: $sha, content: $content}'");
  });

  it('db: per-dump ciphertext cache pins ONE ciphertext per dump (age is non-deterministic)', () => {
    expect(DB).toContain('CACHED_ENC="$STATE_DIR/$BASE.age"');
    expect(DB).toContain('REUSING cached ciphertext');
    // cache persists only after the round-trip proof (atomic tmp+mv)
    const rt = DB.indexOf('ROUNDTRIP OK');
    const persist = DB.indexOf('cp "$ENC" "$ENC.cache.tmp"');
    expect(rt).toBeGreaterThan(-1);
    expect(persist).toBeGreaterThan(rt);
  });

  it('both: part naming is .part-NNN-of-MMM (zero-padded 3)', () => {
    expect(UPLOADS).toContain('.part-${SUF}-of-${N_PARTS}');
    expect(DB).toContain('.part-${SUF}-of-${N_PARTS}');
  });

  it('both: 999-part cap fails loud (split -a 3 ceiling)', () => {
    expect(UPLOADS).toContain('-le 999');
    expect(DB).toContain('-le 999');
  });

  it('both: OFFSITE_PART_BYTES override honored with a 4096 floor + integer guard', () => {
    for (const src of [UPLOADS, DB]) {
      expect(src).toContain('PART_BYTES="${OFFSITE_PART_BYTES:-$((64 * 1024 * 1024))}"');
      expect(src).toContain('must be >= 4096');
      expect(src).toContain('*[!0-9]*');
    }
  });

  it('both: header carries the cat|age -d restore recipe', () => {
    expect(UPLOADS).toMatch(/cat koralink-uploads-<stamp>\.tar\.gz\.age\.part-\*/);
    expect(DB).toMatch(/cat koralink-prod-<date>\.sql\.gz\.age\.part-\*/);
    expect(UPLOADS).toContain('| age -d -i');
    expect(DB).toContain('| age -d -i');
  });

  it('db: digest-skip and state marks survive (pushed state written only by the final mark)', () => {
    expect(DB).toContain('SKIP: $BASE already pushed (digest match)');
    expect(DB).toContain("printf '%s  %s\\n' \"$LOCAL_SHA\" \"$BASE\" > \"$DIGEST_FILE\"");
  });

  it('uploads: manifest stays a single small blob (pushed after the parts)', () => {
    const partsPush = UPLOADS.indexOf('for PART in "${PARTS[@]}"');
    const manifestPush = UPLOADS.indexOf('push_verified "$WORK/$ARCHIVE_BASE.manifest.json.age"');
    expect(partsPush).toBeGreaterThan(-1);
    expect(manifestPush).toBeGreaterThan(partsPush);
    // r1 CRITICAL (PR #373): the manifest verifies RAW against its own
    // encrypted file — the third arg (plaintext compare target) must stay
    // empty; a plaintext compare can never match the fetched ciphertext.
    expect(UPLOADS.slice(manifestPush)).toMatch(
      /push_verified "\$WORK\/\$ARCHIVE_BASE\.manifest\.json\.age" "\$MANIFEST_PATH" ""/,
    );
    // and push_verified must document+implement the ciphertext-only compare
    expect(UPLOADS).toContain('local LOCAL_ENC="$1" REPO_PATH="$2" LOCAL_PLAIN="${3:-}"');
  });

  it('db: ciphertext cache pruned after 14 days (state dir does not grow forever)', () => {
    expect(DB).toContain("-name 'koralink-prod-*.age' -mtime +14 -delete");
  });

  it('db: stale-part guard prunes foreign part-sets of the SAME dump before pushing (r2 IMPORTANT)', () => {
    // the guard must run BEFORE the push loop
    const guard = DB.indexOf('stale-part guard');
    const loop = DB.indexOf('for PART in "${PARTS[@]}"');
    expect(guard).toBeGreaterThan(-1);
    expect(loop).toBeGreaterThan(guard);
    // it lists the month dir, matches only this dump's part names, and keeps
    // the current -of-N set
    expect(DB).toContain('.name + " " + .sha');
    expect(DB).toContain('"${BASE}.age.part-"*');
    expect(DB).toContain('*"-of-${N_PARTS}") ;;');
    // a failed prune must fail LOUD (mixed set = corrupt restore glob)
    expect(DB).toContain('stale-part prune FAILED');
    // live-proven run #268: 3 stale -of-3 parts pruned, final remote = one coherent -of-2 set
  });

  it('db: the prune LISTING is fail-safe — transient API failure never reads as nothing-to-prune (r4 IMPORTANT)', () => {
    // no bare `|| true` on the listing capture
    expect(DB).not.toMatch(/--jq '\.\[\] \| \.name \+ " " \+ \.sha' 2>\/dev\/null \|\| true/);
    // 404 (month dir not created yet) = legitimately nothing to prune;
    // anything else retries once, then fails loud
    expect(DB).toContain('HTTP 404');
    expect(DB).toContain('remote listing FAILED twice');
    // the guard sits before the push loop (re-check after the r4 restructure)
    const guard = DB.indexOf('Fail-safe listing');
    const loop = DB.indexOf('for PART in "${PARTS[@]}"');
    expect(guard).toBeGreaterThan(-1);
    expect(loop).toBeGreaterThan(guard);
  });

  it('db: the per-part existence probe is fail-safe too (r6 MINOR — transient failure never reads as absent)', () => {
    expect(DB).toContain('existence probe FAILED twice');
    expect(DB).toContain('printf \'\'   # file genuinely absent');
    // no bare `|| true` on the probe capture
    expect(DB).not.toMatch(/--jq \.sha 2>\/dev\/null \|\| true/);
  });

  it('uploads: manifest success log never claims a remote decrypt (r2 MINOR)', () => {
    expect(UPLOADS).toContain('raw byte-identical (decryptability proven locally by the round-trip check)');
    expect(UPLOADS).not.toContain('REMOTE OK: ${MANIFEST_PATH} decrypts');
  });

  it('uploads: per-archive ciphertext cache mirrors the db policy (r5 IMPORTANT — retry must reuse bytes)', () => {
    expect(UPLOADS).toContain('CACHED_ENC="$STATE_DIR/$ARCHIVE_BASE.tar.gz.age"');
    expect(UPLOADS).toContain('REUSING cached ciphertext');
    // cache persists only after the round-trip proof
    const rt = UPLOADS.indexOf('ROUNDTRIP OK');
    const persist = UPLOADS.indexOf('cp "$WORK/$ARCHIVE_BASE.tar.gz.age" "$WORK/cached.age.tmp"');
    expect(rt).toBeGreaterThan(-1);
    expect(persist).toBeGreaterThan(rt);
    // pruned on the same 14-day policy as db
    expect(UPLOADS).toContain("-name 'koralink-uploads-*.age' -mtime +14 -delete");
  });

  it('both: OFFSITE_PART_BYTES override is capped at MAX_CIPHER_BYTES (r5 MINOR — a >100MB part recreates the old failure)', () => {
    for (const src of [UPLOADS, DB]) {
      expect(src).toContain('[ "$PART_BYTES" -le "$MAX_CIPHER_BYTES" ]');
      expect(src).toContain('a part larger than the GitHub blob limit cannot push');
    }
  });

  it('uploads: skip-push exit carries the part count (operator sees the sharded shape)', () => {
    expect(UPLOADS).toContain('$N_PARTS part(s), remote push skipped');
  });

  it('uploads: fail-shard defined before first use (validation ordering)', () => {
    const def = UPLOADS.indexOf('fail-shard() {');
    const firstUse = UPLOADS.indexOf('fail-shard "OFFSITE_PART_BYTES');
    expect(def).toBeGreaterThan(-1);
    expect(firstUse).toBeGreaterThan(def);
  });
});

describe('P2-470 offsite month-dir stamp anchoring (run #281)', () => {
  // The month dir MUST derive from the artifact's OWN stamp (embedded in the
  // filename), never the run date — a month-boundary retry (archive stamped
  // 12-31 23:59, push landing 01-01) must land on the SAME path the original
  // push used, or restore lookups by name miss the parts and the stale-part
  // prune (scoped to one month dir) leaves the old parts forever.
  // History: db's fixed-offset extraction was off by two for EVERY real dump
  // name ('koralink-prod-…' = 14-char prefix, 'koralink-staging-…' = 16), so
  // the case-guard silently fell back to the run date EVERY run — the
  // documented guarantee never engaged. Regex extraction is prefix-length
  // agnostic; offsets silently break when a prefix changes length.

  it('both: no fixed-offset stamp arithmetic — regex extraction only', () => {
    // Ban the whole class, not just the historical literals (PR-Agent r1 MINOR,
    // run #281): ANY substring arithmetic on the artifact-name vars recreates
    // the run-date-fallback bug the next time a name prefix changes length.
    // (Substring arithmetic on YM_STAMP itself is fine — it operates on the
    // regex-extracted stamp, not the filename.)
    expect(UPLOADS).not.toMatch(/\$\{(?:BASE|ARCHIVE_BASE):[0-9]+:[0-9]+\}/);
    expect(DB).not.toMatch(/\$\{(?:BASE|ARCHIVE_BASE|ENC):[0-9]+:[0-9]+\}/);
    for (const src of [UPLOADS, DB]) {
      expect(src).toContain("grep -oE '20[0-9]{6}'");
      expect(src).toContain('YM_STAMP=');
    }
  });

  it('both: the validated run-date fallback guard is retained (defense in depth)', () => {
    for (const src of [UPLOADS, DB]) {
      expect(src).toMatch(
        /case "\$YYYY\$MM" in \[0-9\]\[0-9\]\[0-9\]\[0-9\]\[0-9\]\[0-9\]\) ;; \*\) YYYY="\$\(date -u \+%Y\)"; MM="\$\(date -u \+%m\)" ;; esac/,
      );
    }
  });

  it('db: stamp extraction sits inside the dump-date section (after the P2-452 comment, before push_part_fresh)', () => {
    const anchor = DB.indexOf('month-boundary retry must land on the same path the original push used');
    const extraction = DB.indexOf('YM_STAMP=');
    const pusher = DB.indexOf('push_part_fresh() {');
    expect(anchor).toBeGreaterThan(-1);
    expect(extraction).toBeGreaterThan(anchor);
    expect(pusher).toBeGreaterThan(extraction);
  });

  it('uploads: stamp extraction sits at the month-dir assignment (after the live skip-push exit, before ARCHIVE_PATH)', () => {
    const skipExit = UPLOADS.indexOf('if [ "$SKIP_PUSH" = "1" ]; then');
    const extraction = UPLOADS.indexOf('YM_STAMP=');
    const archivePath = UPLOADS.indexOf('ARCHIVE_PATH="${REMOTE_DIR}/${YYYY}/${MM}/');
    expect(skipExit).toBeGreaterThan(-1);
    expect(extraction).toBeGreaterThan(skipExit);
    expect(archivePath).toBeGreaterThan(extraction);
  });

  it('uploads: EXACTLY ONE skip-push exit block (dead duplicate block removed — run #281 Reviewer A)', () => {
    expect(UPLOADS.split('if [ "$SKIP_PUSH" = "1" ]; then').length - 1).toBe(1);
  });

  it('uploads: the live skip-push exit carries the part count (operator sees the sharded shape)', () => {
    expect(UPLOADS).toContain('$N_PARTS part(s), remote push skipped');
  });
});

describe('P2-498 uploads push ladder + stale-set prune (run #283)', () => {
  // The db script's push ladder (remote_sha_of → byte-identical SKIP →
  // RECOVERY OVERWRITE with the current remote sha → sha-less fresh PUT) was
  // never ported when uploads went sharded in PR #373: push_blob() did a blind
  // Contents PUT with no `sha`, so ANY retry of an already-pushed blob
  // (network blip mid-run, timer retry, operator re-run) 422'd with
  // "sha wasn't supplied" and the nightly failed hard. Reviewer A run #282
  // CRITICAL, parent-verified, ported run #283 — same pins as the db block.

  it('uploads: push_blob carries the recovery-overwrite sha (idempotent PUT body)', () => {
    expect(UPLOADS).toContain('EXISTING_SHA="${3:-}"');
    expect(UPLOADS).toContain("'{message: $msg, sha: $sha, content: $content}'");
  });

  it('uploads: push_verified walks the ladder — sha-probe → SKIP (return 0) → RECOVERY OVERWRITE → fresh PUT', () => {
    const fnStart = UPLOADS.indexOf('push_verified()');
    expect(fnStart).toBeGreaterThan(-1);
    // PR-Agent r1 on PR #407: a renamed/removed 'IDX=0' anchor would make
    // indexOf return -1 and slice(fnStart, -1) silently span the whole file,
    // degenerating this boundary assertion into an unbounded whole-file match
    // — fail loud on the anchor instead.
    const bodyEnd = UPLOADS.indexOf('IDX=0', fnStart);
    expect(bodyEnd).toBeGreaterThan(fnStart);
    const body = UPLOADS.slice(fnStart, bodyEnd);
    expect(body).toContain('remote_sha_of');
    expect(body).toContain('RECOVERY OVERWRITE');
    // the skip path must NEVER fall through to a PUT — return 0 on byte-identical
    expect(body).toMatch(
      /if \[ -n "\$EXISTING_SHA" \] && verify_remote_raw "\$EXISTING_SHA" "\$LOCAL_ENC"; then\n    log "SKIP[^\n]*"\n    return 0\n  fi/,
    );
  });

  it('uploads: remote_sha_of is fail-safe — transient API failure never reads as absent (r6 port)', () => {
    expect(UPLOADS).toContain('remote sha lookup FAILED twice');
    expect(UPLOADS).toContain("printf ''   # file genuinely absent");
    // no bare `|| true` on the probe capture
    expect(UPLOADS).not.toMatch(/--jq \.sha 2>\/dev\/null \|\| true/);
  });

  it('uploads: the skip probe fetches through the git/blobs endpoint (charset-safe, D-20261207-03)', () => {
    expect(UPLOADS).toContain('git/blobs/$1');
  });

  it('uploads: stale-set prune sits BEFORE the push loop with a fail-safe listing (r2+r4 port)', () => {
    const guard = UPLOADS.indexOf('stale-set prune, ported from the db script');
    const loop = UPLOADS.indexOf('for PART in "${PARTS[@]}"');
    expect(guard).toBeGreaterThan(-1);
    expect(loop).toBeGreaterThan(guard);
    // lists the month dir, matches only THIS archive's part names, keeps the current -of-N set
    expect(UPLOADS).toContain('.name + " " + .sha');
    expect(UPLOADS).toContain('"${ARCHIVE_BASE}.tar.gz.age.part-"*');
    expect(UPLOADS).toContain('*"-of-${N_PARTS}") ;;');
    // a failed prune must fail LOUD (mixed set = corrupt restore glob)
    expect(UPLOADS).toContain('stale-part prune FAILED');
    // 404 (month dir not created yet) = legitimately nothing to prune;
    // anything else retries once, then fails loud
    expect(UPLOADS).toContain('HTTP 404');
    expect(UPLOADS).toContain('remote listing FAILED twice');
  });

  it('uploads: EVERY ciphertext PUT lives inside push_blob (parts + manifest all ride the ladder)', () => {
    const fnStart = UPLOADS.indexOf('push_blob() {');
    const fnEnd = UPLOADS.indexOf('remote_sha_of()');
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    for (const m of UPLOADS.matchAll(/gh api --method PUT/g)) {
      expect(m.index).toBeGreaterThan(fnStart);
      expect(m.index).toBeLessThan(fnEnd);
    }
    // and the manifest push goes through push_verified like the parts
    const partsPush = UPLOADS.indexOf('for PART in "${PARTS[@]}"');
    const manifestPush = UPLOADS.indexOf('push_verified "$WORK/$ARCHIVE_BASE.manifest.json.age"');
    expect(manifestPush).toBeGreaterThan(partsPush);
  });

  it('uploads: the dead contents-endpoint verify helper is GONE (charset-transcode class, Reviewer A #283)', () => {
    expect(UPLOADS).not.toContain('verify_remote_blob');
    expect(UPLOADS).not.toContain('remote.plain');
  });
});
