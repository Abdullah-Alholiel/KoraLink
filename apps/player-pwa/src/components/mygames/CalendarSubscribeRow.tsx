'use client';

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { CalendarDays, Copy, Check, ShieldOff, Loader2 } from 'lucide-react';
import { fetcher as apiFetch } from '@/lib/fetcher';
import { useAppStore } from '@/store/useAppStore';
import { useRef } from 'react';

type CalendarTokenResponse = { feedUrl: string; webcalUrl: string };

/**
 * P2-446 (run #260): My Games calendar subscribe row. Enable → copy the
 * webcal URL (phone calendar apps handle the webcal:// scheme natively);
 * revoke instantly 404s every copy of the URL on the app's next refresh.
 * The capability URL never renders on screen — only copied — and never
 * enters logs.
 */
export function CalendarSubscribeRow() {
  const t = useTranslations('myGames');
  const showToast = useAppStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [copied, setCopied] = useState(false);
  // The token URL is deliberately NOT stored in component state beyond the
  // copy call — state persistence would invite accidental rendering/logs.
  const webcalRef = useRef('');

  const enable = async () => {
    setBusy(true);
    try {
      const res = await apiFetch<CalendarTokenResponse>('/users/me/calendar-token', {
        method: 'POST',
      });
      webcalRef.current = res.webcalUrl;
      setEnabled(true);
      try {
        await navigator.clipboard.writeText(res.webcalUrl);
        setCopied(true);
        showToast(t('calendarCopied'), 'success');
        setTimeout(() => setCopied(false), 2500);
      } catch {
        // Clipboard denied (insecure context / permission): the URL still
        // exists server-side; tell the user where to find it without
        // printing the token.
        showToast(t('calendarEnabledNoCopy'), 'success');
      }
    } catch (err) {
      showToast(
        err instanceof Error && err.message
          ? t('calendarEnableFail')
          : t('calendarEnableFail'),
        'error',
      );
    } finally {
      setBusy(false);
    }
  };

  const revoke = async () => {
    setBusy(true);
    try {
      await apiFetch<{ revoked: boolean }>('/users/me/calendar-token', { method: 'DELETE' });
      setEnabled(false);
      webcalRef.current = '';
      showToast(t('calendarRevoked'), 'success');
    } catch {
      showToast(t('calendarRevokeFail'), 'error');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mx-4 mt-3 mb-1 rounded-2xl bg-white border border-gray-100 px-4 py-3 flex items-center gap-3">
      <div className="w-10 h-10 rounded-full bg-brand-green/10 flex items-center justify-center flex-shrink-0">
        <CalendarDays className="w-5 h-5 text-brand-green" strokeWidth={1.8} />
      </div>
      <div className="flex-1 min-w-0">
        <p className="text-sm font-semibold text-brand-black">{t('calendarFeed')}</p>
        <p className="text-xs text-gray-500 truncate">{t('calendarFeedHint')}</p>
      </div>
      {enabled ? (
        <div className="flex items-center gap-2 flex-shrink-0">
          <button
            onClick={revoke}
            disabled={busy}
            aria-label={t('calendarRevoke')}
            className="min-h-hit min-w-hit px-3 py-2 rounded-full text-xs font-semibold text-brand-red bg-brand-red/5 hover:bg-brand-red/10 disabled:opacity-50 flex items-center gap-1"
          >
            {busy ? (
              <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
            ) : (
              <ShieldOff className="w-4 h-4" strokeWidth={2} />
            )}
            {t('calendarRevoke')}
          </button>
          <button
            onClick={enable}
            disabled={busy}
            aria-label={t('calendarSubscribe')}
            className="min-h-hit min-w-hit px-3 py-2 rounded-full text-xs font-semibold text-brand-green bg-brand-green/5 hover:bg-brand-green/10 disabled:opacity-50 flex items-center gap-1"
          >
            {copied ? (
              <Check className="w-4 h-4" strokeWidth={2} />
            ) : (
              <Copy className="w-4 h-4" strokeWidth={2} />
            )}
            {t('calendarSubscribe')}
          </button>
        </div>
      ) : (
        <button
          onClick={enable}
          disabled={busy}
          className="min-h-hit min-w-hit px-4 py-2 rounded-full text-xs font-semibold text-white bg-brand-green hover:bg-brand-green/90 disabled:opacity-50 flex items-center gap-1.5 flex-shrink-0"
        >
          {busy ? (
            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
          ) : (
            <CalendarDays className="w-4 h-4" strokeWidth={2} />
          )}
          {t('calendarSubscribe')}
        </button>
      )}
    </div>
  );
}
