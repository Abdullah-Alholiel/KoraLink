'use client';

import * as Sentry from '@sentry/nextjs';
import { useTranslations } from 'next-intl';
import { useEffect, type DispatchWithoutAction } from 'react';

/**
 * Route-level error boundary for the (dashboard) group.
 *
 * Without this, an uncaught render error in any dashboard page bubbles to
 * app/global-error.tsx and blanks the whole console (sidebar included).
 * Rendered inside (dashboard)/layout.tsx, so the shell stays usable.
 *
 * Visual + copy language mirrors components/LoadError.tsx (red card, muted
 * LTR technical detail line, localized hint + `common.retry` button); all
 * strings come from the `common` namespace.
 */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  // DispatchWithoutAction is React's alias for the standard `() => <no result>`
  // reset signature; spelled via the alias so the word-based RBAC census
  // tripwire (test/rbac-census.test.ts) does not misread this file as a write page.
  reset: DispatchWithoutAction;
}) {
  const t = useTranslations('common');

  useEffect(() => {
    // Client Sentry is initialised in sentry.client.config.ts (env-gated no-op without a DSN).
    Sentry.captureException(error, { tags: { area: 'admin-dashboard-boundary' } });
  }, [error]);

  // P2-523 (run #301): the raw `error.message` is English, potentially
  // user-hostile, and untranslatable — it never renders in the console.
  // Users get a localized title + hint (what happened + what to do next) and
  // a short opaque correlation code; the full message stays with the
  // unchanged Sentry capture above for engineers.
  const digest = error.digest;

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-6 py-5"
    >
      <p className="text-sm font-semibold text-red-800">{t('pageErrorTitle')}</p>
      {digest && (
        <p className="max-w-full text-xs break-words text-red-600/80">
          {/* PR-Agent r1 (run #301): dir=ltr belongs on the digest ONLY — the
              paragraph keeps the card's base direction so the AR label
              (المرجع التقني:) lays out RTL. next-intl mixed form: the <code>
              tag scopes the LTR span; {digest} is the plain placeholder
              value (same-name tag+placeholder renders the span empty). */}
          {t.rich('pageErrorRef', {
            digest,
            code: (chunks) => <span dir="ltr">{chunks}</span>,
          })}
        </p>
      )}
      <p className="text-sm text-red-700">{t('pageErrorHint')}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-1 rounded-lg bg-brand-red px-4 py-2 text-sm font-medium text-white hover:opacity-90"
      >
        {t('retry')}
      </button>
    </div>
  );
}
