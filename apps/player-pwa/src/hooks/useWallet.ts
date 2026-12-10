'use client';

import {
  useInfiniteQuery,
  useQuery,
  useQueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import { fetcher, FetchError } from '@/lib/fetcher';
import type { Transaction } from '@/types';
import {
  type TransactionApi,
  type WalletBalanceApi,
  adaptTransactionList,
  adaptWalletBalance,
} from '@/lib/api-adapter';
import { useLocale } from 'next-intl';

// ─── Fetch Wallet Balance ───────────────────────────

export function useWalletBalance(params?: { enabled?: boolean }) {
  const { enabled = true } = params ?? {};
  return useQuery<{ balance: number; currency: string }, FetchError>({
    queryKey: ['wallet', 'balance'],
    queryFn: async () => {
      const raw = await fetcher<WalletBalanceApi>('/wallet/balance');
      return { balance: adaptWalletBalance(raw), currency: 'SAR' };
    },
    staleTime: 60_000,
    retry: false,
    enabled,
  });
}

// ─── Fetch Wallet History ───────────────────────────

export type WalletHistoryParams = {
  page?: number;
  perPage?: number;
  /** Inclusive ISO-8601 lower bound on created_at (P2-119). */
  from?: string;
  /** Inclusive ISO-8601 upper bound on created_at (P2-119). */
  to?: string;
};

export type WalletHistoryPage = {
  transactions: Transaction[];
  total?: number;
  hasMore?: boolean;
};

type WalletHistoryArgs = Required<Pick<WalletHistoryParams, 'page' | 'perPage'>> &
  WalletHistoryParams;

function walletHistoryKey({
  page,
  perPage,
  from,
  to,
  locale,
}: WalletHistoryArgs & { locale: 'ar' | 'en' }) {
  // P2-15: the key MUST carry every filter (page/perPage/from/to).
  // P2-207: AND every closure variable that affects the cached VALUE —
  // locale renders the descriptions ("٧:٣٠ م • Completed" vs "7:30 PM •
  // Completed"), so it belongs in the key: an ar↔en switch must refetch,
  // not serve the old locale's strings for up to staleTime 60s.
  return ['wallet', 'history', { page, perPage, from, to, locale }] as const;
}

async function fetchWalletHistoryPage({
  page,
  perPage,
  from,
  to,
  locale = 'en',
}: WalletHistoryArgs & { locale?: 'ar' | 'en' }): Promise<WalletHistoryPage> {
  const params: Record<string, string> = { page: String(page), perPage: String(perPage) };
  if (from) params.from = from;
  if (to) params.to = to;
  const raw = await fetcher<{
    transactions: TransactionApi[];
    total: number;
    hasMore: boolean;
  }>('/wallet/history', { params });
  return {
    transactions: adaptTransactionList(raw.transactions, locale),
    total: raw.total,
    hasMore: raw.hasMore,
  };
}

export function useWalletHistory(params?: WalletHistoryParams) {
  const { page = 1, perPage = 20, from, to } = params ?? {};
  // P2-207 (corrects the run-#133 rider comment): locale goes into the
  // query KEY, not just the closure. The [locale] remount guarantee does
  // NOT bust the React Query cache — the same key would keep serving the
  // previous locale's rendered strings for up to staleTime 60s.
  const locale = useLocale() as 'ar' | 'en';
  return useQuery<WalletHistoryPage, FetchError>({
    queryKey: walletHistoryKey({ page, perPage, from, to, locale }),
    queryFn: () => fetchWalletHistoryPage({ page, perPage, from, to, locale }),
    staleTime: 60_000,
    retry: false,
  });
}

/** Page size shared by the paged ledger (P2-461) — matches the plain useWalletHistory default. */
export const WALLET_HISTORY_PAGE_SIZE = 20;

/**
 * P2-461 (PR-Agent r2): flatten ledger pages, deduped by transaction id.
 * Offset pagination can repeat a row across page boundaries when a money
 * event lands server-side between two page fetches (row shift); the dedupe
 * keeps the receipt list truthful and React keys unique. First occurrence
 * wins (pages append oldest-last, so the newest copy — already shown — stays).
 */
export function flattenLedgerPages(pages: WalletHistoryPage[] | undefined): Transaction[] {
  if (!pages?.length) return [];
  const byId = new Map<string, Transaction>();
  for (const page of pages) {
    for (const txn of page.transactions) {
      if (!byId.has(txn.id)) byId.set(txn.id, txn);
    }
  }
  return Array.from(byId.values());
}

/**
 * P2-461 (run #265): paged wallet ledger — the wallet screen previously
 * rendered ONLY page 1 of the paginated history (Reviewer B run #265 P1),
 * silently hiding every transaction past the first 20 from the UI. This
 * infinite query reuses the SAME per-page fetch + locale-aware adaptation
 * as useWalletHistory and shares the `['wallet','history', …]` key prefix,
 * so the existing money-moved invalidations (useMatchActions join/leave,
 * useTopup verify — plain `invalidateQueries({queryKey:['wallet','history']})`)
 * keep clearing paged pages too (react-query prefix matching).
 */
export function useWalletHistoryInfinite(perPage: number = WALLET_HISTORY_PAGE_SIZE) {
  const locale = useLocale() as 'ar' | 'en';
  return useInfiniteQuery<
    WalletHistoryPage,
    FetchError,
    InfiniteData<WalletHistoryPage, number>,
    readonly ['wallet', 'history', 'infinite', 'ar' | 'en', number],
    number
  >({
    // PR-Agent r1 (run #265): perPage rides the key — P2-15 says EVERY
    // filter is in the key, and a parameter outside the key would let two
    // different-size callers silently share one cache entry.
    queryKey: ['wallet', 'history', 'infinite', locale, perPage] as const,
    initialPageParam: 1,
    queryFn: ({ pageParam }) =>
      fetchWalletHistoryPage({ page: pageParam, perPage, locale }),
    getNextPageParam: (lastPage, allPages) =>
      lastPage.hasMore ? allPages.length + 1 : undefined,
    staleTime: 60_000,
    retry: false,
  });
}

/** Safety cap on pages fetched for a single export (20 pages x 100 rows = 2,000; the page reports truncation so the caller can cancel). */
export const WALLET_EXPORT_MAX_PAGES = 20;

/**
* P2-119: imperatively collects every history page (perPage 100) for an
* optional range until hasMore=false. Pages go through the same query key
* as useWalletHistory so they share the React Query cache.
*/
export function useFetchAllWalletHistory() {
  const queryClient = useQueryClient();
  // P2-207: exports render the SAME localized descriptions as the screen.
  // Without this, adaptTransactionList defaulted to 'en' and Arabic users
  // got EN clock strings in their financial CSV. useLocale() default keeps
  // the call-site unchanged; the optional override serves non-hook contexts.
  const hookLocale = useLocale() as 'ar' | 'en';
  return async (
    range: { from?: string; to?: string },
    opts?: { locale?: 'ar' | 'en' },
  ): Promise<{ rows: Transaction[]; truncated: boolean }> => {
    const locale = opts?.locale ?? hookLocale;
    const perPage = 100;
    const all: Transaction[] = [];
    let truncated = false;
    for (let page = 1; page <= WALLET_EXPORT_MAX_PAGES; page++) {
      const args = { page, perPage, from: range.from, to: range.to, locale };
      const data = await queryClient.fetchQuery<WalletHistoryPage, FetchError>({
        queryKey: walletHistoryKey(args),
        queryFn: () => fetchWalletHistoryPage(args),
        staleTime: 60_000,
      });
      all.push(...data.transactions);
      if (!data.hasMore) break;
      // PR-Agent IMPORTANT (run #84): the cap exists, but hitting it used to
      // end in a SILENTLY partial financial CSV + success toast. Flag it —
      // the caller cancels the export and tells the user to narrow the range.
      if (page === WALLET_EXPORT_MAX_PAGES) truncated = true;
    }
    return { rows: all, truncated };
  };
}

// ─── Top Up Wallet (legacy dummy) — REMOVED (P2-331, run #197) ──────
// useTopupWallet deleted: it called the removed legacy dummy top-up endpoint
// (client-supplied amount self-credit). The ONLY top-up path is the Moyasar
// hosted form (TopupSheet → intent → verify, see useTopup hooks).

// ─── Pay from Wallet — REMOVED (run #58) ─────────────────────────
// usePayWallet deleted: it called the removed POST /wallet/pay endpoint
// (client-supplied amount for a MATCH_FEE debit — no server-side pricing).
// Match fees are charged server-side inside joinMatch (in-tx, server price).
// Had zero consumers. See docs/plans/run58-review-sweep/00-retro.md.
