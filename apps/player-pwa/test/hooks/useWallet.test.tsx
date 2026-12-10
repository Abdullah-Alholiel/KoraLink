import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import React from 'react';

// Mock fetcher
const mockFetcher = vi.fn();
vi.mock('@/lib/fetcher', () => ({
  fetcher: (...args: unknown[]) => mockFetcher(...args),
  FetchError: class FetchError extends Error {
    status: number;
    url: string;
    constructor(msg: string, status: number, url: string) {
      super(msg);
      this.name = 'FetchError';
      this.status = status;
      this.url = url;
    }
  },
}));

import {
  useWalletBalance,
  useWalletHistory,
  useWalletHistoryInfinite,
  useFetchAllWalletHistory,
  flattenLedgerPages,
} from '@/hooks/useWallet';

// Wrapper with QueryClientProvider (+ NextIntl — useLocale() in the hooks)
function createWrapper() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return {
    wrapper: ({ children }: { children: React.ReactNode }) => (
      <NextIntlClientProvider messages={enMessages} locale="en">
        <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
      </NextIntlClientProvider>
    ),
    queryClient,
  };
}

// Helper: build API-shaped transaction row
function makeApiTransaction(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    id: 'txn_1',
    user_id: 'u1',
    type: 'DEBIT' as const,
    amount: '45.00',
    reference_type: 'MATCH_FEE' as const,
    reference_id: 'ref1',
    idempotency_key: 'ik1',
    status: 'Completed' as const,
    created_at: new Date().toISOString(),
    ...overrides,
  };
}

describe('useWallet hooks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('useWalletBalance', () => {
    it('fetches wallet balance from /wallet/balance', async () => {
      // API returns string balance
      const apiBalance = { balance: '150.00' };
      mockFetcher.mockResolvedValue(apiBalance);

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletBalance(), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockFetcher).toHaveBeenCalledWith('/wallet/balance');
      // Adapted: string → number
      expect(result.current.data).toEqual({ balance: 150, currency: 'SAR' });
    });

    it('handles network error', async () => {
      mockFetcher.mockRejectedValue(new Error('Network error'));

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletBalance(), { wrapper });

      await waitFor(() => expect(result.current.isError).toBe(true));
      expect(result.current.data).toBeUndefined();
    });
  });

  describe('useWalletHistory', () => {
    it('fetches transaction history from /wallet/history', async () => {
      const apiTxn = makeApiTransaction();
      mockFetcher.mockResolvedValue({ transactions: [apiTxn], total: 1, hasMore: false });

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletHistory(), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      // P2-15: paging params are ALWAYS sent and are part of the query key.
      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '1', perPage: '20' },
      });
      expect(result.current.data?.transactions).toHaveLength(1);
      const txn = result.current.data!.transactions[0];
      expect(txn.id).toBe('txn_1');
      expect(txn.type).toBe('debit');
      expect(txn.category).toBe('match_payment');
      expect(txn.amount).toBe(45);
      expect(txn.currency).toBe('SAR');
    });

    it('sends page 2 params when asked (query key varies by page)', async () => {
      mockFetcher.mockResolvedValue({ transactions: [], total: 0, hasMore: false });

      const { wrapper } = createWrapper();
      const { result } = renderHook(
        () => useWalletHistory({ page: 2, perPage: 50 }),
        { wrapper },
      );

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '2', perPage: '50' },
      });
    });

    it('handles empty transaction history', async () => {
      mockFetcher.mockResolvedValue({ transactions: [], total: 0, hasMore: false });

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletHistory(), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      expect(result.current.data?.transactions).toHaveLength(0);
    });

    it('adapts CREDIT transactions correctly', async () => {
      const apiTxn = makeApiTransaction({
        type: 'CREDIT',
        amount: '200.00',
        reference_type: 'TOPUP',
      });
      mockFetcher.mockResolvedValue({ transactions: [apiTxn], total: 1, hasMore: false });

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletHistory(), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      const txn = result.current.data!.transactions[0];
      expect(txn.type).toBe('credit');
      expect(txn.category).toBe('topup');
      expect(txn.amount).toBe(200);
    });

    // P2-207: locale renders the cached descriptions, so it MUST be part of
    // the query key — an ar↔en switch must produce a fresh fetch, never the
    // old locale's strings from cache (staleTime window).
    it('does not reuse a locale-less legacy cache entry (locale is part of the key)', async () => {
      const apiTxn = makeApiTransaction();
      mockFetcher.mockResolvedValue({ transactions: [apiTxn], total: 1, hasMore: false });

      const { wrapper, queryClient } = createWrapper();

      // Seed the cache the way a PRE-FIX en session would have: the legacy
      // locale-less key shape. The hook (new shape, locale:'en') must treat
      // it as a DIFFERENT entry and fetch fresh.
      queryClient.setQueryData(
        ['wallet', 'history', { page: 1, perPage: 20, from: undefined, to: undefined }],
        { transactions: [], total: 0, hasMore: false },
      );

      const { result } = renderHook(() => useWalletHistory(), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      // The fetch happened despite a populated legacy entry — keys differ.
      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '1', perPage: '20' },
      });
      // And the data came from the fetch, not the seeded legacy entry.
      expect(result.current.data?.transactions).toHaveLength(1);
      // The locale-carrying entry is now the one in the cache.
      expect(queryClient.getQueryData(['wallet', 'history', { page: 1, perPage: 20, from: undefined, to: undefined, locale: 'en' }])).toBeDefined();
    });

    it('serves a warm same-locale entry without refetching (cache still works)', async () => {
      mockFetcher.mockResolvedValue({ transactions: [], total: 0, hasMore: false });
      const { wrapper, queryClient } = createWrapper();

      const { result } = renderHook(() => useWalletHistory(), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const enFetchCount = mockFetcher.mock.calls.length;

      // A second mount with the same args + same locale hits the cache —
      // adding locale to the key did not break caching, only cross-locale
      // collisions.
      const { result: result2 } = renderHook(() => useWalletHistory(), { wrapper });
      await waitFor(() => expect(result2.current.isSuccess).toBe(true));
      expect(mockFetcher.mock.calls.length).toBe(enFetchCount);
      expect(queryClient.getQueryData(['wallet', 'history', { page: 1, perPage: 20, from: undefined, to: undefined, locale: 'en' }])).toBeDefined();
    });
  });

  // P2-461 (run #265): paged ledger for the wallet screen. The screen
  // previously rendered ONLY page 1 (Reviewer B run #265 P1) — this hook
  // appends older pages via fetchNextPage. Pins: page-1 fetch, append order,
  // hasMore-driven hasNextPage, and the ['wallet','history'] invalidation
  // prefix clearing the paged entry (money-moved invalidations in
  // useMatchActions/useTopup fire the PLAIN prefix key).
  describe('useWalletHistoryInfinite (paged ledger, P2-461)', () => {
    // Proven environment for driving fetchNextPage in this repo (the
    // useNotificationsFeed P2-352 suite): fake timers with auto-advance let
    // react-query's notify scheduler flush the appended page reliably.
    beforeEach(() => {
      vi.useFakeTimers({ shouldAdvanceTime: true });
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('fetches page 1 and reports hasNextPage from hasMore', async () => {
      const apiTxn = makeApiTransaction({ id: 'txn_p1' });
      mockFetcher.mockResolvedValue({ transactions: [apiTxn], total: 25, hasMore: true });

      const { wrapper } = createWrapper();
      const { result } = renderHook(() => useWalletHistoryInfinite(), { wrapper });

      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '1', perPage: '20' },
      });
      expect(result.current.data?.pages).toHaveLength(1);
      expect(result.current.data?.pages[0].transactions[0].id).toBe('txn_p1');
      expect(result.current.hasNextPage).toBe(true);
    });

    it('fetchNextPage appends the next page in order and stops at hasMore=false', async () => {
      const txnP1 = makeApiTransaction({ id: 'txn_page1' });
      const txnP2 = makeApiTransaction({ id: 'txn_page2' });
      // URL-routed by page param (vitest trap: mockResolvedValueOnce is
      // consumed by the wrong caller when more than one fetch races).
      mockFetcher.mockImplementation((...args: unknown[]) => {
        const params = (args[1] as { params: { page: string } }).params;
        if (params.page === '1') {
          return Promise.resolve({ transactions: [txnP1], total: 21, hasMore: true });
        }
        return Promise.resolve({ transactions: [txnP2], total: 21, hasMore: false });
      });

      const { wrapper, queryClient } = createWrapper();
      const { result, rerender } = renderHook(() => useWalletHistoryInfinite(), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));

      await act(async () => {
        await result.current.fetchNextPage();
      });
      // The CACHE is the source of truth; under fake timers the observer's
      // notification lands on the next React commit — force it with rerender
      // (proven interplay from the useNotificationsFeed P2-352 suite).
      await waitFor(() => {
        const cached = queryClient.getQueryData<{ pages: unknown[] }>(['wallet', 'history', 'infinite', 'en', 20]);
        expect(cached?.pages).toHaveLength(2);
      });
      rerender();
      await waitFor(() => expect(result.current.data?.pages).toHaveLength(2));

      expect(result.current.data?.pages).toHaveLength(2);
      const flatIds = (result.current.data?.pages ?? []).flatMap((p) => p.transactions.map((t) => t.id));
      expect(flatIds).toEqual(['txn_page1', 'txn_page2']);
      expect(result.current.hasNextPage).toBe(false);
    });

    it('is invalidated by the plain ["wallet","history"] prefix (money-moved invalidations reach it)', async () => {
      const apiTxn = makeApiTransaction();
      mockFetcher.mockResolvedValue({ transactions: [apiTxn], total: 1, hasMore: false });

      const { wrapper, queryClient } = createWrapper();
      const { result } = renderHook(() => useWalletHistoryInfinite(), { wrapper });
      await waitFor(() => expect(result.current.isSuccess).toBe(true));
      const callsAfterFirstFetch = mockFetcher.mock.calls.length;

      await act(async () => {
        await queryClient.invalidateQueries({ queryKey: ['wallet', 'history'] });
      });

      // The paged entry shares the prefix — the invalidation refetched it.
      expect(mockFetcher.mock.calls.length).toBeGreaterThan(callsAfterFirstFetch);
      expect(queryClient.getQueryData(['wallet', 'history', 'infinite', 'en', 20])).toBeDefined();
    });

    it('carries perPage in the query key (PR-Agent r1: two page sizes never share an entry)', async () => {
      mockFetcher.mockResolvedValue({ transactions: [], total: 0, hasMore: false });
      const { wrapper, queryClient } = createWrapper();

      renderHook(() => useWalletHistoryInfinite(50), { wrapper });
      await waitFor(() =>
        expect(
          queryClient.getQueryData(['wallet', 'history', 'infinite', 'en', 50]),
        ).toBeDefined(),
      );
      // The default-size entry was never created — keys differ per size.
      expect(queryClient.getQueryData(['wallet', 'history', 'infinite', 'en', 20])).toBeUndefined();
      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '1', perPage: '50' },
      });
    });
  });

  // PR-Agent r2 (run #265): offset pagination can repeat one row across a
  // page boundary when a money event lands server-side between page fetches
  // (row shift). The flatten is deduped so receipts stay truthful.
  describe('flattenLedgerPages (dedupe, PR-Agent r2)', () => {
    it('returns empty for undefined/empty pages', () => {
      expect(flattenLedgerPages(undefined)).toEqual([]);
      expect(flattenLedgerPages([])).toEqual([]);
    });

    it('concatenates pages in order', () => {
      const pages: {
        transactions: { id: string; amount: number }[];
        total: number;
        hasMore: boolean;
      }[] = [
        { transactions: [{ id: 'a', amount: 10 }], total: 2, hasMore: true },
        { transactions: [{ id: 'b', amount: 20 }], total: 2, hasMore: false },
      ];
      expect(flattenLedgerPages(pages as never).map((t) => t.id)).toEqual(['a', 'b']);
    });

    it('drops a row repeated across a page boundary (offset shift), first occurrence wins', () => {
      const pages: {
        transactions: { id: string; amount: number }[];
        total: number;
        hasMore: boolean;
      }[] = [
        { transactions: [{ id: 'dup', amount: 10 }], total: 3, hasMore: true },
        { transactions: [{ id: 'dup', amount: 99.99 }], total: 3, hasMore: false },
      ];
      const flat = flattenLedgerPages(pages as never);
      expect(flat).toHaveLength(1);
      expect(flat[0].amount).toBe(10); // first copy survives
    });
  });

  // P2-207 second half: the CSV export path previously called
  // fetchWalletHistoryPage WITHOUT locale → adaptTransactionList defaulted
  // to 'en', so Arabic users exported EN clock strings. The hook now reads
  // useLocale() and exports carry the active locale's rendering.
  describe('useFetchAllWalletHistory (export)', () => {
    it('exports through the locale-carrying cache key (en wrapper)', async () => {
      mockFetcher.mockResolvedValue({
        transactions: [makeApiTransaction()],
        total: 1,
        hasMore: false,
      });

      const { wrapper, queryClient } = createWrapper();
      const { result } = renderHook(() => useFetchAllWalletHistory(), { wrapper });

      let out: { rows: unknown[]; truncated: boolean } | undefined;
      await act(async () => {
        out = await result.current({ from: '2026-01-01', to: '2026-01-31' });
      });

      expect(out!.rows).toHaveLength(1);
      expect(out!.truncated).toBe(false);
      expect(mockFetcher).toHaveBeenCalledWith('/wallet/history', {
        params: { page: '1', perPage: '100', from: '2026-01-01', to: '2026-01-31' },
      });
      // The export populated the LOCALE-CARRYING key — proof the fix is in
      // the fetch path, not just the screen hook.
      expect(
        queryClient.getQueryData([
          'wallet',
          'history',
          { page: 1, perPage: 100, from: '2026-01-01', to: '2026-01-31', locale: 'en' },
        ]),
      ).toBeDefined();
    });

    it('renders AR clock strings in exported rows under an ar session', async () => {
      // Riyadh = UTC+3 fixed; 10:00Z = 13:00 wall = PM year-round (same
      // deterministic oracle as test/lib/adapter-clock-locale.test.ts —
      // never assert meridiem off `new Date()`; that flakes at night).
      mockFetcher.mockResolvedValue({
        transactions: [makeApiTransaction({ created_at: '2026-10-15T10:00:00.000Z' })],
        total: 1,
        hasMore: false,
      });
      const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
      });
      const arWrapper = ({ children }: { children: React.ReactNode }) => (
        <NextIntlClientProvider messages={enMessages} locale="ar">
          <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
        </NextIntlClientProvider>
      );

      const { result } = renderHook(() => useFetchAllWalletHistory(), { wrapper: arWrapper });
      let out: { rows: { description: string }[]; truncated: boolean } | undefined;
      await act(async () => {
        out = await result.current({});
      });

      // Arabic-Indic digits prove the AR path ran (the legacy bug exported
      // Latin "7:30 PM • Completed"). Meridiem itself is TZ-dependent —
      // never asserted; digits + the localized status are the locale oracle.
      // 2026-11-13 (P0-2 owner finding #6): the status localizes too — the
      // old English '• Completed' pin WAS the defect.
      expect(out!.rows[0].description).toMatch(/[\u0660-\u0669]/);
      expect(out!.rows[0].description).toContain('• مكتمل');
      expect(
        queryClient.getQueryData([
          'wallet',
          'history',
          { page: 1, perPage: 100, from: undefined, to: undefined, locale: 'ar' },
        ]),
      ).toBeDefined();
    });
  });

  // P2-331 (run #197): the legacy dummy top-up hook was REMOVED with its
  // API route (client-supplied amount self-credit). The Moyasar flow
  // (hooks/useTopup) is the only top-up path. This pin fails if it returns.
  describe('useTopupWallet — REMOVED (P2-331 pin)', () => {
    it('is no longer exported from hooks/useWallet', async () => {
      const mod = await import('@/hooks/useWallet');
      expect(mod).not.toHaveProperty('useTopupWallet');
    });
  });
});
