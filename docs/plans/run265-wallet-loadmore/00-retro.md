# Run #265 — Wallet history load-more (P2-461) — Gate 0 Retrospective

**Item source:** Reviewer B run #265 P1 (parent-verified REAL on 4 points before boarding).
**Area audited:** wallet history chain (API pagination → hook → wallet page) + recent wallet commits.

## Current state (code read, 2026-12-10)

- `apps/api/src/modules/wallet/wallet.controller.ts:93-109` — GET /wallet/history paginates
  (`WalletHistoryDto.page/perPage`), explicit 60/min throttle, returns `{transactions, total, hasMore}`.
- `apps/player-pwa/src/hooks/useWallet.ts:93-100` — `useWalletHistory()` plumbs page/perPage/from/to
  into the query key (P2-15: every filter in key; P2-207: locale in key) and surfaces `hasMore`.
- `apps/player-pwa/src/app/[locale]/(main)/wallet/page.tsx:116` — page calls `useWalletHistory()`
  with NO params → page 1 only (perPage default 20). `grep loadMore|setPage|useInfiniteQuery` on the
  page = 0 matches. A player with >20 transactions silently loses older entries — money-visibility gap.
- CSV export (`useFetchAllWalletHistory`, useWallet.ts:110-141) already collects every page
  (perPage 100, 50-page cap with truncated flag) — export is NOT affected by this gap.
- Invalidations: `['wallet','history']` prefix fired by useMatchActions.ts:167,264 and useTopup.ts:80.

## Recent wallet-area commits (fix:feat posture)

- `d20261127` wallet-credit-truth (PR #312) · PR #345 charged-declined copy truth ·
  `t_b8468d98` failed-status card handling — recent wallet work is copy/truth hardening;
  no pagination regressions found in the chain.

## Standing conventions that bind this slice

- Query key carries every filter + locale (P2-15/P2-207).
- Offline ≠ fetch error (P2-129) — the page gates on `useOnlineStatus` for the offline state.
- Hydration-safe clock (P2-59) — `groupTransactionsByDay` buckets on `now ?? 0`.
- Error-message standard: failure copy = what happened + what to do next, localized EN+AR.
- In-repo infinite-query precedent: `useNotificationsFeed` (P2-455 pattern, key + initialPageParam +
  getNextPageParam from hasMore, page-1-only poll guard).

## Gate 0 verdict

Proceed to build. The API already returns everything needed — this is a FRONTEND-ONLY slice
(hook + page + i18n + test). No schema/migration/endpoint churn. Admin untouched.
