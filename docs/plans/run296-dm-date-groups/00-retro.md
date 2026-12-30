# Run #296 — Gate 0 Retro + Program Design (P2-519 DM date-group defects)

## Gate 0 — Retrospective (2026-12-26)

**Cycle area:** DM thread surface (PRs #421/#422 landed the photos + delete/recall legs in runs #294/#295).

- **Audit finding (this cycle's origin):** Reviewer A run #296 (PWA rotation lens) found TWO IMPORTANTS in the
  date-group code the DM surfaces carry — parent-verified before build (file:line read):
  1. `getDateGroup` (messages/[id]/page.tsx:29-39): `diffDays > 0` falls through to `return 'today'` — a
     future-dated message renders under the Today breaker.
  2. `groupMessages` (:44-66) + render (:481): labels built from `toLocaleDateString(locale,
     {month:'short', day:'numeric'})` — same month/day across YEARS produce the same label, so
     label-equality grouping merges different years AND `key={group.label}` collides (duplicate React keys).
- **Fix:feat ratio:** verification-heavy run (KC-40/KC-41 closures, 5 stale-row flips) + 1 small fix PR.
- **Prior-cycle carry:** PR #422's UPDATE…RETURNING lesson already encoded in deleteMessage (pre-read
  pattern, verified live again in the KC-41 re-probe).
- **Hex lane:** `api_exc_total` 412→430 (+18) = PRs #421/#422 coded Nest exceptions (ALLOWED class) —
  baseline FOLDED with attribution comment; audit now clean. PWA raw-fetch flat (2 documented probes).
  The DM page's direct `fetcher()` photo upload (:21/:287) = doctrine violation but metric-invisible →
  recorded on the P2-519 row as a P3 companion (extract a `useDmUpload` hook at the next messages touch).

## Gates 1-3 — Compact program design

**Problem:** DM date dividers mislabel/merge groups; React key collisions.

**User story:** As a DM participant, messages group under the correct date divider; old threads never
merge December-2025 with December-2026; no React key warnings.

**Scope:** PWA-only (3 files). OUT: any API/DB change; i18n file edits (pre-existing `messages.upcoming`
key EN 'Upcoming' / AR 'قادمة' reused — parity 1431=1431 untouched).

**Architecture delta:** pure helpers extracted from the page into `apps/player-pwa/src/lib/dm-date-groups.ts`
(same testable-pure-module pattern as lib/pricing, lib/money). Page consumes `groupMessages()`.

**Contract (Gate 3 checklist):**
- [x] No API shape change — zero endpoints touched.
- [x] `MessageGroup<M>`: `{ key: string (first msg id), label: string (display), messages: M[] }` —
      page render uses `group.key` for React key, `group.label` for the pill.
- [x] `getDateGroup(dateStr, now) → 'today'|'yesterday'|'upcoming'|'older'`; invalid → 'older' (never throws).
- [x] Grouping identity: `today`/`yesterday`/`upcoming` singletons; `older` buckets by `older:<Y-M-D>`
      (calendar identity WITH year) — cross-year merge impossible.
- [x] Older label carries `year:'numeric'` when the message year ≠ now year (disambiguation).
- [x] i18n keys exist BOTH locales (messages.today/yesterday/upcoming) — verified programmatically.
- [x] Tests: 8 pins in test/lib/dm-date-groups.test.ts (future=upcoming ×2, cross-year non-merge ×2 locales,
      key uniqueness + first-id ordering + multi-message merge, bad-timestamp no-throw ×2).

**Vertical slice:** one slice (pure module + page swap + tests) — gates run on the lane worktree.
