'use client';

import * as Sentry from '@sentry/nextjs';
import { NextIntlClientProvider, useTranslations } from 'next-intl';
import { useEffect, useMemo } from 'react';
import ar from '@/messages/ar.json';
import en from '@/messages/en.json';
import { initAdminLocale, useAdminLocale } from '@/i18n/locale-store';

const MESSAGES = { en, ar } as const;

/**
 * Global error boundary — the LAST resort shell (own <html>/<body>, no
 * provider ancestor: it replaces the root layout, so there is no
 * AdminI18nProvider above it and no sidebar to return to).
 *
 * P2-527 (run #302): before this change the shell was hardcoded English
 * ("Something went wrong / The error has been reported / Try again") with
 * no i18n and no correlation ref — exactly the class PR #428 fixed one
 * level down in (dashboard)/error.tsx. Fixes:
 *  1. localized title/ref/button via the shared `common` keys
 *     (pageErrorTitle/pageErrorRef/retry — same contract as the dashboard
 *     boundary), self-providing a NextIntlClientProvider seeded from the
 *     persisted admin locale (module store — SSR renders EN and swaps in
 *     an effect, matching the provider's own hydration contract);
 *  2. digest-scoped LTR correlation line when Next provides a digest —
 *     ops can correlate a blanked shell with Sentry;
 *  3. copy truth: no "has been reported" claim (the Sentry capture is
 *     env-gated and admin production ships no client DSN), and the hint
 *     never promises the sidebar (a shell-level error blanks it) —
 *     `pageErrorShellHint` states reload + contact support, localized
 *     EN+AR with no positional reference words;
 *  4. the self-owned <html> carries dir (rtl for ar) — PR-Agent r1: the
 *     boundary replaces the root layout that normally owns the direction.
 */
function GlobalErrorInner({ digest, reset }: { digest?: string; reset: () => void }) {
  const t = useTranslations('common');

  return (
    <div
      role="alert"
      className="flex min-h-screen flex-col items-center justify-center gap-3 bg-gray-50 p-4 text-center"
    >
      <h1 className="text-2xl font-semibold text-gray-900">{t('pageErrorTitle')}</h1>
      {digest && (
        <p className="max-w-full text-xs break-words text-gray-500">
          {/* dir=ltr belongs on the digest ONLY — the paragraph keeps the
              card's base direction so the AR label lays out RTL. next-intl
              mixed form: the <code> tag scopes the LTR span; {digest} is
              the plain placeholder value (same-name tag+placeholder
              renders the span empty — P2-523 lesson). */}
          {t.rich('pageErrorRef', {
            digest,
            code: (chunks) => <span dir="ltr">{chunks}</span>,
          })}
        </p>
      )}
      <p className="text-sm text-gray-500">{t('pageErrorShellHint')}</p>
      <button
        type="button"
        onClick={reset}
        className="mt-1 rounded-lg bg-gray-900 px-4 py-2 text-sm font-medium text-white hover:bg-gray-700"
      >
        {t('retry')}
      </button>
    </div>
  );
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const locale = useAdminLocale();

  useEffect(() => {
    // capture FIRST (PR-Agent r3): a best-effort locale swap must never be
    // able to suppress the crash report; initAdminLocale's own internals
    // are storage-guarded, the guard here is belt-and-braces for a shell
    // that must never blank.
    Sentry.captureException(error, { tags: { area: 'admin-global-boundary' } });
    try {
      initAdminLocale();
    } catch {
      // locale stays EN; the shell still renders localized-EN
    }
  }, [error]);

  const messages = useMemo(() => MESSAGES[locale] ?? en, [locale]);

  return (
    <html lang={locale} dir={locale === 'ar' ? 'rtl' : 'ltr'}>
      <body>
        <NextIntlClientProvider messages={messages} locale={locale}>
          <GlobalErrorInner digest={error.digest} reset={reset} />
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
