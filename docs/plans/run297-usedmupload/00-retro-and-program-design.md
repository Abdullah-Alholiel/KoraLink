# Run #297 — Gate 0 Retrospective + Program Design (useDmUpload extraction)

Cycle: 2026-12-26 15:15Z slot · rotation 297%4=1 → **API lane** · reviewer glm-5.3-flash (probe 200, weekly 1%).

## Gate 0 — retrospective on the touched area (DM / messages surface)

Recent commits on the surface: PR #422 `efeee652` (DM delete/recall + photo-cap truth + StartLimit fix,
run #295), PR #423 `67a9de23` (date-group extraction to `lib/dm-date-groups.ts`, run #296).

Findings (all parent-verified this run):
1. **Hex doctrine gap (build item)** — the conversation page imports `fetcher`/`FetchError` directly
   (page.tsx:22) and calls the upload endpoint inline (:250). Components must reach the API through
   hooks. Metric-invisible to hex-audit (`pwa_raw_fetch` counts raw `fetch()` only; the 2 documented
   exceptions are the /health probes), which is why the lane stayed "clean" — recorded as the P2-519
   A1 companion by Reviewer A run #296; THIS run builds it.
2. **Reviewer A run #297 MINOR-1 (cosmetic, NOT fixed)** — `deleteMessage` calls
   `assertParticipant` (own connection) inside the tx while the conversation row is FOR UPDATE-locked
   on the tx connection. The claim UPDATE carries the full guard set (id+conv+sender+isNull) so there
   is no exploit; serialization nit only. Left as-is deliberately (touching a money-adjacent tx shape
   for cosmetics fails the small-completed rule).
3. **Reviewer A run #297 MINOR-2 REFUTED (claims≠facts)** — claimed `findReconcilableMessage` missing
   a `deleted_at IS NULL` filter would render an empty bubble. Code read: the page renders
   `m.deletedAt ? tombstone : bubble` (page.tsx:507) FIRST, so a replayed-send ack for a deleted
   message renders the truthful tombstone line. Filtering the lookup would make a post-delete replay
   fall through to INSERT — resurrecting explicitly deleted content. Working as intended.
4. **Audit-ledger hygiene** — run-5 security audit finding `stale-room-membership-post-removal`
   (confirmed 10-31, no fix commit recorded) verified ALREADY FIXED (P1-70: `evictFromMatch` sweep
   app.gateway.ts:1101, wired at removePlayer matches.service.ts:4556 + leaveMatch :2194); ledger
   updated with the fix pointer. Security lane: clear (no unfixed confirmed findings).
5. **Reviewer B run #297 P1 → parent-refined P2 → boarded as P2-520** — DM read receipts are
   WS-only; NOT the reviewer's full claim (cursor self-heals on reconnect + unmount zero-cache), the
   real residual is read-offline→close-before-reconnect deferring the SERVER cursor. Boarded with
   corrected mechanism + fix shape (REST read fallback; `markRead` service method already exists).

## Gates 1–3 — compact program design

**Problem:** the DM photo-upload flow (state + handler + preview lifecycle, ~90 lines) lives inside
the conversation page with a direct `fetcher` import — a component reaching through the data layer.
Second consumer incoming (P2-488 class parity for MatchChat already exists separately).

**User story:** none visible to users — pure refactor; behavior byte-identical.

**Scope:** IN — extract `useDmUpload(conversationId)` to `src/hooks/useDmUpload.ts`; page consumes
the hook and drops the fetcher/FetchError imports; vitest pins for the 5 UX branches of the upload
flow. OUT — MatchChat (separate flow, already typed-error wired via P2-480/488), API changes, i18n
changes (chatSheet.* keys reused unchanged), no new deps.

**Contract (Gate 3 checklist):**
- Hook signature: `useDmUpload(conversationId: string) → { isUploading, notice, previews, handlePhotoPick }`
- Behavior contracts preserved: 3 MB client pre-check; caption-capture-before-await (r3 race);
  `code === 'DM_UPLOAD_CAP'` → `chatSheet.dmPhotoCapReached` (code-only branch, P2-488 rule);
  '3 MB' → photoTooLarge; 'JPEG, PNG or WebP' → photoUnsupported; else photoSendFail + draft restore
  (r4); blob ownership transfer on success; reconcile-revoke + previewsRef unmount cleanup.
- API shape unchanged: POST `/media/dm?conversationId=` → `{ path, bytes }`.
- i18n: zero key changes; parity stays 1431=1431.
- Verification: vitest all green (9 new pins expected), tsc 0, turbo --concurrency=1 3/3.

## Gate 4 — delivery

Executed via zeroshot lane `01a2b301` (Opus 5.5, rt-lane.json) in an isolated worktree
(`/tmp/lane-usedmupload`, real `npm ci`, env files copied); parent reconciles the untrusted output
and runs the REAL gates on a real-install tree before the PR. Lane decision recorded per v1.5.0:
preconditions verified (claude loggedIn, expires 2027-01-03, zeroshot 10.7.0, item vertical-slice,
no admin area, no live-DB dependency).
