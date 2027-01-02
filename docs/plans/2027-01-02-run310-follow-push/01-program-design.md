# P2-537 Follow push — Program Design (Gates 1–3, compact)

**Board row:** P2-537 (Reviewer B run #309, parent-verified: `follows.service.ts:43-53` records the `followed` activity fire-and-forget; the module never imports NotificationsService; `push-text.ts` has no `followed` key).

## User story
As a player, when someone follows me I get a push notification ("<name> started following you") so new followers aren't invisible until I happen to open the feed. The in-app feed row already exists (verb `followed`, DIRECTED_VERBS bell member, ActivityCard renders `feed.followedYou` and taps to `/profile`).

## Contract
- **PushKey** `followed`, vars `{ followerName?: string }` (new PushVars member).
- **Catalog entry**: title (v) => `${v.followerName ?? 'Someone'} started following you` / `بدأ ${v.followerName ?? 'شخص ما'} بمتابعتك` — follower names are proper nouns (not translated); title carries the name (no truncation risk for the part that matters). Body per-locale follows the established pattern.
- **Wiring**: `FollowsService` gains an optional `NotificationsService` (module imports NotificationsModule — no cycle). Push fires fire-and-forget AFTER the insert + alongside the existing activity record, `.catch(reportFanOutError(...))` — identical posture to the activity fan-out; a push failure never fails the follow response.
- **Push payload**: `{ key: 'followed', vars: { followerName }, data: { type: 'followed', followerId? } }` — data.type `followed` needs NO worker deep-link leg: ActivityCard already taps followed rows to `/${locale}/profile` (the followee's own profile is where followers lists live); the worker's `'/'` fallback is the same destination class (home feed shows the row). Decision: no worker change in this PR (scope stays API-only); a dedicated public profile route (`/players/:id`) is the proper future target and is boarded as the P2-526 product-shape family, not smuggled in here.
- **Dedup**: the insert is `onConflictDoNothing` — a re-follow of an existing edge inserts nothing; the push then still fires (the follow() path always voices). Accepted: self-follow is 400'd; an idempotent client re-fire voices again but the bell row dedupes visually (same actor+verb). No DB read-back needed for a v1 push.

## Files changed
| File | Change |
|---|---|
| apps/api/src/modules/notifications/push-text.ts | PushKey + PushVars + catalog `followed` (EN+AR) |
| apps/api/src/modules/follows/follows.service.ts | constructor += NotificationsService; fire-and-forget push in follow() |
| apps/api/src/modules/follows/follows.module.ts | imports NotificationsModule |
| apps/api/src/modules/follows/follows.service.spec.ts (or new voice spec) | pins: push composed (key/vars/type), failure-swallow, self-follow no push |

## i18n
push-text.ts catalog only (backend source of truth; PWA parity untouched — no messages/*.json change, PWA already renders the `followed` verb via feed.followedYou).

## Verification
tsc 0 → focused spec green → full gates (turbo --concurrency=1 3/3 + PWA vitest + API jest) → PR → CI → merge → deploy leg covers both PRs → release-verify Mode A.
