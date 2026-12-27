# Run #299 — Program Design: P2-520 DM REST read fallback
(Compact single doc per autonomous-mode discipline — Gates 1-3 folded.)

## Problem (Gate 1)
DM read receipts are WS-only. `useConversations.ts` gates every `mark-read` emit on `rt.isConnected()` (open-thread effect ~:369-378, unmount cleanup ~:381-391). A user who reads a thread while the socket is down and closes it before reconnect leaves the SERVER cursor (`conversation_participants.last_read_at`) behind — the unread badge resurrects for messages they already read, until the thread is next opened. Self-heal on reconnect exists but does not cover read-offline→close-before-reconnect.

## User story
As a player reading DMs on a flaky connection, when I open a thread offline and back out, the sender's messages must stay marked read server-side — no ghost unread badge.

## Scope
IN: `PATCH /api/v1/conversations/:id/read` (auth, participant-guarded, cursor-only) + hook fallback when socket disconnected (both sites) + specs (API controller spec, PWA hook spec).
OUT: gateway `mark-read`/`dm-read` changes; no `dm-read` emit from the REST path (reader is offline by definition; the sender's live badge clears on their next conversations fetch — recorded residual, board row notes it); no i18n keys (no user-facing copy); no migrations.

## Architecture delta (Gate 2)
- API: `conversations.controller.ts` += `@Patch(':id/read')` → `assertParticipant(user.sub, id)` (403 for non-members, uniform with WS handler's participant check; UUID-shape pipe 400s garbage ids) → `markRead(user.sub, id)` → `{ ok: true }`.
- Service: zero changes (`markRead` exists, conversations.service.ts:651).
- PWA: `useConversations.ts` — read effect: when `!rt.isConnected()`, fire the REST fallback instead of returning early (fetcher PATCH, try/catch swallow — background persistence path, no toast; on failure keep `unreadIncomingIds` so the effect retries); on success do the same cache work as the WS path (clear set, zeroCachedUnread, invalidate conversations). Unmount cleanup: fire-and-forget REST fallback when disconnected (never awaited).

## Contracts (Gate 3 — exact shapes)
- `PATCH /conversations/:id/read` → 200 `{"ok": true}` · 403 `{"message": "You are not a participant in this conversation.", ...}` (non-member) · 400 (non-UUID id via ParseUuidShapePipe) · 401 (no auth). Repeated calls idempotent (`last_read_at = now()`).
- Hook: zero fetcher PATCH calls when socket connected (byte-identical WS path); exactly one PATCH per effect-fire when disconnected; failure keeps retry state; unmount disconnected → one fire-and-forget PATCH.
- Contract checklist: [✓] response shape pinned in API spec · [✓] fetcher call shape mirrors useNotificationsFeed.ts (URL + method + body) · [✓] no field silently undefined (response consumed as `{ok}` only) · [✓] no i18n keys needed · [✓] no new DTO (empty body allowed; no validation needed).

## Verification plan
Lane runs: PWA vitest (grep 'Test Files … passed'), tsc ×2, turbo `--concurrency=1 --force` with `KORALINK_NO_RESTART=1`. Parent re-runs the REAL gates on the merged tree + live E2E probe (PATCH as non-participant → 403; garbage id → 400) after the merge deploy.
