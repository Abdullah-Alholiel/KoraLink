# Run #277 — Gate 0 Retrospective (lane: launch-truth)

## Scope audited
origin/staging @ 07fff765 (run #276 tip). Shared checkout occupied by sibling WIP
(feat/observability-launch-visibility, ~30 dirty files) — all work in worktree
~/worktrees/koralink/run277-launch-truth branched from origin/staging.

## Pick rationale (launch-first rule, D-20261125-01)
- F-item line: production plan §2 re-verified 2026-12-10 — conditions 3/4/5-push remain
  owner waits; **no buildable F-item** (all owner-gated).
- Step 0 worker-request scan: oldest unbuilt = **D-20261216-01** (privacy launch-state
  truth copy + free-beta terms clause) and **D-20261216-02** (robots noindex + OG image +
  metadataBase). Both verified ABSENT on origin/staging (no robots.ts; layout openGraph
  has title/description only, no images/metadataBase; terms carry no beta clause).
  Reviewer B independently flagged the same two gaps as P0/P1 product gaps (SMS/OTP +
  push described as active in the privacy notice; bare link-card on shared invites).
- Decision: worker requests are the build items; Reviewer A's verified API findings ride
  as PR A (one hardening item per run, within the standing cap).

## Reviewer findings (claims≠facts disposition)
### Reviewer A (API lane, rotation 277%4=1) — all verified parent-side before build
- IMPORTANT reaper-no-limit: `reapOrphanChatAttachments` LEG A select is unbounded
  (media.service.ts:770-776) → REAL (grows monotonically with terminal matches).
- IMPORTANT bare-Error throws in putChatImage (`invalid match id` / `empty body`,
  storage.service.ts:628-629) map to 500 instead of 400 → REAL (exact P2-480 coupling
  class; substring belt has no matching entries).
- MINOR setUserAvatar writes users.avatar_url without withTimestamp (media.service.ts:592)
  → REAL (every other users-table write wraps).
- MINOR StorageNotConfiguredError('venues') mislabel on the chat surface (:628) + union
  lacks 'chat' (:82-85) while resolveSurface already returns surface 'chat' (:420-423)
  → REAL.
- MINOR dispute-evidence append skips withTimestamp (matches.service.ts:4842) → verified
  present; DEFERRED to the P2-484 row (disputes surface, not this lane's slice; batch
  with the next disputes touch to keep the PR review-scoped).
- MINOR dead jsonbOf() (media.service.ts:885) → pruned in PR A (zero refs).
- No CRITICAL, no new hex violations, i18n parity exact 1406=1406.

### Reviewer B (product gaps + #276 verification)
- #276 claims VERIFIED: 48f190c7 + reaper logic (media.orphan-scheduler.ts:42-51, spec
  pins) and e34bb0d2 + typed error (storage.service.ts:99-105, thrown ×10, mapped
  instanceof-first, PWA renders localized strings en/ar:1135-1138). PRs #382/#383 → DONE.
- P0 copy truth: privacyDataCategoriesBody6 claims SMS codes (SMS is off at launch;
  email codes are live); privacyLawfulBasisBody3 + privacySharingBody1 name push as
  active (no VAPID at launch). Same class run #273/#274 already fixed for analytics —
  SMS/push sentences missed. → D-20261216-01a.
- P1 share surface: no og:image, no metadataBase, no robots → D-20261216-02.
- P2 half-wired: API emits structured `code:'CHAT_UPLOAD_CAP'` but MatchChat.tsx:292-301
  matches status/substring only → boarded P2-488 (PWA consumes the code field).
- P2 legal.lastUpdatedValue stale (13 Nov) despite 12-14/15 material changes → rides
  D-20261216-01a.

## Tech-debt signals
fix:feat ratio healthy (recent merges are features+fixes per worker requests); no new
console.*; standing bug classes clean per Reviewer A sweep.
