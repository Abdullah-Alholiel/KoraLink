# Run #283 — P2-498 — Program design (Gates 1-3 compact)

## Problem
`scripts/uploads-offsite-push.sh` (the nightly uploads offsite backup) pushes its
ciphertext blobs (archive parts + manifest) with a BLIND GitHub Contents PUT — no
`sha`. Any retry against an already-pushed blob (network blip mid-run, timer retry,
operator re-run) fails with GitHub `422 "sha wasn't supplied"` and the nightly
fails hard. The db twin (`db-offsite-push.sh`) has the full idempotent ladder +
stale-set prune; the uploads twin diverged when PR #373 sharded it. Nightly backups
failing exactly when a retry matters most = the backup is not trustworthy at
disaster-recovery time. (Reviewer A run #282 CRITICAL; negative control proven
LIVE this run: blind PUT → 422.)

## User story
As the operator, when the nightly uploads offsite push retries after a partial
failure, it completes idempotently: already-pushed blobs SKIP, corrupted remote
blobs are recovered by overwrite, foreign stale part-sets are pruned before the
push, and the run ends `UPLOADS OFFSITE OK` with remote-verified bytes — never a
422 death.

## Scope
IN: uploads-offsite-push.sh push path (ladder + prune + dead-helper removal),
spec tripwire pins, live drill evidence.
OUT: db script (already correct), timer units (untouched — ExecStart paths
unchanged), deploy-staging.sh sync loop (warn-continue judged safe-fallback;
loudness note folded into P2-500), ciphertext cache (disproven desync concern —
cache persists on the miss path at :302).

## Architecture delta
No app code, no schema, no migration, no env change. Shell-only:
- `push_blob(local, repo_path, existing_sha?)` — optional sha → recovery-overwrite PUT body
- `remote_sha_of(repo_path)` — fail-safe sha probe (404=absent, retry-once-then-fail)
- `verify_remote_raw(blob_sha, local)` — git/blobs charset-safe raw compare
- `push_verified` — walks the ladder, single implementation for parts AND manifest
- stale-set prune block before the push loop (fail-safe listing)
- `verify_remote_blob` (dead, contents-endpoint) DELETED
Header pipeline description updated to document steps 6/7 truthfully.

## Exact shapes
- Fresh PUT body: `{message, content}`; recovery PUT body: `{message, sha, content}` —
  jq reads only the base64 OUTPUT (pure ASCII), never raw ciphertext (U+FFFD lesson).
- Skip log line: `SKIP: <repo_path> exists, raw byte-identical` (return 0).
- Recovery log lines: `remote blob differs/corrupt — RECOVERY OVERWRITE (remote sha …)`
  → `RECOVERY OVERWRITE DONE: commit …`.
- Prune log line: `PRUNED stale remote part <name>`; failure: `stale-part prune FAILED
  for <name> — …` exit 1.
- Listing failure: `remote listing FAILED twice (<dir>) — …` exit 1.
- Probe failure: `remote sha lookup FAILED twice for <path> — …` exit 1.

## TS signatures
None (shell-only). Tripwire pins are static source assertions in
`apps/api/src/database/offsite-sharded-push.spec.ts` (new `P2-498` describe, 7 pins).

## i18n keys
None (no user-facing surface).

## Gate 3 contract verification checklist
- [x] Every ciphertext PUT lives inside `push_blob` (pin-enforced: regex scan of
      `gh api --method PUT` occurrences bounded to the function body) — parts AND
      manifest ride the ladder.
- [x] Skip path can never fall through to a PUT (pin-enforced regex on the
      `return 0` guard shape).
- [x] Transient API failure never reads as "absent"/"nothing to prune"
      (fail-safe pins: `FAILED twice` strings, no bare `|| true` on probes).
- [x] Skip probe + final verify both fetch through `git/blobs` (charset-safe,
      D-20261207-03) — dead contents-endpoint helper deleted (pin).
- [x] Prune ordering: BEFORE the push loop (pin), scoped to this archive's names,
      current `-of-N` kept, failed prune fails loud (pin).
- [x] No schema/migration → no journal/snapshot work; `drizzle-migration-journal`
      specs unaffected.
- [x] i18n: N/A.
