'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from 'next-intl';
import Image from 'next/image';
import { useTranslations } from 'next-intl';
import { ArrowLeft, Calendar, MapPin, Info, X, Plus, ShieldAlert, UserCheck } from 'lucide-react';
import { fetcher } from '@/lib/fetcher';
import { uuid } from '@/lib/uuid';
import { classifyError, errorKey } from '@/lib/error-classify';
import { formatMoney } from '@/lib/format';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import OfflineBanner from '@/components/layout/OfflineBanner';
import BottomSheet from '@/components/layout/BottomSheet';

interface PaymentSheetProps {
    isOpen: boolean;
    onClose: () => void;
    onPaySuccess: () => void;
    matchTitle: string;
    matchTime: string;
    matchLocation: string;
    matchId: string;
    price: number;
    /** D-20261204-03: itemised platform fee (SAR) — rendered as its own
     *  line before payment when provided (null/undefined hides the line). */
    platformFee?: number | null;
    /** ISO currency code the match price is denominated in (default 'SAR'). */
    currency?: string;
    walletBalance: number;
    /** Player-host responsibility: who operates this match (drives the notice). */
    isPlayerHosted?: boolean;
    bookingMode?: 'koralink' | 'self';
}

export default function PaymentSheet({
    isOpen,
    onClose,
    onPaySuccess,
    matchTitle,
    matchTime,
    matchLocation,
    matchId,
    price,
    platformFee,
    currency = 'SAR',
    walletBalance,
    isPlayerHosted,
    bookingMode,
}: PaymentSheetProps) {
    const t = useTranslations();
    const router = useRouter();
    // P2-257b (run #193): next-intl's useLocale() is the provider-correct
    // locale source (the old pathname.split fallback read 'en' under any
    // prefix-less path and diverged from the app's active locale wrapper).
    const locale = useLocale() as 'ar' | 'en';
    const isOnline = useOnlineStatus();
    const [agreed, setAgreed] = useState(false);
    const [isJoining, setIsJoining] = useState(false);
    const [joinError, setJoinError] = useState<string | null>(null);
    // P2-235: consent-policy expander state — the checkbox line shows the
    // opening of the policy; "Read full policy" expands it in place.
    const [policyExpanded, setPolicyExpanded] = useState(false);
    // Stable idempotency key per logical join+pay attempt. Slice 2: the key
    // rides the JOIN request — the server charges inside the join transaction
    // and replays return the original outcome (no double charge, no double seat).
    // Regenerates on page remount (the component instance survives sheet
    // close/reopen), which is safe: the server scopes the fee key per roster
    // episode — `join:<episodeId>:<key>` (matches.service.ts) — and leaveMatch
    // deletes the episode, so a leave→rejoin can never collide.
    const [idempotencyKey] = useState(() => uuid());

    const toPay = Math.max(0, price - walletBalance);
    const canAfford = walletBalance >= price;

    // Reset checkbox state when sheet closes
    useEffect(() => {
        if (!isOpen) {
            setAgreed(false);
            setJoinError(null);
            setPolicyExpanded(false);
        }
    }, [isOpen]);

    const handlePay = async () => {
        // P2-228: offline tap guard — never send a doomed join+pay request;
        // the CTA is also disabled below (both layers, play-page pattern).
        if (!agreed || isJoining || !isOnline) return;
        setIsJoining(true);
        setJoinError(null);
        try {
            // Slice 2 (player-host-responsibility): ONE server call joins AND
            // charges — the fee is debited inside the join transaction, so a
            // paid seat can never exist without its payment (and vice versa).
            // The idempotency key makes a retry return the original outcome.
            await fetcher(`/matches/${matchId}/join`, {
                method: 'POST',
                body: JSON.stringify({ idempotencyKey }),
            });
            onPaySuccess();
        } catch (err) {
            // P2-228 (error-message-standards): classify → authored localized
            // copy, never the raw backend English string. Money flow keeps the
            // "no money was taken" reassurance (the wallet debit is inside the
            // join tx, so any thrown error means nothing was charged).
            setJoinError(t(errorKey(classifyError(err))));
        } finally {
            setIsJoining(false);
        }
    };

    if (!isOpen) return null;

    return (
        <BottomSheet open={isOpen} onClose={onClose} maxHeightClass="max-h-[80dvh]">
            <div className="flex justify-center pt-3 pb-1 flex-shrink-0">
                <div className="w-10 h-1 rounded-full bg-gray-300" />
            </div>

            {/* Header */}
            <div className="flex items-center px-5 pb-4 relative flex-shrink-0">
                <button onClick={onClose} className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-50">
                    <ArrowLeft className="w-5 h-5 text-brand-black" strokeWidth={2} />
                </button>
                <h2 className="text-lg font-bold text-brand-black absolute left-1/2 -translate-x-1/2">
                    {t('payment.title')}
                </h2>
                <button onClick={onClose} className="ms-auto w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-50">
                    <X className="w-5 h-5 text-gray-400" strokeWidth={2} />
                </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto scroll-container min-h-0">
                {/* Match Card */}
                <div className="mx-5 rounded-2xl border border-gray-100 p-3 flex items-center gap-3">
                    <div className="w-16 h-16 rounded-xl overflow-hidden flex-shrink-0 relative">
                        <Image src="/images/stadium-bg.png" alt="Match" fill className="object-cover" />
                    </div>
                    <div className="flex-1 min-w-0">
                        <h3 className="text-sm font-bold text-brand-black">{matchTitle}</h3>
                        <div className="flex items-center gap-1 mt-1">
                            <Calendar className="w-3 h-3 text-gray-400" strokeWidth={1.5} />
                            <span className="text-xs text-gray-500">{matchTime}</span>
                        </div>
                        <div className="flex items-center gap-1 mt-0.5">
                            <MapPin className="w-3 h-3 text-gray-400" strokeWidth={1.5} />
                            <span className="text-xs text-gray-500 truncate">{matchLocation}</span>
                        </div>
                    </div>
                </div>

                {/* Price Breakdown */}
                <div className="mx-5 mt-5 space-y-3">
                    <div className="flex items-center justify-between">
                        <span className="text-sm text-gray-600">{t('payment.matchPrice')}</span>
                        <span className="text-sm font-bold text-brand-black">{formatMoney(price, locale, currency)}</span>
                    </div>
                    {/* D-20261204-03: itemised platform fee as its own line
                        BEFORE payment (truthful today — the fee is inside the
                        price, now shown broken out; hidden when unknown). */}
                    {typeof platformFee === 'number' && platformFee > 0 && (
                        <div className="flex items-center justify-between">
                            <span className="text-sm text-gray-600">{t('payment.platformFeeLine')}</span>
                            <span className="text-sm font-bold text-brand-black">{formatMoney(platformFee, locale, currency)}</span>
                        </div>
                    )}
                    <div className="flex items-center justify-between">
                        <span className="text-sm text-gray-600">{t('profile.wallet')}</span>
                        <span className="text-sm font-bold text-brand-black">{formatMoney(walletBalance, locale, currency)}</span>
                    </div>
                    <div className="h-px bg-gray-100" />
                    <div className="flex items-center justify-between">
                        <span className="text-base font-bold text-brand-black">{t('payment.amountDue')}</span>
                        <span className="text-xl font-extrabold text-brand-red">{formatMoney(toPay, locale, currency)}</span>
                    </div>
                </div>

                {/* Insufficient Balance Warning + Top-Up CTA */}
                {!canAfford && (
                    <div className="mx-5 mt-4 bg-amber-50 border border-amber-200 rounded-xl p-4">
                        <p className="text-sm font-semibold text-amber-800">{t('payment.insufficientBalance')}</p>
                        <p className="text-xs text-amber-600 mt-1">{t('payment.topUpToJoin')}</p>
                        <button
                            onClick={() => {
                                onClose();
                                router.push(`/${locale}/wallet`);
                            }}
                            className="mt-3 w-full flex items-center justify-center gap-2 bg-brand-green text-white text-sm font-bold py-2.5 rounded-xl active:scale-95 transition-transform"
                        >
                            <Plus className="w-4 h-4" strokeWidth={2} />
                            {t('wallet.topUp')}
                        </button>
                    </div>
                )}

                {/* Refund Policy */}
                <div className="mx-5 mt-5 bg-gray-50 rounded-2xl p-4">
                    <div className="flex items-start gap-3">
                        <Info className="w-5 h-5 text-gray-400 flex-shrink-0 mt-0.5" strokeWidth={2} />
                        <div>
                            <p className="text-sm font-bold text-brand-black">{t('payment.matchTitle')}</p>
                            <p className="text-xs text-gray-500 mt-1">{t('host.disclaimerText')}</p>
                        </div>
                    </div>
                </div>

                {/* Player-host responsibility notice (cycle player-host-responsibility):
                    joiners MUST see who operates the match BEFORE paying — amber warning
                    for self-booked (host runs ALL pitch ops), neutral for koralink-booked.
                    Absent for venue-hosted matches. */}
                {isPlayerHosted && bookingMode === 'self' && (
                    <div className="mx-5 mt-4 bg-amber-50 border border-amber-200 rounded-2xl p-4">
                        <div className="flex items-start gap-3">
                            <ShieldAlert className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" strokeWidth={2} />
                            <p className="text-xs text-amber-800 leading-relaxed">
                                {t('payment.selfHostedNotice')}
                            </p>
                        </div>
                    </div>
                )}
                {isPlayerHosted && bookingMode === 'koralink' && (
                    <div className="mx-5 mt-4 bg-gray-50 border border-gray-200 rounded-2xl p-4">
                        <div className="flex items-start gap-3">
                            <UserCheck className="w-5 h-5 text-brand-green flex-shrink-0 mt-0.5" strokeWidth={2} />
                            <p className="text-xs text-gray-600 leading-relaxed">
                                {t('payment.playerHostedNotice')}
                            </p>
                        </div>
                    </div>
                )}

                {/* Run #208 D2: the consent block MOVED to the pinned footer
                    (below) — reachable without scrolling at 360x640, the
                    owner's acceptance for D-20261113-32 defect #2. */}
            </div>

            {/* CTA — pinned footer. Run #208 D2 (D-20261113-32 defect #2):
                the consent control lives HERE, directly above the pay button,
                so the player never scrolls to find it before paying. The long
                policy text stays collapsible (P2-235 contract: full text, an
                in-place expander, never a code-side truncation). */}
            <div className="mx-5 mt-4 pb-8 flex-shrink-0">
                {/* Agree Checkbox. P2-366: the role=checkbox button IS the
                    44x44 target (h-11 w-11, in-row, no negative margins —
                    r3 lesson: margin-overflow overlaps the adjacent
                    disclaimer/policy text and mis-taps there silently
                    toggle consent; r2 lesson: don't stretch the row via
                    min-h-hit on the row div). Trade-off: collapsed policy
                    state grows this row ~12px (2 text lines ~32px -> 44px);
                    expanded state is text-driven and taller anyway. The
                    20px visual box is the inner span. */}
                <div className="flex items-start gap-3 mb-4">
                    <button
                        onClick={() => setAgreed(!agreed)}
                        role="checkbox"
                        aria-checked={agreed}
                        aria-label={t('host.disclaimer')}
                        className="h-11 w-11 flex-shrink-0 flex items-center justify-center"
                    >
                        <span
                            aria-hidden="true"
                            className={`w-5 h-5 rounded border-2 flex items-center justify-center transition-all ${
                                agreed ? 'bg-brand-green border-brand-green' : 'border-gray-300 bg-white'
                            }`}
                        >
                            {agreed && (
                                <svg className="w-3 h-3 text-white" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth={2.5}>
                                    <path d="M2 6l3 3 5-5" />
                                </svg>
                            )}
                        </span>
                    </button>
                    <div className="min-w-0">
                        <p className="text-xs text-gray-500">
                            {t('host.disclaimer')}{' '}
                            <span className={policyExpanded ? '' : 'line-clamp-2'}>
                                {t('host.disclaimerText')}
                            </span>
                        </p>
                        <button
                            onClick={() => setPolicyExpanded(!policyExpanded)}
                            className="text-xs text-brand-green font-semibold mt-1 active:opacity-80"
                            aria-expanded={policyExpanded}
                        >
                            {policyExpanded ? t('payment.readLessPolicy') : t('payment.readFullPolicy')}
                        </button>
                    </div>
                </div>
                {isOnline ? null : (
                    <div className="mb-3">
                        <OfflineBanner
                            isOffline
                            variant="plain"
                            className="mx-0"
                        />
                    </div>
                )}
                <button
                    onClick={handlePay}
                    disabled={!agreed || isJoining || !canAfford || !isOnline}
                    className={`w-full py-4 rounded-2xl text-sm font-bold text-white flex items-center justify-center gap-2 transition-all ${
                        agreed && !isJoining && canAfford && isOnline
                            ? 'bg-brand-green shadow-[0_4px_16px_rgba(27,67,50,0.3)] active:scale-[0.98]'
                            : 'bg-gray-300 cursor-not-allowed'
                    }`}
                >
                    {isJoining ? (
                        <>
                            <div className="w-4 h-4 border-2 border-white/30 border-t-white rounded-full animate-spin" />
                            {t('payment.processing')}
                        </>
                    ) : !isOnline ? (
                        t('errors.network')
                    ) : !canAfford ? (
                        t('payment.insufficientBalance')
                    ) : (
                        <>{t('payment.payWithWallet')} {formatMoney(price, locale, currency)}</>
                    )}
                </button>
                {joinError && (
                    <div className="mt-2 text-center" role="alert">
                        <p className="text-xs text-brand-red">{joinError}</p>
                        {/* Money-flow reassurance (error-message-standards): the
                            wallet debit lives INSIDE the join tx, so any thrown
                            error means nothing was charged. Always shown. */}
                        <p className="text-xs text-gray-500 mt-1">
                            {t('payment.noMoneyTaken')}
                        </p>
                    </div>
                    )}
            </div>
        </BottomSheet>
    );
}
