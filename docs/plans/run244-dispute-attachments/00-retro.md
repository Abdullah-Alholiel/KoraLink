# Run #244 — Dispute Evidence Attachments — Gate 0 Retro + Program Design (compact)

**Cycle:** lane/run244-dispute-attachments · item: mirror t_62d1ce47 / board P1 (dispute
evidence attachments, Reviewer B run #241). Mode: zeroshot Claude lane (claude `max`,
loggedIn) with parent reconciliation + REAL gates in the lane tree.

## Gate 0 — Retro (area audit)
- Dispute evidence today: jsonb `evidence` array of TEXT entries ({action, reason, by, at});
  atomic append helpers: matches.service.ts:4713 (P2-139, FOR UPDATE + status predicate) and
  admin/disputes.service.ts:662 (admin writes deliberately skip the status predicate).
- Creation path: createDispute (matches.service.ts:4580) — attach-to-existing (lock+append)
  or fresh insert guarded by partial unique index `disputes_open_uidx` + onConflictDoNothing.
- Media lane precedent: media.controller (venues PUBLIC serve, avatars PUBLIC serve), magic-byte
  sniffing only, StorageService = common/ port (hex-clean), StorageNotConfiguredError → typed 503.
- Sibling debt noted: admin copy at :662 lacks the status predicate deliberately (admin path) —
  not part of this slice.
- Worker requests (DECISIONS.md rows 57/58/71/73) premise-checked: all four ALREADY BUILT
  (restore-drill doc PROVEN run #209; keep-warm createRequire; dev-login prod guard; atomic
  backup tmp+trap+floor-4096). Strix: not due (Dec 1–3 window opens tomorrow; Nov 30 is out).
- Tech-debt ledger: family of idempotent small items — none blocking this slice.

## Gate 1 — Product spec
- **Problem:** a player disputing pitch_condition / unrecognized_charge cannot attach photo or
  transaction-proof evidence — admins judge money disputes on text alone.
- **User story:** as a player filing a dispute I attach up to 3 proof images; as an admin I see
  them on the dispute detail page; as any authenticated user I can VIEW them only when
  authenticated (they are proof-of-money images — private-ish).
- **Scope:** ReportDisputeSheet (5-category sheet) gains the attach section; AppealSheet stays
  text-only (host-initiated auto-open; player appeal attach = follow-up slice); admin detail page
  renders thumbnails.
- **Success criteria:** foreign-path reject 400; >3 paths 400; 3MB cap enforced client+server;
  GET requires auth; EN+AR parity; build+tests green.
- **Out of scope:** dispute attachments on AppealSheet, admin upload of attachments, PDF support,
  attachments after creation (append-path), storage quota accounting.

## Gate 2 — Architecture
- DB: **no migration** — evidence jsonb array gains entries {action:'attach', paths:[...], at}.
- Storage: StorageService gains dispute half — venues bucket, key prefix `disputes/<disputeId>/…`,
  managed-path `/media/disputes/<disputeId>/<uploadId>.<ext>`; bucket-resolution extension so
  /media/disputes/* → venues bucket and bucket-pinning keeps prefixes isolated. Cap 3MB
  (MAX_DISPUTE_BYTES). No new bucket (creation 403s on the S3 creds; weed shell needs a toml
  scaffold — owner-optional follow-up).
- API: MediaService.uploadDisputeAttachment (roster-or-admin authz via match_players), MediaController
  POST /media/disputes?disputeId= + auth-gated GET /media/disputes/* (30/min/IP). DTO gains
  evidencePaths (≤3, server-side managed-path validation, 400 foreign paths BEFORE any write).
  createDispute appends {action:'attach', paths, at} atomically; findMyDispute response gains
  evidence_count (additive).
- PWA: ReportDisputeSheet attach section (≤3 files, 3MB client guard, thumbnails+remove, upload
  on submit after dispute creation using the returned dispute id); useOpenDispute/useAppeal
  mutation signature extended; fetcher already passes FormData.
- Admin: disputes/[id] renders attach entries as thumbnails (click-to-open).
- i18n: PWA dispute ns + admin hq.dispute.attachments, EN+AR, parity.
- Observability: upload failures classified via error-classify; storage config gap = typed 503
  (same as venue/avatar halves); captureError on PWA upload failure.

## Gate 3 — Contract verification checklist
- [x] Mutation shape: createDispute already returns the full populated object (toMyDispute);
      append paths run in the SAME atomic style as the appeal entry (P2-139 lock + status predicate).
- [x] Frontend types accept the JSON: MyDispute + evidence_count additive; admin parseEvidence
      extended to carry paths.
- [x] Adapters: none new (paths flow inside the existing evidence array; no new API shape).
- [x] No silently-undefined fields: evidence_count always present (number).
- [x] i18n keys exist EN+AR both apps (parity pinned by existing tripwires + this run's greps).
- [x] GET /media/disputes/* guard = JwtCookieAuthGuard (proof images are not public).
- [x] No schema.ts/migration changes (Phase 4.5 zero-migration slice).
