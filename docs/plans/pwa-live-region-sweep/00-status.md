# PWA Live-Region Sweep — Cycle Status (run #300)

| Gate | Name | Status | Approved | Artifact |
|------|------|--------|----------|----------|
| 0 | Retrospective | ✅ DONE (autonomous) | — | [00-retro.md](./00-retro.md) |
| 1 | Product Spec | ✅ DONE (autonomous) | — | this file, §Scope |
| 2 | Architecture | ✅ DONE (autonomous) | — | this file, §Architecture |
| 3 | Program Design | ✅ DONE (autonomous) | — | this file, §Contracts |
| 4 | Vertical Slices | ✅ DONE (autonomous) | — | commits on lane/run300-p2525 |

Autonomous mode per the factory-loop cron runbook (no approval pauses).

## Gate 0 — Retrospective (compact)

- Rotation 300 % 4 = 0 → PWA screens lane + design lens. Reviewers A+B ran on glm-5.3-flash (zai probe 200, weekly 0%).
- Reviewer A: 0 CRITICAL / 0 IMPORTANT / 3 MINOR (recorded, not boarded); HEX clean (10/10); PR #426 claim CONFIRMED.
- Reviewer B: all 4 run-#299 claims CONFIRMED; flagged "P0 sw.js precaches only /ar/offline" — **REFUTED parent-side** (worker/index.js:35 OFFLINE_PAGES warm-caches BOTH locales; the workbox /ar/offline precache is the documented last-resort; next.config.mjs:19-25).
- Claims≠facts refinement of Reviewer B's aria-live P1: ErrorState/EmptyState/role=status coverage is RICH app-wide. The real gap = (a) home feed's custom error card has NO live-region role at all; (b) play feed's load-more button announces loading/loaded transitions to nobody.
- Known checks: KC-23/24/44/45 all dispositioned green this run (see run report).
- F-item line: none buildable (production-plan §3 all owner-gated: B3/B5/B6-ASK-9/B7/B10; B4 phone-test only).

## Gate 1 — Product (compact)

**Problem:** screen-reader users get no announcement when (a) the home feed fails to load (a
visual-only error card appears) or (b) the play feed loads more matches (button text changes
silently; newly added cards are invisible to AT until manually focused).

**User story:** as a screen-reader user on the home feed, when the feed fails I hear the error
+ retry affordance announced; as a screen-reader user on the play feed, when I tap "Load More"
I hear "Loading…" then the result.

**Scope:** IN — home feed error card gets `role="status"`
(text-only wrapper, matching the ErrorState contract); play load-more gets a persistent
`aria-live="polite"` sr-only announce region covering loading → loaded / all-loaded / failed.
OUT — refactoring the home feed to use the shared
ErrorState component (visual churn, not needed for the fix).

## Gate 2 — Architecture (compact)

- `apps/player-pwa/src/app/[locale]/(main)/page.tsx` — wrap the error card's title+description
  block in `role="status"` (retry button stays OUTSIDE the region per the ErrorState contract).
- `apps/player-pwa/src/app/[locale]/(main)/play/page.tsx` — a PERSISTENT (always-mounted,
  VoiceOver-safe per PR-Agent r2) `aria-live="polite"` + `role="status"` sr-only region driven
  by a `loadMoreAnnounce` state: empty until the first user-initiated fetch settles (r1: no
  false "loaded" on mount), then loading → loaded / all-loaded (`play.loadMoreEnd`, r1: the
  final batch must still announce after `hasMore` flips) / failed (`play.loadMoreError`, r3:
  `query.isFetchNextPageError` surfaced from the hook — never a false success callout).
  New i18n keys: `play.loadMoreAnnounce` / `play.loadMoreEnd` / `play.loadMoreError` EN+AR.
- Files changed: 2 TSX + 1 hook + 2 message files + 1 test file + this doc. No API/schema churn.

## Gate 3 — Contracts (compact)

- i18n keys: `feed.*` ns already has `error` / `errorDescription` / `retry` (rendered inside the
  new live region — no new keys); THREE new keys `play.loadMoreAnnounce` (EN "More matches
  loaded" / AR "تم تحميل المزيد من المباريات"), `play.loadMoreEnd` (EN "All matches loaded" /
  AR "تم تحميل جميع المباريات"), `play.loadMoreError` (EN "Couldn't load more matches…" /
  AR "تعذّر تحميل المزيد من المباريات…"). Parity pinned 1431→1434 both files.
- Component contracts: live region is text-only (no interactive children) per the run-#160
  PR-Agent r2 contract (ErrorState/EmptyState comments).
- Success criteria: build + vitest green; new spec pins the role/aria-live presence and the
  sr-only nature; parity walk shows 1432=1432.

## Verification evidence

Filled in kanban/RUNS/2026-12-28T0115Z-run300.md after gates (build/vitest/PR flow).
