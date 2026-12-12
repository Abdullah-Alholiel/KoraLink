# Run #268 — Gate 0 Retro + Program Design: P2-452 offsite archive ceiling

## Gate 0 — Retro (area audit)

**Area:** `scripts/uploads-offsite-push.sh` + `scripts/db-offsite-push.sh` (nightly offsite
backup pipeline, timers 04:47Z / 03:20Z).

- P2-452 (Reviewer A run #259, twin found run #263): both scripts `fail()` when the archive
  ciphertext exceeds `MAX_CIPHER_BYTES` (95 MB, GitHub 100MB blob-limit guard) — the first
  ~50 venue photos (B7) or a growing prod dump silently turns the nightly backup RED with
  a "shard/retention needed" message and NO implementation behind it.
- Prior art in-tree: `db-backup-floor.spec.ts` (dump-quality floor pins),
  `db-offsite-body-builder.spec.ts` (binary-safe push pins) — the tripwire convention this
  build extends.
- Worker-request ledger (Gate 0 step 0): ALL recorded worker requests verified BUILT this
  run (D-20261114-02 mailer port run #207; D-20261115-03 createRequire run built; D-20261118-02
  PR #283; D-20261121-01 PR #330; D-20261121-06 atomic writes run #221; D-20261122-04 PR #290).
- Launch-plan F-items: all DONE or owner-waiting; t_2b34eebe's three sub-items verified BUILT
  in code (login `-mt-16` removed `login/page.tsx:300-309`; admin email-clamp latched
  `admin login/page.tsx:71-82`; payment heading state machine `wallet/topup/callback/page.tsx:54,210-219`)
  — release-session plan §6 was stale; no rebuild needed.

## Gates 1-3 — Program Design (compact)

**Problem:** a fixed 95 MB single-blob ceiling is a time bomb — it hard-fails the backup
exactly when data growth makes backups matter most.

**Shape chosen: encrypt-then-split (byte-range parts).**
- The ciphertext is produced EXACTLY as today (all existing checks unchanged: round-trip
  decrypt, manifest/ canary restore checks).
- The WHOLE ciphertext splits into `PART_BYTES` (default 64 MB, env `OFFSITE_PART_BYTES`,
  floor 4096) byte-range parts via `split -b -d -a 3` → `.part-000`, `.part-001`, …
- Each part is pushed as `<original-path>.part-NNN-of-MMM` and remote-verified (raw
  byte-compare; the crypto integrity is proven locally on the whole, not per part — an age
  decrypt of a mid-stream slice is undefined).
- A LOCAL reassembly proof (`cat parts in order | cmp` against the verified ciphertext)
  runs BEFORE any push — the restore path is proven with the exact bytes that get pushed.
- The 95 MB guard stays, demoted from FAIL to a loud NOTE (parts make it non-fatal).
- Restore: `cat <file>.age.part-* | age -d -i <key> > <file>` (zero-padded suffixes keep
  glob order = numeric order).
- db script: digest-skip + per-part recovery-overwrite semantics preserved (each part
  checked/overwritten independently with its own remote sha).

**Exact contracts:**
- Part naming: `$REMOTE_BASE.part-${NNN}-of-${MMM}` (NNN zero-padded 3; MMM total).
- Guard: parts ≤ 999 (split -a 3); exceeding = fail loud (640 GB+ archive is not a shardable
  accident, it is a design conversation).
- State marks (last-archive / last-success / digest) written ONLY after ALL parts push+verify.
- Manifest (uploads) stays a single small blob, unchanged.

**i18n:** none (shell scripts). **Observability:** log lines carry part counts
(`PUSHED ... (part i/N)`), NOTE line when multi-part engages.

**Tests (new `apps/api/src/database/offsite-sharded-push.spec.ts`):** static pins on both
scripts — split mechanics present, old hard-fail string GONE, per-part loop + raw-verify
mode, per-part recovery overwrite (db), local reassembly proof before push, restore-doc
`cat` line in headers, `MAX_CIPHER_BYTES` retained, `OFFSITE_PART_BYTES` override honored.
Plus a REAL local smoke: `UPLOADS_OFFSITE_SKIP_PUSH=1 OFFSITE_PART_BYTES=10240` run of the
uploads script (tiny real buckets) → 3 parts, reassembly proof green, round-trip green.

**Rollback:** revert the one commit; timers keep running the previous script (self-contained).
