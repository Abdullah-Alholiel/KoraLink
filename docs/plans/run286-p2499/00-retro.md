# Run #286 — Cycle: P2-499 admin offline guards

## Gate 0 — Retro (2026-12-21)

- **Worktree index-skew cleanup (pre-build):** the `koralink-staging` worktree carried the documented
  index-skew residue (runs #282/#284 class): staged+unstale pre-merge blobs that read as reversals of
  merged features (P2-424a bearer allowlist PR #410, P2-483 lightbox PR #411, P2-490 crash-copy PR #408,
  P2-501 publish guards PR #409). Evidence: file mtimes 12-17/12-19 pre-date the 12-20 merges; reflog
  shows no deliberate revert; no live sibling scope. Disposition (run-#284's own recommendation):
  `git restore --staged --worktree` on the 22 affected tracked paths after tombstoning the full diff to
  `/tmp/run286-staging-worktree-skew.patch`. All restored paths verified byte-identical to origin/staging.
- **Reviewers (both glm-5.3-flash, ~2 min each):** Reviewer A — zero CRITICAL/IMPORTANT, hex clean,
  standing-bug sweep zero real hits (3 MINOR watch-class notes recorded, none boarded: WeeklyTrendChart
  dual-a11y-node, users Date.now-in-render, .in-progress stale-marker residual). Reviewer B — all three
  run-#285 claims VERIFIED with file:line; admin i18n parity 970=970; 3 NEW P2 polish leads CONFIRMED by
  parent code-read: broadcasts EmptyState gap (0 EmptyState refs), pitches inline spinner (only list page
  not using LoadingState), offline-invariant unpinned (fixed THIS run by the census tripwire).
- **KC-31 + KC-32 closed** (24h re-probes): served chunks carry crash-copy + lightbox + allowlist markers;
  parity 1418=1418; zero journal errors 24h; /en,/ar 200, /admin 307. Both run-#285 in_review items → DONE.
- Tech debt note: the P2-499 row's 12-page list overstated the real surface — only 4 pages carry inline
  mutations; the other mutations live in 5 shared drawer components. The row is re-scoped to the truthful
  9-surface class fix (this build).

## Gates 1-3 — Program design (compact)

- **Problem:** 12 admin mutation surfaces had no proactive offline affordance — an offline tap surfaced
  server-rejection copy AFTER the attempt (5-UX-state inconsistency; P2-412/P2-459 class).
- **Scope:** the truthful 9 mutating surfaces (4 pages + 5 shared drawers). Read-only list pages
  (audit, disputes list, reports list, dashboard, partner dashboard, partner/matches) need nothing:
  GETs already degrade through the classifier's network bucket; adding disabled buttons there would
  gate browsing that still works offline (cached reads).
- **Contract (unchanged):** no API/DTO/i18n-key changes. Copy = existing `common.offlineActionTitle`
  (EN+AR) + `errors.offline` choke-point fallback (P2-412, already pinned). Idiom = the house pattern
  (`disabled={… || !online}` + `title={!online ? tc('offlineActionTitle') : undefined}` +
  `aria-disabled={!online}`), matches users/broadcasts pages. NO in-handler offline guards (the
  PR-Agent #364 r1 dead-branch lesson — the disabled button makes them unreachable).
- **Layers:** belt-1 proactive affordance (this build) over belt-2 apiFetch choke-point (P2-412) —
  an offline POST can still never reach fetch, and now it can't even be attempted.
- **Tripwire:** `apps/admin/test/p2499-offline-guards.test.ts` — census (every file issuing api.post/
  patch/put/delete must import use-online; ≥15 mutators self-check), idiom pins on the 9 surfaces,
  copy-parity pins. One legacy pin updated: p2463 add-button expression now carries the offline term
  (slot_date emptiness term stays load-bearing).
- **Gate 3 checklist:** mutation returns unchanged (no backend touch) ✓; no frontend type changes ✓;
  no new i18n keys (parity pinned in-spec) ✓; adapter surface untouched ✓.

## Status

| Gate | Name | Status |
|------|------|--------|
| 0 | Retrospective | ✅ done (autonomous) |
| 1-3 | Compact design | ✅ this file |
| 4 | Vertical slice | ✅ lane/run286-p2499 — admin vitest 26f/214t, tsc 0, turbo --concurrency=1 3/3 |
