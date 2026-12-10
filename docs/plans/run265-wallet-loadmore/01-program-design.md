# Run #265 — Wallet history load-more — Gates 1-3 (compact)

## Gate 1 — Product

**Problem:** a player with more than 20 wallet transactions sees only the newest 20 in the
wallet ledger; older entries are unreachable from the UI (CSV export reaches them, the screen
does not). No indicator tells the player anything is missing.

**User story:** as a player with a long match history, I open my wallet and can load older
transactions so my ledger is fully browsable on the phone.

**Scope:** IN — paged ledger on the wallet screen with a Load-more control that respects
offline, errors, and the existing day-grouping. OUT — API changes (pagination exists), CSV
export (already exhaustive), admin console, other paginated screens.

**Success criteria:** >20-tx player can reach every page from the wallet screen; load-more
shows a loading state; error shows classified copy; offline hides the control (page already
renders the offline banner); day-grouping still correct across concatenated pages.

## Gate 2 — Architecture

Frontend-only. Files changed:

| File | Change |
|---|---|
| `apps/player-pwa/src/hooks/useWallet.ts` | add `useWalletHistoryInfinite()` (useInfiniteQuery, key `['wallet','history','infinite',locale]`, pageParam = page number, `getNextPageParam` from `hasMore`); keep `useWalletHistory` untouched (existing tests/contract) |
| `apps/player-pwa/src/app/[locale]/(main)/wallet/page.tsx` | swap to the infinite hook; render flattened transactions (same shape — grouping code unchanged); Load-more button after the last group (spinner while `isFetchingNextPage`, hidden when `!hasNextPage`, classified error copy + retry on failure) |
| `apps/player-pwa/src/messages/en.json` / `ar.json` | `wallet.loadMore` + `wallet.loadMoreError` (EN+AR parity) |
| `apps/player-pwa/test/hooks/useWallet.test.tsx` (or new page test) | pins: key shape, getNextPageParam from hasMore, flatten order oldest-page-last |

**Data flow:** component → `useWalletHistoryInfinite` → GET /wallet/history?page=N&perPage=20
→ `{transactions, total, hasMore}` → flatten → `groupTransactionsByDay` (unchanged).

**i18n keys (contract):**
- `wallet.loadMore`: "Load older transactions" / "تحميل الحركات الأقدم"
- `wallet.loadMoreError`: "Couldn't load more transactions. Tap to retry." / "تعذر تحميل المزيد من الحركات. اضغط لإعادة المحاولة."
- `wallet.loadingMore`: "Loading…" / "جارٍ التحميل…" (reuse check first — if wallet ns already
  carries a suitable loading string, reuse it and drop this key)

**Risks:** invalidation must still clear paged data → the infinite key SHARES the
`['wallet','history', …]` prefix, so `invalidateQueries({queryKey:['wallet','history']})`
(prefix matching) hits it. Mitigated by key design; pinned in the hook test.

## Gate 3 — Contract (exact shapes)

- Hook: `useWalletHistoryInfinite()` → react-query infinite result; flattened
  `transactions: Transaction[]` derived in the page via `data.pages.flatMap(p => p.transactions)`
  OR kept raw in the page — decision: flatten in the PAGE (hook stays shape-faithful to
  InfiniteData<WalletHistoryPage>), page maps `historyData.pages` → transactions.
- API shape consumed: `WalletHistoryPage` (already typed) — `{transactions: Transaction[], total?: number, hasMore?: boolean}`.
- `getNextPageParam: (lastPage, allPages) => lastPage.hasMore ? allPages.length + 1 : undefined`
  (notifications-feed convention).
- No adapter changes: `adaptTransactionList` already runs inside `fetchWalletHistoryPage` per page
  (locale-aware) — concatenation needs no re-adaptation.

## Gate 3 checklist

- [x] No mutation endpoints touched → mutation-return rule N/A
- [x] Frontend types accept the exact JSON the backend produces (existing WalletHistoryPage type)
- [x] Adapter: per-page adaptation preserved (no double-adapt, no skipped adapt)
- [x] No field silently undefined: `hasMore` optional → `getNextPageParam` treats undefined as stop
- [x] i18n keys exist in BOTH en.json and ar.json (added this slice, parity pinned)
