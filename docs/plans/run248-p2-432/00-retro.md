# Run #248 — Gate 0 Retro + Program Design (P2-432)

## Gate 0 — Retro (audit before build)

**Step-0 worker requests (DECISIONS.md):** all 7 tracked requests BUILT — D-20261128-04 (plan refresh),
D-20261129-01/-02 (cutover docs + backup floor, PR #315), D-20261130-01 (proof run #245),
D-20261130-02 (lawyer package, PR #325 — `docs/legal/lawyer-package/` 11 files verified on disk),
D-20261201-01/-02 (support constant + offsite guard, PR #327). **Launch-first line: no F-item
buildable** (production plan §2: F7-rest→O1 session, F8→A4/O0, F10→A6 — all owner-gated).

**Admin state check:** N/A — item touches `apps/api/modules/media` + PWA disputes only; no
`apps/admin` or partner-module files in scope, tree clean there.

**Recent-cycle audit:** PRs #327/#328 (run #247) touched exactly this area. `git diff d4ada53d..HEAD
-- apps/api/src` = EMPTY (no drift since). PR-Agent r3 (run #247) flagged the residual: a LIVE
dispute at the 12-object ceiling has no self-service removal — the 409 points at support.

**Review phase (both reviewers returned <2 min):**
- Reviewer A: 0 CRITICAL / 0 IMPORTANT. MINOR-1 (ADOPTED): sequential evidence upload leaves
  already-uploaded S3 objects orphaned on mid-loop failure (reaper covers terminal disputes only)
  → rollback rides THIS slice. MINOR-2/3 noted (attach-then-fail flow softened by refetch;
  sync-comment tripwire = documented follow-up, no row).
- Reviewer B: run-#247 claims VERIFIED (cap constant actually lives at
  `storage.service.ts:40` — location correction vs the board row; enforcement + reaper + scheduler
  + SigV4 sort all confirmed). P0 "upload-cap state invisible until 409" + P1 "attachHint missing"
  → **claims≠facts: P2-431 REFUTED** — `dispute.attachHint` exists (en/ar.json:1348), rendered at
  ReportDisputeSheet.tsx:274 under the picker, test-pinned (attach.test.tsx:61). Reviewer B and
  run #247's premise both missed the existing key. What REMAINS real from B's P0: the cap error
  surface (409 copy says "contact support" with no self-service action) — addressed by this slice.
- Hex drift attributed: run #247's fold measured the tree BEFORE #328's squash — true delta was
  PR #323 +14 (matches 104→110, media 21→29) + PR #328 +1 (media 29→30, the cap ConflictException).
  Ledger comment corrected; baseline folds to **370**. Audit otherwise clean 11/11.

**Gate-0 verdict:** proceed — P2-432 completes the P2-428 money-dispute storage story with a
reporter-scoped self-service path and closes Reviewer A MINOR-1.

## Gate 1-3 — Program design (contract)

**Problem:** a LIVE dispute that hits the 12-object stored-upload ceiling (mid-upload failures,
retries after abandoned attempts) cannot free a slot until resolution + 72h reaper; the 409 copy
honestly points at support. Players also have zero visibility into what counts against the ceiling.

**User story:** as a reporter whose evidence upload was refused with 409, I can see the stored
uploads on MY dispute, remove ones that are not yet attached as evidence, and retry — without
support.

**Scope:** IN — GET/DELETE routes on the reporter's own dispute (admin passthrough), pre-terminal
only, unattached-only deletes, truthful 409 with stable code, PWA best-effort rollback on mid-loop
upload failure, PWA storage-state UI in the sheet on 409. OUT — deleting ATTACHED evidence
(immutability), other-party access, terminal-dispute deletes (reaper owns those), admin UI.

**API contracts (exact):**
- `GET /media/disputes/:disputeId/uploads` (JwtCookieAuthGuard, 30/min) →
  `200 { disputeId: string, terminal: boolean, attachedPaths: string[], uploads: [{ uploadId, path, bytes, lastModifiedIso }] }`
  — 404 unknown/foreign dispute (uniform), 400 bad uuid.
- `DELETE /media/disputes/:disputeId/uploads/:uploadId` (JwtCookieAuthGuard, 10/min) →
  `200 { removed: true }` — reporter or Admin ONLY (404 otherwise, no existence leak); 409
  `{ message, code: 'DISPUTE_UPLOAD_ATTACHED' }` if referenced by an evidence entry; 409
  `{ message, code: 'DISPUTE_TERMINAL' }` if resolved/rejected/cancelled; 404 unknown uploadId.
- 409 on PUT upload copy updated (truthful now that removal exists) + `code: 'DISPUTE_UPLOAD_CAP'`.

**Authz derivation:** reporter = `disputes.reporter_id === actor.sub`; admin = `role==='Admin'`.
Non-reporter/non-admin → same 404 as unknown dispute (no existence leak — P2-428 precedent).

**TS signatures:** `MediaService.listDisputeUploads(actorId, actorRole, disputeId): Promise<DisputeUploadList>` ·
`MediaService.deleteDisputeUpload(actorId, actorRole, disputeId, uploadId): Promise<{ removed: true }>` ·
`StorageService.deleteDisputeUpload(disputeId, uploadId): Promise<void>` (strict
`disputes/<id>/<uploadId>.` prefix match, never a path argument).

**PWA:** `useDisputes.ts` — (a) mid-loop upload failure → best-effort DELETE of already-uploaded
paths (fire-and-forget, never masks the real error; identical-content retry stays idempotent so a
rolled-back-then-retried file just re-PUTs the same key); (b) sheet renders, on a 409 cap error, a
storage-state block (list → removable unattached uploads with Remove buttons + Refresh). i18n keys
EN+AR both languages.

**Gate 3 checklist:** ✓ mutation-ish DELETE returns explicit shape; ✓ PWA types accept exact JSON;
✓ adapter-free (fetcher generic types inline); ✓ no silently-undefined fields; ✓ i18n keys both locales.

## Gate 4 — slices
1. Storage strict-key delete + pins → jest green.
2. Media service list/delete + controller routes + spec (authz, attached/terminal guards) → jest green.
3. PWA rollback + sheet storage-state UI + i18n + tests → vitest green.
4. Full gates: `npx turbo run build --concurrency=1`, API jest, journal tripwire, tsc.
