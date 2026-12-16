'use client';

import { useTranslations, useLocale } from 'next-intl';
import { ArrowRight, Loader2, Sparkles } from 'lucide-react';
import { formatMoney } from '@/lib/format';

export interface CostFooterProps {
    selectedPitch: boolean;          // has a pitch been selected?
    pitchCostSar: number;
    playerShare: number;
    /** D-20261204-03: itemised platform fee (SAR) — shown as its own line
     *  when > 0 (computed by the parent from the same pricing truth). */
    platformFee?: number | null;
    /** Run #254: weekly series truth — number of instances (default 1).
     *  When > 1 the cost rows switch to per-week labels and a series
     *  total row appears, matching what the wallet is actually debited
     *  (deposit = pitch cost × repeats, P1-64). */
    repeatWeeks?: number;
    /** Pre-computed series total (pitchCostSar × repeatWeeks). Rendered
     *  only when repeatWeeks > 1. */
    totalPitchCostSar?: number | null;
    canPublish: boolean;
    isPending: boolean;
    onPublish: () => void;
    /** P2-381: set while offline — publish is disabled and this localized
     *  notice becomes the button's title/aria-label. */
    offlineNotice?: string;
}

export default function CostFooter({
    selectedPitch,
    pitchCostSar,
    playerShare,
    platformFee,
    repeatWeeks = 1,
    totalPitchCostSar,
    canPublish,
    isPending,
    onPublish,
    offlineNotice,
}: CostFooterProps) {
    const t = useTranslations();
    const intlLocale = useLocale() as 'ar' | 'en';

    const publishDisabled = isPending || !canPublish || !!offlineNotice;
    // Series matches only: the wallet charge covers every weekly instance.
    const isSeries = repeatWeeks > 1 && typeof totalPitchCostSar === 'number' && totalPitchCostSar > 0;

    return (
        <div className="absolute bottom-0 inset-x-0 bg-white border-t border-gray-100 px-5 pt-3 pb-5 pb-safe animate-slide-in-bottom">
            {/* Cost row */}
            <div className="flex items-center justify-between mb-1">
                <span className="text-xs text-gray-400">{t('host.playerShare')}</span>
                <div className="flex items-center gap-2">
                    <span className="text-sm font-bold text-brand-black">{formatMoney(playerShare, intlLocale)}</span>
                    <span className="inline-flex items-center gap-1 bg-brand-green/10 text-brand-green text-[10px] font-bold px-2 py-0.5 rounded-full">
                        <Sparkles className="w-3 h-3" strokeWidth={2} />
                        {t('host.hostPlaysFree')}
                    </span>
                </div>
            </div>
            {/* D-20261204-03 + run #254: the platform fee shown as its own
                line before publish (it is inside playerShare — broken out
                truthfully). Label = the LINE key (platformFeeLine); the old
                bundling prose ("Includes platform fee") stays for prose use. */}
            {typeof platformFee === 'number' && platformFee > 0 && (
                <div className="flex items-center justify-between mb-1">
                    <span className="text-xs text-gray-400">{t('host.platformFeeLine')}</span>
                    <span className="text-sm font-bold text-brand-black">
                        {formatMoney(platformFee, intlLocale)}
                    </span>
                </div>
            )}
            <div className="flex items-center justify-between mb-1" data-testid="cost-pitch-cost-row">
                <span className="text-xs text-gray-400">
                    {isSeries ? t('host.pitchCostWeekly') : t('host.pitchCost')}
                </span>
                <span className="text-base font-extrabold text-brand-black">
                    {formatMoney(pitchCostSar, intlLocale)}
                </span>
            </div>
            {/* Run #254: series total — what the wallet is actually debited
                across all weekly instances (debits happen per instance, the
                deposit check already covers ×N). */}
            {isSeries && (
                <div className="flex items-center justify-between mb-4" data-testid="cost-series-total-row">
                    <span className="text-xs text-gray-400">
                        {t('host.totalPitchCost', { weeks: repeatWeeks })}
                    </span>
                    <span className="text-base font-extrabold text-brand-black">
                        {formatMoney(totalPitchCostSar!, intlLocale)}
                    </span>
                </div>
            )}
            {!isSeries && <div className="mb-4" />}

            {/* Publish CTA */}
            <button
                onClick={onPublish}
                disabled={publishDisabled}
                title={offlineNotice}
                aria-label={offlineNotice}
                data-testid="host-publish"
                className="w-full py-4 rounded-2xl bg-brand-green text-white text-sm font-bold
                    flex items-center justify-center gap-2
                    shadow-[0_4px_20px_rgba(37,65,50,0.4)]
                    active:scale-[0.98] transition-transform
                    disabled:bg-gray-100 disabled:text-gray-400 disabled:cursor-not-allowed disabled:shadow-none"
            >
                {isPending ? (
                    <>
                        <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2.5} />
                        {t('host.publishing')}
                    </>
                ) : (
                    <>
                        {selectedPitch ? t('host.publishMatch') : t('host.selectVenue')}
                        <ArrowRight className="w-4 h-4" strokeWidth={2.5} />
                    </>
                )}
            </button>
        </div>
    );
}
