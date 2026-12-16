'use client';

/**
 * t_21195f09 (owner P1 observability, PDPL): analytics consent banner.
 *
 * Renders until the player makes a choice (accept / decline). The decision
 * persists in localStorage (ANALYTICS_CONSENT_KEY via writeAnalyticsConsent):
 *   accept  → consent='granted' + ANALYTICS_CONSENT_EVENT → ObservabilityProvider
 *             re-gates and initializes PostHog (EU host) in-place.
 *   decline → consent='denied', NO init, NO posthog.com request, banner goes
 *             away for good.
 * Absent key (fresh device / storage wiped) → banner shows again. Nothing
 * about the banner touches Sentry — crash reporting is strictly-necessary
 * and already disclosed in the privacy notice.
 *
 * Post-launch hygiene: the banner mounts ONLY when analytics are configured
 * (NEXT_PUBLIC_POSTHOG_KEY non-empty) — with analytics off (launch state,
 * D-20261214-01) there is nothing to consent to and the banner never renders.
 *
 * Portaled to document.body (structure guard no-unportaled-overlays): a
 * fixed overlay inside the app tree would die under the iOS
 * scroll-container stacking context (2026-08-16 POTM modal bug class).
 */

import { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import {
  ANALYTICS_CONSENT_EVENT,
  readAnalyticsConsent,
  writeAnalyticsConsent,
} from '@/providers/ObservabilityProvider';
import { env } from '@/env.mjs';

export function ConsentBanner() {
  const t = useTranslations('consent');
  // SSR + first client render: no decision known → render nothing (hydration-
  // safe); the mount effect reveals the banner when a choice is still owed.
  const [visible, setVisible] = useState(false);
  // createPortal target — document exists only after mount (client-side).
  const [portalTarget, setPortalTarget] = useState<HTMLElement | null>(null);

  useEffect(() => {
    setPortalTarget(document.body);
    // Analytics unconfigured (launch state) → nothing to consent to, ever.
    if (!env.NEXT_PUBLIC_POSTHOG_KEY) return;
    if (readAnalyticsConsent() === null) setVisible(true);
  }, []);

  const decide = (value: 'granted' | 'denied') => {
    writeAnalyticsConsent(value);
    setVisible(false);
    if (value === 'granted') {
      // Provider listens and initializes PostHog post-hoc (no reload).
      window.dispatchEvent(new Event(ANALYTICS_CONSENT_EVENT));
    }
  };

  if (!visible || !portalTarget) return null;

  return createPortal(
    <div
      role="dialog"
      aria-live="polite"
      aria-label={t('title')}
      data-testid="consent-banner"
      className="fixed inset-x-3 bottom-3 z-[80] mx-auto max-w-md rounded-2xl border border-gray-100 bg-white p-4 shadow-[0_8px_30px_rgba(0,0,0,0.18)]"
    >
      <p className="text-sm font-bold text-brand-black">{t('title')}</p>
      <p className="mt-1 text-xs leading-relaxed text-gray-500">{t('body')}</p>
      <div className="mt-3 flex gap-2">
        <button
          type="button"
          data-testid="consent-accept"
          onClick={() => decide('granted')}
          className="flex-1 rounded-xl bg-brand-green py-2.5 text-sm font-bold text-white shadow-[0_4px_20px_rgba(37,65,50,0.4)] active:scale-[0.98] transition-transform"
        >
          {t('accept')}
        </button>
        <button
          type="button"
          data-testid="consent-decline"
          onClick={() => decide('denied')}
          className="flex-1 rounded-xl bg-gray-100 py-2.5 text-sm font-bold text-gray-500 active:scale-[0.98] transition-transform"
        >
          {t('decline')}
        </button>
      </div>
    </div>,
    portalTarget,
  );
}
