'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { classifyError, errorKey } from '@/lib/error-classify';
import { formatMoney, formatShortDate, riyadhDateFromYMD } from '@/lib/format';
import {
    ArrowLeft,
    Plus,
    Info,
    CreditCard,
    Trophy,
    Wallet,
    CornerDownLeft,
    ShoppingBag,
    FileText,
    AlertTriangle,
    X,
    Download,
    Loader2,
    Calendar,
} from 'lucide-react';
import {
    useWalletBalance,
    useWalletHistoryInfinite,
    useFetchAllWalletHistory,
    flattenLedgerPages,
} from '@/hooks/useWallet';
import { useAppStore } from '@/store/useAppStore';
import { useNow } from '@/hooks/useNow';
import BottomSheet from '@/components/layout/BottomSheet';
import DateTimeOverlayInput from '@/components/host/DateTimeOverlayInput';
import ErrorState from '@/components/ui/ErrorState';
import EmptyState from '@/components/ui/EmptyState';
import ReceiptSheet from '@/components/wallet/ReceiptSheet';
import OfflineBanner from '@/components/layout/OfflineBanner';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { buildWalletCsv, toIsoDateRange, walletCsvFilename } from '@/lib/wallet-csv';
import { downloadTextAsFile } from '@/lib/download';
import type { Transaction } from '@/types';
import { useTopupConfig, useLatestTopupIntent } from '@/hooks/useTopup';
import TopupSheet from '@/components/wallet/TopupSheet';

function getTransactionIcon(icon: string) {
    switch (icon) {
        case 'match':
            return <Trophy className="w-5 h-5 text-brand-green" strokeWidth={1.5} />;
        case 'wallet':
            return <Wallet className="w-5 h-5 text-blue-500" strokeWidth={1.5} />;
        case 'refund':
            return <CornerDownLeft className="w-5 h-5 text-brand-green" strokeWidth={1.5} />;
        case 'store':
            return <ShoppingBag className="w-5 h-5 text-brand-red" strokeWidth={1.5} />;
        default:
            return <Wallet className="w-5 h-5 text-gray-400" strokeWidth={1.5} />;
    }
}

function groupTransactionsByDay(
    transactions: Transaction[],
    t: (key: string) => string,
    nowMs: number,
) {
    // Hydration-safe clock (run #50, P2-59): `now` is passed in from the
    // component's useNow() — null during SSR and the first client render, so
    // both sides bucket identically ("Earlier"). Previously a render-path
    // new Date()/Date.now() (Reviewer A, run #50; same class as the run-#40
    // MatchCard and run-#49 messages fixes).
    const today = new Date(nowMs).toDateString();
    const yesterday = new Date(nowMs - 86400000).toDateString();

    const groups: { label: string; items: Transaction[] }[] = [];
    const todayItems = transactions.filter(
        (t) => new Date(t.createdAt).toDateString() === today
    );
    const yesterdayItems = transactions.filter(
        (t) => new Date(t.createdAt).toDateString() === yesterday
    );
    const olderItems = transactions.filter((t) => {
        const d = new Date(t.createdAt).toDateString();
        return d !== today && d !== yesterday;
    });

    if (todayItems.length) groups.push({ label: t('wallet.today'), items: todayItems });
    if (yesterdayItems.length) groups.push({ label: t('wallet.yesterday'), items: yesterdayItems });
    if (olderItems.length) groups.push({ label: t('wallet.earlier'), items: olderItems });

    return groups;
}

export default function WalletPage() {
    const router = useRouter();
    const t = useTranslations();
    const intlLocale = useLocale() as 'ar' | 'en';
    // F5 (run #206): the receipt sheet's target tx — null = closed.
    const [receiptTxId, setReceiptTxId] = useState<string | null>(null);
    const showToast = useAppStore((s) => s.showToast);

    // ── Export sheet state (P2-119) ──
    const [showExportSheet, setShowExportSheet] = useState(false);
    const [exportFrom, setExportFrom] = useState('');
    const [exportTo, setExportTo] = useState('');
    const [exportError, setExportError] = useState('');
    const [exporting, setExporting] = useState(false);

    // ── Data fetching via React Query ──
    const {
        data: balanceData,
        isLoading: balanceLoading,
        error: balanceError,
        refetch: retryBalance,
    } = useWalletBalance();

    const {
        data: historyPages,
        isLoading: historyLoading,
        error: historyError,
        refetch,
        hasNextPage,
        fetchNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
    } = useWalletHistoryInfinite();

    const fetchAllHistory = useFetchAllWalletHistory();
    // P0-2 (run #169) / P2-331 (run #197): the Moyasar hosted-form flow
    // (TopupSheet) is the ONLY top-up surface. The legacy dummy self-credit
    // modal was removed with its API route; when the server flag is off the
    // sheet renders a truthful "top-up unavailable" notice instead.
    // P2-331 (run #197): the config query is now the SINGLE availability
    // source (the legacy dummy modal is gone). Tri-state so an enabled server
    // never reads as "unavailable" while its config loads or if the request
    // fails (PR-Agent r1 MINOR on PR #232): loading → neutral notice,
    // error → classified copy + retry, else the server's explicit flag.
    const {
        data: topupConfig,
        isLoading: topupConfigLoading,
        error: topupConfigError,
        refetch: refetchTopupConfig,
    } = useTopupConfig();
    const topupAvailability: boolean | 'loading' | 'error' = topupConfigError
        ? 'error'
        : topupConfigLoading
          ? 'loading'
          : topupConfig?.enabled === true;
    // P2-279 (run #176): newest top-up attempt — the player-visible trace of
    // an attempt that never landed (failed 3DS / abandoned verify). The card
    // renders ONLY for a pending attempt; credited attempts already show as
    // ledger transactions below. t_b8468d98: status 'failed' (the reconcile
    // sweep expired the abandoned intent) never renders the card either —
    // a fresh top-up opens a new intent, so the stale amber banner clears.
    const { data: latestTopup } = useLatestTopupIntent({
        // P2-331 r3 (PR-Agent r2 MINOR): the pending-attempt TRACE is a
        // money-surface record — a charged-but-uncredited intent must stay
        // visible even while the config request is loading/failed or the
        // flag is off. The endpoint itself is flag-independent server-side
        // (getLatestIntent) and throttled 60/min, so it always runs.
        enabled: true,
    });
    const pendingTopup =
        latestTopup?.intent?.status === 'pending' ? latestTopup.intent : null;
    const [showTopupSheet, setShowTopupSheet] = useState(false);

    const closeExportSheet = () => {
        setShowExportSheet(false);
        setExportError('');
    };

    const handleExport = async () => {
        setExportError('');
        const range = toIsoDateRange(exportFrom, exportTo);
        if (range.inverted) {
            setExportError(t('wallet.exportInvalidRange'));
            return;
        }
        setExporting(true);
        try {
            const { rows, truncated } = await fetchAllHistory({
                from: range.from,
                to: range.to,
            });
            // PR-Agent IMPORTANT (run #84): never hand the user a silently
            // partial financial CSV — cancel and tell them to narrow the
            // range instead.
            if (truncated) {
                showToast(t('wallet.exportTooMany'), 'info');
                return;
            }
            if (rows.length === 0) {
                showToast(t('wallet.exportEmpty'), 'info');
                return;
            }
            // BOM so spreadsheet apps read the file as UTF-8.
            downloadTextAsFile(
                '\uFEFF' + buildWalletCsv(rows),
                walletCsvFilename(new Date()),
                'text/csv;charset=utf-8',
            );
            showToast(t('wallet.exportSuccess'), 'success');
            closeExportSheet();
        } catch {
            // error-message standard: what happened + what to do next.
            showToast(`${t('errors.exportFailed')} ${t('errors.exportFailedDetail')}`, 'error');
        } finally {
            setExporting(false);
        }
    };

    // Use API data only; show skeleton while loading
    const balance = balanceData?.balance ?? 0;
    // P2-461: pages flattened (deduped by id — PR-Agent r2: an offset shift
    // between page fetches can repeat one row; dedupe keeps receipts truthful
    // and React keys unique). Day-grouping consumes the same Transaction[].
    const transactions: Transaction[] = flattenLedgerPages(historyPages?.pages);
    // P2-129 (run #92): real network state — a fetch ERROR is not proof of
    // being offline (run #92 play-feed fix, same class). The wallet is a
    // money surface: offline must never read as live.
    const isOnline = useOnlineStatus();
    // Hydration-safe wall clock (P2-59, run #50): null during SSR and the
    // first client render; 0 buckets all transactions as "Earlier" on that
    // one render, then the real clock buckets by the device's day boundary.
    const now = useNow();
    const groups = groupTransactionsByDay(transactions, t, now ?? 0);

    return (
        <div className="pb-4">
            {/* ── Header ────────────────────────────── */}
            <div className="flex-shrink-0 bg-white px-4 pt-3 pb-2">
                <div className="flex items-center gap-3">
                    <button
                        onClick={() => router.back()}
                        className="w-10 h-10 min-h-hit min-w-hit flex items-center justify-center"
                        aria-label={t('common.back')}
                    >
                        <ArrowLeft className="w-5 h-5 text-brand-black rtl:-scale-x-100" strokeWidth={2} />
                    </button>
                    <h1 className="text-lg font-bold text-brand-black flex-1 text-center">
                        {t('wallet.title')}
                    </h1>
                </div>
            </div>

            {/* P2-129 (run #92): real-network offline banner — money surface
                must never read as live (mirrors clubs/profile pattern). */}
            <OfflineBanner isOffline={!isOnline} className="mx-4 mt-2" />

            {/* ── Balance Card with loading/error states ── */}
            <div className="bg-white mx-4 mt-4 rounded-2xl p-6 text-center">
                {balanceLoading ? (
                    <>
                        <div className="h-3 w-24 bg-gray-200 rounded-full mx-auto animate-pulse" />
                        <div className="h-10 w-32 bg-gray-200 rounded-full mx-auto mt-3 animate-pulse" />
                    </>
                ) : balanceError ? (
                    <ErrorState
                        title={t(errorKey(classifyError(balanceError)))}
                        onRetry={() => void retryBalance()}
                        retryLabel={t('common.retry')}
                    />
                ) : (
                    <>
                        <p className="text-xs text-brand-green font-semibold uppercase tracking-widest">
                            {t('wallet.availableBalance')}
                        </p>
                        <div className="flex items-baseline justify-center gap-2 mt-2">
                            <span className="text-4xl font-extrabold text-brand-black">
                                {formatMoney(balance, intlLocale)}
                            </span>
                        </div>
                        {!isOnline && balanceData !== undefined && (
                            <p className="text-[11px] text-gray-400 mt-2" role="status">
                                {t('wallet.offlineBalanceNote')}
                            </p>
                        )}
                    </>
                )}
            </div>

            {/* ── P2-279: last top-up attempt (pending only) ── */}
            {pendingTopup && (
                <div
                    className="mx-4 mt-3 rounded-2xl border border-amber-300 bg-amber-50 p-4"
                    role="status"
                >
                    <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <p className="text-sm font-bold text-amber-900">
                                {t('wallet.topup.lastAttemptPendingTitle')}
                            </p>
                            <p className="text-xs text-amber-800 mt-1 leading-relaxed">
                                {t('wallet.topup.lastAttemptPendingBody', {
                                    amount: formatMoney(
                                        pendingTopup.amountSar,
                                        intlLocale
                                    ),
                                })}
                            </p>
                        </div>
                        <button
                            onClick={() => setShowTopupSheet(true)}
                            className="shrink-0 rounded-full bg-amber-500 px-3 py-1.5 text-xs font-semibold text-white active:scale-95 transition-transform"
                        >
                            {t('wallet.topup.lastAttemptRetry')}
                        </button>
                    </div>
                </div>
            )}

            {/* ── Action Buttons ───────────────────── */}
            <div className="flex justify-center gap-6 mt-6 px-4">
                {[
                    { icon: Plus, label: t('wallet.topUp'), active: true, onClick: () => setShowTopupSheet(true) },
                    // D-20261127-02: balance is in-app credit only — no cash-out exists, so this
                    // slot explains the credit terms instead of advertising a withdrawal.
                    { icon: Info, label: t('wallet.credit'), active: false, onClick: () => showToast(t('wallet.creditNote'), 'info') },
                    { icon: CreditCard, label: t('wallet.cards'), active: false, onClick: () => showToast(t('wallet.comingSoon'), 'info') },
                    { icon: Download, label: t('wallet.export'), active: false, onClick: () => setShowExportSheet(true) },
                ].map((action) => (
                    <button
                        key={action.label}
                        onClick={action.onClick}
                        aria-label={action.label}
                        className="flex flex-col items-center gap-2"
                    >
                        <div
                            className={`w-14 h-14 rounded-full flex items-center justify-center active:scale-95 transition-transform ${
                                action.active
                                    ? 'bg-brand-green text-white shadow-[0_4px_20px_rgba(37,65,50,0.4)]'
                                    : 'bg-gray-100 text-gray-600 border border-gray-200'
                            }`}
                        >
                            <action.icon className="w-6 h-6" strokeWidth={1.5} />
                        </div>
                        <span className={`text-xs font-medium ${action.active ? 'text-gray-600' : 'text-gray-400'}`}>{action.label}</span>
                    </button>
                ))}
            </div>

            {/* ── Divider ──────────────────────────── */}
            <div className="h-2 bg-brand-bg mt-6" />

            {/* ── Recent Activity with 5 UX states ── */}
            <div className="px-4 pt-[var(--top-safe-inset)] pb-4">
                <div className="flex items-center justify-between mb-4">
                    <h2 className="text-base font-bold text-brand-black">
                        {t('wallet.transactions')}
                    </h2>
                </div>

                {/* Loading state */}
                {historyLoading && (
                    <div className="space-y-4">
                        {[1, 2, 3].map((i) => (
                            <div key={i} className="flex items-center gap-3 animate-pulse">
                                <div className="w-10 h-10 rounded-full bg-gray-100 flex-shrink-0" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-4 bg-gray-100 rounded w-1/2" />
                                    <div className="h-3 bg-gray-100 rounded w-1/3" />
                                </div>
                                <div className="h-5 bg-gray-100 rounded w-16" />
                            </div>
                        ))}
                    </div>
                )}

                {/* Error state */}
                {historyError && !historyLoading && (
                    <div
                        className="flex flex-col items-center justify-center py-12"
                        role="status"
                        data-testid="wallet-history-error"
                    >
                        <div className="w-14 h-14 rounded-full bg-brand-red/10 flex items-center justify-center mb-3">
                            <AlertTriangle className="w-7 h-7 text-brand-red" strokeWidth={1.5} />
                        </div>
                        <p className="text-sm text-gray-400 text-center">
                            {t(errorKey(classifyError(historyError)))}
                        </p>
                        {/* P2-260: money-surface reassurance. */}
                        <p className="text-xs text-gray-400 text-center mt-1 mb-4">
                            {t('errors.noMoneyTaken')}
                        </p>
                        <button
                            onClick={() => refetch()}
                            className="bg-brand-green text-white px-5 py-2 rounded-full text-sm font-bold active:scale-95 transition-transform"
                        >
                            {t('common.retry')}
                        </button>
                    </div>
                )}

                {/* Empty state (API returned no transactions) — shared component (P2-247 adoption, run #172) */}
                {!historyLoading && !historyError && historyPages && transactions.length === 0 && (
                    <EmptyState
                        icon={Wallet}
                        title={t('wallet.noTransactions')}
                        description={t('wallet.noTransactionsDescription')}
                    />
                )}

                {/* Populated state — grouped transactions */}
                {!historyLoading && !historyError && transactions.length > 0 && groups.length > 0 && (
                    <>
                        {groups.map((group) => (
                            <div key={group.label} className="mb-4">
                                <p className="text-[10px] font-bold text-brand-green uppercase tracking-widest mb-3">
                                    {group.label}
                                </p>
                                <div className="space-y-4">
                                    {group.items.map((txn) => (
                                        <button
                                            key={txn.id}
                                            type="button"
                                            onClick={() => setReceiptTxId(txn.id)}
                                            className="w-full flex items-center gap-3 text-left"
                                        >
                                            <div className="w-10 h-10 rounded-full bg-gray-50 flex items-center justify-center flex-shrink-0">
                                                {getTransactionIcon(txn.icon)}
                                            </div>
                                            <div className="flex-1 min-w-0">
                                                <p className="text-sm font-semibold text-brand-black truncate">
                                                    {txn.title}
                                                </p>
                                                <p className="text-xs text-gray-400 mt-0.5">
                                                    {txn.description}
                                                </p>
                                            </div>
                                            <div className="flex items-center gap-2 flex-shrink-0">
                                                <span
                                                    className={`text-sm font-bold ${
                                                        txn.type === 'credit'
                                                            ? 'text-brand-green'
                                                            : 'text-brand-red'
                                                    }`}
                                                >
                                                    {formatMoney(
                                                        txn.type === 'credit'
                                                            ? txn.amount
                                                            : -txn.amount,
                                                        intlLocale,
                                                    )}
                                                </span>
                                                <FileText className="w-4 h-4 text-gray-300" strokeWidth={1.5} />
                                            </div>
                                        </button>
                                    ))}
                                </div>
                            </div>
                        ))}

                        {/* P2-461 (run #265): load-more — appends older pages under
                            the ledger (notification-sheet pattern: classified error
                            line above the button, spinner + label swap while busy). */}
                        {hasNextPage && (
                            <div className="flex flex-col items-center gap-2 pt-1 pb-4">
                                {isFetchNextPageError && !isFetchingNextPage && (
                                    <p role="status" className="text-xs font-medium text-brand-red text-center px-4">
                                        {t('wallet.loadMoreError')}
                                    </p>
                                )}
                                <button
                                    type="button"
                                    onClick={() => void fetchNextPage()}
                                    disabled={isFetchingNextPage}
                                    aria-busy={isFetchingNextPage}
                                    className="flex items-center gap-2 px-5 py-2.5 rounded-full border border-gray-200 text-xs font-semibold text-brand-black active:scale-95 transition-transform disabled:opacity-60"
                                >
                                    {isFetchingNextPage && (
                                        <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={2} aria-hidden="true" />
                                    )}
                                    {isFetchingNextPage
                                        ? t('common.loading')
                                        : t('wallet.loadMore')}
                                </button>
                            </div>
                        )}

                    </>
                )}
            </div>
            {/* ══════════════════════════════════════
                TOP-UP SHEET (P0-2 Moyasar hosted form — the only top-up surface)
            ═══════════════════════════════════ */}
            <TopupSheet
                isOpen={showTopupSheet}
                onClose={() => setShowTopupSheet(false)}
                onCredited={() => showToast(t('wallet.topup.successBody'), 'success')}
                minAmount={topupConfig?.minAmount ?? 5}
                maxAmount={topupConfig?.maxAmount ?? 2000}
                enabled={topupAvailability}
                refetchConfig={() => void refetchTopupConfig()}
                topupConfigError={topupConfigError}
            />

            {/* ══════════════════════════════════════
                RECEIPT SHEET (F5 — proof-of-payment per history row)
            ═══════════════════════════════════ */}
            <ReceiptSheet
                txId={receiptTxId}
                open={receiptTxId !== null}
                onClose={() => setReceiptTxId(null)}
                locale={intlLocale}
            />

            {/* ══════════════════════════════════════
                EXPORT SHEET (P2-119)
            ═══════════════════════════════════ */}
            <BottomSheet open={showExportSheet} onClose={closeExportSheet} widthClass="max-w-xl">
                <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
                    <div className="w-10 h-1 rounded-full bg-gray-300" />
                </div>

                <div className="flex-1 overflow-y-auto scroll-container min-h-0 px-5 pb-6">
                    <div className="flex items-center justify-between mb-4">
                        <h2 className="text-lg font-bold text-brand-black">{t('wallet.exportTitle')}</h2>
                        <button
                            onClick={closeExportSheet}
                            aria-label={t('wallet.closeModal')}
                            className="w-8 h-8 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-100"
                        >
                            <X className="w-5 h-5 text-gray-500" strokeWidth={2} />
                        </button>
                    </div>

                    <div className="grid grid-cols-2 gap-3 mb-4">
                        <DateTimeOverlayInput
                            type="date"
                            value={exportFrom}
                            max={exportTo || undefined}
                            onChange={(v) => { setExportFrom(v); setExportError(''); }}
                            label={t('wallet.exportFrom')}
                            display={
                                <div className="flex items-center gap-2">
                                    <Calendar className="w-4 h-4 text-gray-400" strokeWidth={1.5} />
                                    <span className="text-sm font-bold text-brand-black">
                                        {exportFrom
                                            ? formatShortDate(riyadhDateFromYMD(exportFrom), intlLocale)
                                            : t('wallet.exportPickDate')}
                                    </span>
                                </div>
                            }
                        />
                        <DateTimeOverlayInput
                            type="date"
                            value={exportTo}
                            min={exportFrom || undefined}
                            onChange={(v) => { setExportTo(v); setExportError(''); }}
                            label={t('wallet.exportTo')}
                            display={
                                <div className="flex items-center gap-2">
                                    <Calendar className="w-4 h-4 text-gray-400" strokeWidth={1.5} />
                                    <span className="text-sm font-bold text-brand-black">
                                        {exportTo
                                            ? formatShortDate(riyadhDateFromYMD(exportTo), intlLocale)
                                            : t('wallet.exportPickDate')}
                                    </span>
                                </div>
                            }
                        />
                    </div>

                    {exportError && (
                        <p role="alert" className="text-sm text-brand-red mb-3 text-center">{exportError}</p>
                    )}

                    <button
                        onClick={handleExport}
                        disabled={exporting}
                        className="w-full py-4 rounded-2xl bg-brand-green text-white text-sm font-bold
                            shadow-[0_4px_20px_rgba(37,65,50,0.4)]
                            active:scale-[0.98] transition-transform
                            disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed disabled:shadow-none"
                    >
                        {exporting ? t('payment.processing') : t('wallet.exportCsv')}
                    </button>
                </div>
            </BottomSheet>
        </div>
    );
}
