'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
  CalendarDays,
  Copy,
  Check,
  ShieldOff,
  Loader2,
  ExternalLink,
} from 'lucide-react';
import { fetcher as apiFetch } from '@/lib/fetcher';
import { classifyError, ERROR_KEYS } from '@/lib/error-classify';
import { useAppStore } from '@/store/useAppStore';

type CalendarTokenResponse = { feedUrl: string; webcalUrl: string };
type CalendarTokenStatus = { enabled: boolean };

/**
 * P2-446 (run #260): My Games calendar subscribe row. Enable → copy the
 * webcal URL (phone calendar apps handle the webcal:// scheme natively);
 * revoke instantly 404s every copy of the URL on the app's next refresh.
 * The capability URL never renders on screen — only copied — and never
 * enters logs.
 *
 * P2-457 (run #264): the row now restores its real state on mount via the
 * flag-only GET /users/me/calendar-token (a subscribed player no longer
 * sees the OFF state or re-taps the throttled POST on every visit), the
 * hint line carries the subscribed state, "Open in calendar app" hands the
 * webcal URL to the OS handler without ever rendering it, and enable/
 * revoke failures render the classified error copy (errors.* namespace)
 * instead of one generic "check your connection" line.
 */
export function CalendarSubscribeRow() {
  const t = useTranslations('myGames');
  // Root-scope translator for errors.* keys (RouteError pattern) — no
  // string-splitting on ERROR_KEYS values (PR-Agent r2 #366 MINOR).
  const tRoot = useTranslations();
  const showToast = useAppStore((s) => s.showToast);
  const [busy, setBusy] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [copied, setCopied] = useState(false);
  // The token URL is deliberately NOT stored in component state beyond the
  // copy/open call — state persistence would invite accidental rendering/logs.
  const webcalRef = useRef('');

  // Classified failure copy (error-message-standards): network/offline
  // failures get the truthful errors.network line; unexpected server
  // classes get their authored errors.* copy; only a truly unknown shape
  // falls back to this flow's generic line (keys kept for that fallback).
  const failCopy = (err: unknown, fallbackKey: string) => {
    const kind = classifyError(err);
    return kind === 'unknown' ? t(fallbackKey) : tRoot(ERROR_KEYS[kind]);
  };

  // P2-457: restore the real state on mount (flag-only read — the token
  // itself is never re-served by a status read).
  useEffect(() => {
    let cancelled = false;
    apiFetch<CalendarTokenStatus>('/users/me/calendar-token')
      .then((res) => {
        if (!cancelled && res?.enabled) setEnabled(true);
      })
      .catch(() => {
        /* status read is best-effort: leave the OFF state on failure */
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const ensureUrls = async () => {
    const res = await apiFetch<CalendarTokenResponse>('/users/me/calendar-token', {
      method: 'POST',
    });
    webcalRef.current = res.webcalUrl;
    setEnabled(true);
    return res;
  };

  const enable = async () => {
    setBusy(true);
    try {
      const res = await ensureUrls();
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
      showToast(failCopy(err, 'calendarEnableFail'), 'error');
    } finally {
      setBusy(false);
    }
  };

  const openInCalendarApp = async () => {
    // Reuse the webcal URL already minted in this mount (enable/copy or a
    // prior open) before burning a throttled POST (PR-Agent r2 #366 MINOR:
    // rapid copy/open toggling must not 429 on an active feed).
    if (webcalRef.current) {
      window.location.href = webcalRef.current;
      return;
    }
    setBusy(true);
    try {
      const res = await ensureUrls();
      // OS handoff only: the URL goes to the platform calendar handler,
      // never into the DOM.
      window.location.href = res.webcalUrl;
    } catch (err) {
      // PR-Agent r1 (#366): this action is OPEN, not create — the fallback
      // copy must say which action failed (the feed may already exist).
      showToast(failCopy(err, 'calendarOpenFail'), 'error');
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
    } catch (err) {
      showToast(failCopy(err, 'calendarRevokeFail'), 'error');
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
        {enabled ? (
          // P2-457: the hint carries the subscribed state (announced to AT
          // via aria-live — the buttons below are ACTIONS, not a toggle, so
          // they deliberately carry no aria-pressed; PR-Agent r3 #366).
          <p className="text-xs text-gray-500 truncate" aria-live="polite">
            {t('calendarFeedHintOn')}
          </p>
        ) : (
          <p className="text-xs text-gray-500 truncate">{t('calendarFeedHint')}</p>
        )}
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
            onClick={openInCalendarApp}
            disabled={busy}
            aria-label={t('calendarOpenApp')}
            className="min-h-hit min-w-hit px-3 py-2 rounded-full text-xs font-semibold text-brand-green bg-brand-green/5 hover:bg-brand-green/10 disabled:opacity-50 flex items-center gap-1"
          >
            <ExternalLink className="w-4 h-4" strokeWidth={2} />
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
