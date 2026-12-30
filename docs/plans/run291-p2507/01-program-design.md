# Run #291 — P2-507 Program Design (Gates 1-3 compact)

## Problem (Gate 1)
A user who opens Settings and never visits personal-info has NO push-notification entry point: the notifications section renders a bare `MenuItem` link to `personal-info#notifications`. Push permission UX is only reachable via profile page / booking-armed nudge card. User story: "As a player, I can turn match/chat notifications on from Settings, with truthful feedback if the browser or server blocks it."

IN: inline push row in settings notifications section (subscribe/unsubscribe, state, outcome copy, a11y, tests). OUT: new push backend, saved-preferences sync (existing `/users/me` push prefs untouched), profile page changes, iOS install flow changes.

## Architecture delta (Gate 2)
- NEW `apps/player-pwa/src/components/settings/PushSettingsRow.tsx` — client component over the existing `usePushNotifications()` hook. No new API surface, no schema change, no adapter change (hook is the seam; hex: component→hook→fetcher, allowed arrow).
- EDIT `settings/page.tsx` — replace the link-only MenuItem with `<PushSettingsRow />` inside the existing section + divider structure. Page stays in (main) layout (no MobileFrame/BottomNav import).
- i18n: reuse `profile.notifications*`, `common.push*` keys; NEW keys only if a truthful line has no existing home (both en.json + ar.json, leaf parity preserved).

## Contracts (Gate 3)
- Component props: none (self-contained). State machine:
  - render: `isSubscribed ? On(aria-pressed=true) : Off(aria-pressed=false)`; busy while `isSubscribing||isUnsubscribing` (control disabled, no double-fire).
  - subscribe(): outcome `ok→common.pushNudgeSuccess toast`, `permission-denied→common.pushPermissionDenied`, `not-configured→common.pushNotConfigured`, `not-installed→pushNudge.copy install line`, `error→common.pushSubscribeFailed`. Never raw err.message.
  - unsubscribe failure → `common.pushUnsubscribeFailed`.
  - SSR/hydration: default render must match server (neutral/unsubscribed), browser state syncs in effect — hook already guards `typeof window`.
- i18n contract: EN/AR leaf parity must stay equal (1421=1421 baseline; +N both sides if new keys land). Arabic literal UTF-8, never \u escapes.

## Contract verification checklist
- [x] No new backend endpoint → mutation-return contract N/A.
- [x] Frontend consumes the existing hook contract (return shape read at usePushNotifications.ts:307-317).
- [x] Toast/outcome copy maps to EXISTING i18n keys (verified present: common.pushNudgeSuccess/pushPermissionDenied/pushNotConfigured/pushSubscribeFailed/pushUnsubscribeFailed, profile.notifications/On/Off).
- [x] No silently-undefined field: component reads only hook-provided fields.
- [x] i18n keys exist for every user-facing string (reused; new keys pinned in tests if added).

## Verification plan (Gate 4)
Per-slice: `cd apps/player-pwa && npx vitest run` (grep `Test Files … passed`), `npm run type-check`, root `npx turbo run build --concurrency=1`. Parent re-runs REAL gates on the lane worktree before accepting; then PR → bot checks → squash.
