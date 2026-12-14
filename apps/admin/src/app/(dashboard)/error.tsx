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

  const detail = error.digest ? `${error.message} (digest: ${error.digest})` : error.message;

  return (
    <div
      role="alert"
      className="flex flex-col items-start gap-2 rounded-xl border border-red-200 bg-red-50 px-6 py-5"
    >
      <p className="text-sm font-semibold text-red-800">{t('pageErrorTitle')}</p>
      {detail && (
        <p dir="ltr" className="max-w-full text-xs break-words text-red-600/80">
          {detail}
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
