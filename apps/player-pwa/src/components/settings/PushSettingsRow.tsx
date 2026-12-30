'use client';

/**
 * PushSettingsRow (P2-507, run #291) — the Settings hub's REAL push surface.
 *
 * Before: the hub rendered a link-only MenuItem to `/profile#notifications`;
 * a user who never opened the profile page had no push entry point at all.
 * Now the row subscribes/unsubscribes inline through usePushNotifications()
 * (no raw fetch, no duplicated push logic).
 *
 * Contract:
 * - Toggle is a <button aria-pressed={isSubscribed}> showing On/Off
 *   (profile.notificationsOn/Off — same copy as the profile row).
 * - Busy (isSubscribing/isUnsubscribing) ⇒ disabled + spinner; a ref guard
 *   blocks a double-fire before the hook's busy flag re-renders.
 * - subscribe() outcomes map to existing common.* copy (what happened + why +
 *   what next, EN+AR) via the app toast (useAppStore.showToast — same helper
 *   the profile push row uses). Never a raw err.message.
 * - Hydration: the server (and first client paint) render a NEUTRAL row —
 *   disabled toggle, no On/Off text. Browser-only push state is read only
 *   after `mounted` flips in an effect.
 * - Unsupported browser (e.g. an iOS Safari tab — no Notification API until
 *   installed): disabled toggle + the existing install hint line.
 */

import { useEffect, useRef, useState } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { BellRing } from 'lucide-react';
import { useAppStore } from '@/store/useAppStore';
import { usePushNotifications, type PushSubscribeOutcome } from '@/hooks/usePushNotifications';
import { trackEvent } from '@/providers/ObservabilityProvider';

const OUTCOME_KEY: Record<Exclude<PushSubscribeOutcome, 'ok'>, string> = {
    'not-installed': 'installRequired',
    'permission-denied': 'pushPermissionDenied',
    'not-configured': 'pushNotConfigured',
    error: 'pushSubscribeFailed',
};

export default function PushSettingsRow() {
    const t = useTranslations();
    const locale = useLocale();
    const showToast = useAppStore((s) => s.showToast);
    const {
        isSubscribed,
        isSubscribing,
        isUnsubscribing,
        isSupported,
        subscribe,
        unsubscribe,
    } = usePushNotifications(locale);

    // SSR parity: default state must match the server render; browser push
    // state is surfaced only after mount.
    const [mounted, setMounted] = useState(false);
    useEffect(() => setMounted(true), []);

    const inFlightRef = useRef(false);

    const ready = mounted && isSupported;
    const busy = isSubscribing || isUnsubscribing;
    const subscribed = ready && isSubscribed;

    const toggle = async () => {
        if (!ready || busy || inFlightRef.current) return;
        inFlightRef.current = true;
        try {
            if (isSubscribed) {
                // PR-Agent r1 M1: fire AFTER the outcome — a failed toggle is
                // not an opt-out; metrics must count attempts by result.
                let ok: boolean;
                try {
                    // r1 M2 belt: the hook resolves false by contract, but the
                    // failure toast must fire even if it ever rejects.
                    ok = await unsubscribe();
                } catch {
                    ok = false;
                }
                trackEvent('push_settings_toggled', {
                    surface: 'settings',
                    to: 'off',
                    result: ok ? 'ok' : 'failed',
                });
                if (!ok) showToast(t('common.pushUnsubscribeFailed'), 'error');
                return;
            }
            let outcome: PushSubscribeOutcome;
            try {
                outcome = await subscribe();
            } catch {
                // Defensive: the hook maps failures to 'error' by contract.
                outcome = 'error';
            }
            trackEvent('push_settings_toggled', {
                surface: 'settings',
                to: 'on',
                result: outcome === 'ok' ? 'ok' : outcome,
            });
            if (outcome === 'ok') {
                showToast(t('common.pushNudgeSuccess'), 'success');
                return;
            }
            showToast(
                t(`common.${OUTCOME_KEY[outcome]}`),
                outcome === 'error' ? 'error' : 'info',
            );
        } finally {
            inFlightRef.current = false;
        }
    };

    return (
        <div data-testid="push-settings-row">
            <div className="w-full flex items-center gap-3.5 px-6 py-2">
                <div className="w-5 h-5 flex-shrink-0 text-brand-green">
                    {busy ? (
                        <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" />
                    ) : (
                        <BellRing className="h-5 w-5" strokeWidth={1.5} />
                    )}
                </div>
                <span
                    id="push-settings-label"
                    className="flex-1 text-start text-sm font-medium text-brand-black"
                >
                    {t('settings.notifications')}
                </span>
                <button
                    type="button"
                    onClick={toggle}
                    disabled={!ready || busy}
                    aria-pressed={subscribed}
                    aria-busy={busy || undefined}
                    aria-labelledby="push-settings-label"
                    data-testid="push-settings-toggle"
                    className={`min-h-hit min-w-[64px] rounded-full px-4 py-2 text-xs font-bold transition-colors disabled:opacity-50 ${
                        subscribed
                            ? 'bg-brand-green text-white'
                            : 'bg-gray-100 text-gray-600'
                    }`}
                >
                    {ready
                        ? subscribed
                            ? t('profile.notificationsOn')
                            : t('profile.notificationsOff')
                        : null}
                </button>
            </div>
            {mounted && !isSupported && (
                <p role="note" className="px-6 pb-2 text-xs leading-5 text-gray-500">
                    {t('common.installRequired')}
                </p>
            )}
        </div>
    );
}
