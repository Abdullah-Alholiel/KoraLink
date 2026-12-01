# Run #247 item 2 — P2-428 dispute-evidence upload cap + orphan reaper

## Gate 0 (retro, scoped to the touched area)
Run #244 shipped dispute-evidence attachments (PRs #323/#324) with the ≤3 ATTACH cap under the
dispute row lock; Reviewer A (#245) + the board row P2-428 flagged the UPLOAD path storing
unlimited objects per dispute (route throttle 10/min is unbounded over time) and never-attached
objects orphaned forever. Recent commits in the area: 816792aa/7cdb974b (P1-78). Evidence
entries are the dispute's source of truth for attachments (DECISIONS.md 2026-11-30).

## Gates 1–3 (compact)
- **Scope:** StorageService gains a prefix LIST (ListObjectsV2, SigV4-signed, paginated,
  fail-open) + a per-dispute stored-object ceiling `MAX_DISPUTE_UPLOAD_OBJECTS = 12` enforced in
  `putDisputeAttachment` (idempotent same-content PUT exempt — same sha256 key). MediaService
  maps the cap error → 409 with actionable copy; a daily scheduler (06:27 UTC, distinct minute)
  reaps objects of TERMINAL disputes (resolved/rejected) past `ORPHAN_GRACE_HOURS = 72`,
  evidence-anchored (a dispute with ANY attach entry newer than the grace cutoff is spared;
  age alone never deletes).
- **Out of scope:** owner-auditable disposition of reaped objects (could add later if wanted);
  bucket-level prefix sweep for rows deleted outright (the reaper keys on rows; row-cascade
  deletes leave prefix residue that the cap tolerates and the daily sweep of LIVE disputes
  never touches — documented residual).
- **Contracts:** upload returns `{path, bytes}` unchanged; new failure = 409 with copy
  "Too many evidence images stored for this dispute (max 12)…". PWA surfaces it via the
  dispute-errors copy path already wired in P2-413 (413 falls back to validation bucket).

## Rollback
Revert the squash commit. No schema/migration/config change (S3 list uses existing creds).
