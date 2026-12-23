# Run #291 — P2-507 Gate 0 Retrospective (2026-12-23)

**Item:** P2-507 — Settings notification section is a bare link, not a push surface.
**Lane:** zeroshot (Opus 5.5 worker), worktree /tmp/lane-p2507, branch lane/run291-p2507 (base origin/staging 55c7c28d).

## Area audit (contracts + recent commits + tech debt)

- `apps/player-pwa/src/app/[locale]/(main)/settings/page.tsx:69-76` — notifications section = `FlatSectionLabel` + `MenuItem href=${profilePath}#notifications`. No push affordance outside personal-info/profile.
- Push UX today: `usePushNotifications()` (hook, returns permission/isSubscribed/isSubscribing/isUnsubscribing/subscribe/unsubscribe/isSupported); consumers = `profile/page.tsx` + `PushNudgeCard` (booking-armed, self-contained — NOT reusable as-is).
- Recent commits in the area: P2-500 offline guards (PR #413), P2-505/436 admin-side fixes — no PWA-settings churn in the last 20 commits; clean base.
- Reviewer A (run #291, DB&Infra rotation): 0 CRITICAL / 0 IMPORTANT; tripwires hold (no ::uuid, no eq(col,null), no console.*, ILIKE escaped, withTimestamp present, hex clean after P2-436 fold).
- Reviewer B (run #291): wallet/settings surfaces strong; new P1 = wallet "cards" comingSoon stub → boarded P2-508 (launch-checklist class, owner timeline); refetch concern REFUTED (useTopup.ts:127-130).
- Run #290 verification (parent + Reviewer B, independent): PR #416 squash `710ad6ca` + docs `55c7c28d` on origin/staging; served admin login chunk `page-01621829cb140130.js` sha `1b4563ee` byte-identical served-vs-tip; hex `admin_raw_fetch` 1→0 improved; admin journal errors = 0 since deploy. KC-36 re-probe due 12-24 (window closes run #292) — 13h partial legs all green this run.
- fix:feat ratio recent cycles: healthy (fixes ride review rounds inside feature PRs; no standalone fix-loop pattern).

## Decision

Proceed to Gate 1-3 compact (01-program-design.md). Lane decision recorded in the run report: zeroshot lane USED (preconditions all green).
