# Run #283 — P2-498 uploads-offsite push ladder — Gate 0 Retrospective

## Area audit (what the cycle touches)

Item: **P2-498** — `scripts/uploads-offsite-push.sh` push path lacks the db script's
skip/recovery ladder + stale-set prune. Reviewer A run #282 CRITICAL, parent-verified
by code read before this cycle (blind Contents PUT at :375-388; parts loop + manifest
both ride it; `verify_remote_blob` dead on the known-bad contents endpoint; no stale-set
prune at all in uploads).

Recent commit pattern in the touched area (all clean, conventional, PR-flow):
- `ea7802ba` PR #406 (P2-497 deploy publishing) + hotfixes `de50e6ae`/`ad7b23af`
- `809a8272` PR #373 (P2-452 sharded push — introduced the twin divergence)
- `60db976a`-class nightly pushes (timer fires, logs clean)

fix:feat ratio healthy (no reactive fix loop in this area; P2-498 is a designed port,
not a regression chase).

## Reviewer findings folded into scope (run #283 review phase)

- Reviewer A CONFIRMED the boarded claim + expanded it: (a) manifest blob rides the
  same blind PUT — must be covered by the ladder; (b) uploads has NO stale-set prune
  (db has fail-safe listing at :289-335); (c) `verify_remote_blob` is dead code on the
  charset-transcoding contents endpoint — delete.
- Reviewer A's cache-desync concern was DISPROVEN by parent code read: the ciphertext
  cache persists on the MISS path too (`uploads:302` cp→mv after the round-trip), so
  the cache always decrypts to this archive; recovery overwrite re-pushes byte-identical
  bytes. No cache invalidation needed. (Proven again live in the drill: the recovery
  branch fired with the cache present.)
- Reviewer A IMPORTANT on `deploy-staging.sh:158` (missing-sync warn) judged SAFE-FALLBACK
  by parent read: the timer units exec the SHARED-CHECKOUT copy; a missing lane copy
  keeping the shared script IS the safe direction (stale, not broken). Folded as a scope
  note into P2-500 rather than a behavior change mid-cycle.
- Reviewer B: P2-499 admin offline-guard list corrected 8 → 12 pages (board updated);
  admin tree CLEAN (no Abdullah in-flight work) — snapshot in the run report.

## Design decisions (contract)

1. Ladder lives INSIDE `push_verified` (the single push primitive every ciphertext blob
   passes through — parts AND manifest), not in the call loops: one implementation, both
   surfaces covered by construction.
2. `push_blob` gains an optional 3rd arg (existing sha) — recovery overwrite carries the
   CURRENT remote sha; the sha-less branch is the first-push path, unchanged shape.
3. `remote_sha_of` ported verbatim semantics from db (404 = absent; transient failure
   retries once then FAILS LOUD — never reads as absent).
4. `verify_remote_raw` (skip probe) fetches through `git/blobs` (charset-safe per
   D-20261207-03). A flaky skip-probe degrades to a recovery overwrite (re-push +
   re-verify), never to a false SKIP.
5. Stale-set prune ported before the push loop, scoped to THIS archive's part names
   (`${ARCHIVE_BASE}.tar.gz.age.part-*` ≠ `-of-${N_PARTS}`), fail-safe listing (404 =
   first push, legit; anything else retries once then fails loud), failed prune fails
   loud.
6. Dead `verify_remote_blob` deleted (last known-bad-endpoint primitive in the tree).
7. Tripwire pins land in `apps/api/src/database/offsite-sharded-push.spec.ts` (new
   P2-498 describe block, 7 pins — mirrors the db ladder pins).

## Drill design (live verification, all four branches)

`STAMP` is run-time minted (`date -u`), so a natural nightly re-run never revisits a
base — the ladder engages on operator/timer re-runs and mid-run retry resumes. The drill
pins the stamp via a sed'd copy (only diff from the committed script), isolated state dir
(`/tmp/run283-rehearsal-state`) + drill label (never touches the nightly's state), real
buckets fetch + real GitHub API pushes into a drill month dir:

1. Run 1 fresh: sha-less PUTs (part `f4d099ad`, manifest `3f932b0e`) → remote-verified.
2. Negative control: blind PUT (old code shape) against the existing part path →
   `422 "sha wasn't supplied"` — the exact old failure, proven real.
3. SKIP probe harness: `remote_sha_of` (40-char sha) + `verify_remote_raw` byte-identical
   on the cached ciphertext → return 0, no PUT.
4. Run 2 (cache-miss re-encrypt → differing bytes): RECOVERY OVERWRITE ×2 (carrying the
   current remote shas `d940838b`/`6e8baa1f`) → re-verified — the old script 422-dead
   exactly here.
5. Stale part planted (`-of-9` foreign set, commit `5a1bbbe8`) → Run 3: `PRUNED stale
   remote part …part-005-of-9` + recovery overwrites → final remote dir = exactly the
   current `-of-1` set.
6. Drill artifacts deleted from the backup repo after the drill (rehearsal data must not
   persist in the owner's backup repo); local drill state removed.

## Verdict

Proceed to Gate 4 (already executed — vertical slice = one item, one PR). Scope stayed
inside the boarded row + reviewer-confirmed angles; no admin surface, no schema, no
migration.
