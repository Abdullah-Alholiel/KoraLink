# Run #258 — uploads-offsite (D-20261206-02) — Gates 0-3

## Gate 0 — Retrospective (compact)

- **Pick basis:** D-20261206-02 is the oldest unbuilt Life-OS WORKER request
  (DECISIONS.md:137 — created 2026-12-06; D-20261206-01 built run #257 PR #354).
  Notepad directive's "primary pick P2-448" was already MERGED run #257 (PR #353) —
  stale directive, superseded per the launch-first + worker-request rules.
- **Area audit:** only the DB is backed up today (db-backup-prod.sh 03:20 UTC +
  db-offsite-push.sh → GitHub ciphertext). First venue photo lands unbacked (worker
  request's words: "only the database is backed up; first venue photo would be
  unprotected"). Storage = SeaweedFS S3 on 127.0.0.1:8333
  (koralink-storage.service, live 1mo11d), buckets `koralink-venues` +
  `koralink-avatars` (apps/api/.env S3_*; .env.example:155-167).
- **Recent commits in the backup lane:** PR #321 (db offsite body builder fix),
  PR #286 (atomic nightly prod backup), PR #344 (release-preflight + watchdog §6).
- **Reviewer A (this run):** 1 real P2 (admin venues `startEdit()` unhandled
  rejection — different lane, boarded not built here); standing bug classes clean;
  hex clean; i18n parity clean on all three recent PRs.
- **Service snapshot:** API/PWA/admin active, health 200; Sentry 24h no new
  signatures (quota/failed-query clusters = stale retired Render/Neon path,
  marked obsolete 12-03; web errors = owner-gated funnel outage).

## Gate 1 — Product spec (compact)

**Problem:** uploaded venue photos and player avatars live only in the VPS
SeaweedFS data dir. A disk loss loses every venue photo with no offsite copy.
The DB dump alone does not restore the photos (object keys persist in rows;
bytes don't).

**User story:** as the operator, I get a nightly age-encrypted archive of both
upload buckets pushed to the same private GitHub backup repo as the DB dump,
with a proven restore path and a watchdog freshness alarm — so B7 (venue
photos) is not a single-disk outage away from being lost.

**Scope:** IN — `scripts/uploads-offsite-push.sh` (list → download → tar.gz →
age-encrypt → decrypt-verify → push → remote-verify → digest mark),
`scripts/uploads-offsite-freshness.sh` (watchdog §8d state read),
`scripts/uptime-watchdog.sh` §4c-bis, systemd `koralink-uploads-offsite`
.service/.timer (daily 04:47 UTC, after the 04:00 DB offsite slot),
.env.example `UPLOADS_OFFSITE_*` block. restore_test = a throwaway download of
the remote object + decrypt + tar listing + canary put/get/delete of a
marked test object in a scratch prefix, then scratch restore into a temp dir.
OUT — no API/PWA/admin code changes; no retention/rotation (ciphertexts are
~460K today; shard only when >95MB); no owner keys (reuses the DB offsite
age keypair + GH_BACKUP_REPO).

**Success criteria:**
1. A manual run against the REAL buckets ends `UPLOADS OFFSITE OK` with a
   remote-verified decrypt.
2. The restore test round-trips a canary object (put → archive → restore-test
   → byte-identical).
3. `bash -n` clean on all three scripts; watchdog §4c-bis reachable and
   reports the right state (disabled/OK/RED/AMBER).
4. Timer enabled (service state file marks pushed) — CI and gates green.

## Gate 2 — Architecture (compact)

Data flow: SeaweedFS S3 (127.0.0.1:8333) → boto3 list/get (python3 stdlib +
boto3, ALREADY on the VPS, 1.42.89 — verified live this run) → tar.gz (tmpdir)
→ age encrypt (same keypair as the DB offsite; private key never leaves the
VPS) → decrypt round-trip byte-compare → `gh api` Contents PUT (base64 outside
jq — the run-#247 lesson is inherited by construction) → raw re-fetch →
decrypt → per-object sha256 compare (the MANIFEST sha, not the archive sha) →
restore test (canary put/get/delete + temp-dir extraction) → digest mark +
last-success.

Files changed (all NEW except watchdog + .env.example):
| File | Change |
|---|---|
| scripts/uploads-offsite-push.sh | new — the pipeline above |
| scripts/uploads-offsite-freshness.sh | new — RED/AMBER off the state file |
| scripts/uptime-watchdog.sh | §4c-bis block mirroring §4c |
| .env.example | `UPLOADS_OFFSITE_*` doc block |
| ~/.config/systemd/user/koralink-uploads-offsite.{service,timer} | new units (runtime side, not committed to the repo — matches the existing db-offsite units pattern) |

Risks: SeaweedFS list pagination (use ContinuationToken loop); large-object
base64 (objects are small — photos; archive stays under the 100MB blob cap;
fail loud when over); mid-run mutation (manifest sha = source of truth for
verify, archive is a snapshot); flock single-flight (same as the DB script).

## Gate 3 — Program design (compact)

**Script contract (exit codes / markers):**
- `UPLOADS OFFSITE OK: <n> objects, <bytes> archive, remote-verified` on success
- `UPLOADS OFFSITE SKIP: <reason>` (digest match / another run holds the lock)
- `UPLOADS OFFSITE FAIL: <reason>` → exit 1
- Env/paths: `S3_ENDPOINT` `S3_BUCKET_VENUES` `S3_BUCKET_AVATARS`
  `S3_ACCESS_KEY` `S3_SECRET_KEY` from `apps/api/.env` (or `UPLOADS_S3_ENV_FILE`
  override); `GH_BACKUP_REPO` from the shared offsite.env; `age` at
  /home/ubuntu/.local/bin/age; state under
  `/home/ubuntu/backups/koralink-uploads/.offsite/` (digest file =
  `manifest.sha256`, `last-success`); test seams `UPLOADS_OFFSITE_STATE_DIR`,
  `UPLOADS_OFFSITE_SKIP_PUSH=1` (everything but the push, for CI-free
  verification), `UPLOADS_OFFSITE_RESTORE_TEST=0` (default 1).
- Remote layout: `<GH_BACKUP_REPO>` `uploads/YYYY/MM/koralink-uploads-<ts>.tar.gz.age`
  + `uploads/YYYY/MM/koralink-uploads-<ts>.manifest.json.age` (manifest also
  encrypted: object keys are user content paths — PDPL-minimizing).
- Restore test: (a) canary — PUT `__restore_test/<stamp>` marker object into
  koralink-venues scratch prefix, delete after byte-assert; (b) extraction —
  tar -tzf the decrypted archive lists ≥1 entry and the temp-dir extract
  round-trips the manifest's recorded per-object sha256 for ≥1 sampled object.
- Freshness script: reads
  `/home/ubuntu/backups/koralink-uploads/.offsite/last-success`; RED never /
  >48h, AMBER >26h (same thresholds as offsite-freshness.sh); prints nothing
  when healthy-but-fresh (watchdog prints OK).

**i18n:** none (ops lane, no UI).

**Verification gates:** bash -n ×3 · shellcheck-equivalent manual pass (set -euo
pipefail, quoted) · live run with `UPLOADS_OFFSITE_SKIP_PUSH=1` first (proves
list/download/encrypt/decrypt/restore-test against the REAL buckets without a
remote write) · then one REAL push (ciphertext to the owner's backup repo —
same repo the DB dumps already land in, so the destination is owner-authorized
by prior use) · watchdog unit re-run (§4c-bis line) · root turbo gate
(--concurrency=1) to prove the repo still builds clean.

**Rollback:** delete the pushed remote object (git-revert-equivalent: the
Contents PUT creates a commit — `gh api` DELETE reverses it); disable the
timer; no app code touched, so no build-surface rollback exists.
