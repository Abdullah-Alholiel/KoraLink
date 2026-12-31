'use client';

import { useEffect, useRef, useState } from 'react';
import { Download, Megaphone, Send, X } from 'lucide-react';
import { useTranslations } from 'next-intl';

import PageHeader from '@/components/PageHeader';
import Pagination from '@/components/Pagination';
import LoadingState from '@/components/LoadingState';
import LoadError from '@/components/LoadError';
import { api, apiErrorToMessage } from '@/lib/api';
import { useOnline } from '@/lib/use-online';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';

/**
 * P1-45 (run #249 — D-20261202-01, owner decision D-20261106-06): the ops
 * broadcast composer. Admin-only surface (SECTION_BY_ROLE 'broadcasts');
 * the API is the boundary (AdminAuthGuard + 5/hour throttle server-side).
 * Delivery honors every player-side gate (mutes/quiet hours) — this page
 * only composes and shows the truthful result.
 */

interface BroadcastResult {
  id: string | null;
  audience: string;
  recipients: number;
  usersReached: number;
  usersFailed: number;
  usersSkipped: number;
  createdAt: string;
}

interface BroadcastDeliveryRow {
  userId: string;
  fullName: string;
  status: 'delivered' | 'failed' | 'skipped';
  detail: string | null;
}

interface BroadcastHistoryItem {
  id: string | null;
  audience: string;
  venueName: string | null;
  title: string;
  body: string;
  recipients: number;
  usersReached: number;
  usersFailed: number;
  usersSkipped: number;
  createdAt: string;
}

const TITLE_MAX = 120;
const BODY_MAX = 500;

export default function BroadcastsPage() {
  const t = useTranslations('broadcasts');
  const terr = useTranslations('errors');
  // Reviewer B run #262 (P2 polish-1): offline guard — mirrors venues
  // (P2-412). While offline, the composer submit is blocked up-front with
  // the standard "nothing was sent" copy instead of a generic fetch error
  // AFTER the fact; drill-down buttons get the same disabled treatment.
  const online = useOnline();

  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<BroadcastResult | null>(null);
  const [error, setError] = useState('');
  const [history, setHistory] = useState<BroadcastHistoryItem[] | null>(null);
  const [historyError, setHistoryError] = useState('');
  const [historyLoading, setHistoryLoading] = useState(true);
  // P2-433 (run #259): per-delivery drill-down for one broadcast.
  const [drill, setDrill] = useState<{ id: string; title: string } | null>(null);
  const [drillStatus, setDrillStatus] = useState<'all' | 'delivered' | 'failed' | 'skipped'>('all');
  const [drillRows, setDrillRows] = useState<BroadcastDeliveryRow[] | null>(null);
  const [drillTotal, setDrillTotal] = useState(0);
  const [drillLoading, setDrillLoading] = useState(false);
  const [drillError, setDrillError] = useState('');
  // P2-532: drill pager state — page rides the same fetch; perPage mirrors
  // the API default (the server clamps/echoes the applied value).
  const [drillPage, setDrillPage] = useState(1);
  const DRILL_PER_PAGE = 50;
  // PR-Agent #358 r1: a slow fetch for filter A must never overwrite the
  // rows of filter B chosen later — only the LATEST request may land.
  const drillSeq = useRef(0);

  // P2-532: full-filtered-set CSV export (P2-529/P2-147 pattern — the walker
  // pages the SAME drill endpoint at perPage=100, so the exported rows always
  // match the status filter in force). Feedback note + Sentry/analytics ride
  // the shared hook.
  const exportFeedback = useExportFeedback();

  async function loadDeliveries(id: string, status: 'all' | 'delivered' | 'failed' | 'skipped', page = 1) {
    const seq = ++drillSeq.current;
    setDrillLoading(true);
    setDrillError('');
    try {
      const q = new URLSearchParams();
      if (status !== 'all') q.set('status', status);
      q.set('page', String(page));
      q.set('perPage', String(DRILL_PER_PAGE));
      const res = await api.get<{
        items: BroadcastDeliveryRow[];
        total: number;
        page: number;
        perPage: number;
        hasMore: boolean;
      }>(`/admin/broadcasts/${id}/deliveries?${q.toString()}`);
      if (seq !== drillSeq.current) return; // a newer filter request superseded this one
      setDrillRows(res.items);
      setDrillTotal(res.total);
      setDrillPage(res.page);
    } catch (e) {
      if (seq !== drillSeq.current) return;
      setDrillError(apiErrorToMessage(e, terr, 'errors.failed'));
      setDrillRows(null);
      setDrillTotal(0);
    } finally {
      if (seq === drillSeq.current) setDrillLoading(false);
    }
  }

  function openDrill(b: BroadcastHistoryItem) {
    if (!b.id) return;
    if (!online) {
      // Offline guard (Reviewer B run #262): don't fire a doomed fetch.
      setDrillError(terr('offline'));
      return;
    }
    setDrill({ id: b.id, title: b.title });
    setDrillStatus('all');
    setDrillPage(1);
    void loadDeliveries(b.id, 'all', 1);
  }

  function closeDrill() {
    drillSeq.current += 1; // invalidate any in-flight drill fetch
    setDrill(null);
    setDrillRows(null);
    setDrillError('');
    setDrillStatus('all');
    setDrillPage(1);
  }

  // P2-532: export the FULL filtered delivery set (status filter rides the
  // URL; the walker forces page=1..N at its own perPage=100). r1: sort=stable
  // gives the walk an IMMUTABLE order (bd.user_id) — the interactive pager's
  // failed-first order ranks by bd.status, which flips mid-delivery and can
  // skip/duplicate rows between the walker's page fetches.
  async function onExportDeliveries() {
    if (!drill || !drillRows || drillRows.length === 0) return;
    const statusQ = drillStatus === 'all' ? '' : `status=${drillStatus}&`;
    const exported = await exportFeedback.runFullExport<{ items: BroadcastDeliveryRow[]; total: number }, BroadcastDeliveryRow>({
      url: `/admin/broadcasts/${drill.id}/deliveries?${statusQ}sort=stable`,
      rowKey: 'items',
      build: (allRows) => ({
        columns: [
          { key: 'user', header: t('exportColUser'), value: (r: BroadcastDeliveryRow) => r.fullName },
          { key: 'status', header: t('exportColStatus'), value: (r: BroadcastDeliveryRow) => r.status },
          { key: 'detail', header: t('exportColDetail'), value: (r: BroadcastDeliveryRow) => r.detail ?? '' },
        ],
        rows: allRows,
        filePrefix: 'koralink-broadcast-deliveries',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'admin.broadcasts', rows: exported });
  }

  async function loadHistory() {
    setHistoryLoading(true);
    setHistoryError('');
    try {
      const res = await api.get<{ items: BroadcastHistoryItem[]; total: number }>('/admin/broadcasts');
      setHistory(res.items);
    } catch (e) {
      setHistoryError(apiErrorToMessage(e, terr, 'errors.failed'));
    } finally {
      setHistoryLoading(false);
    }
  }

  useEffect(() => {
    loadHistory();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const canSend = title.trim().length >= 4 && body.trim().length >= 4 && !sending && online;

  async function handleSend() {
    // Offline affordance: the submit button is disabled + tooltiped while
    // offline (canSend carries && online), so this handler can only run
    // online — no in-handler guard needed (PR-Agent #364 r1 MINOR: an
    // unreachable guard here would be dead code; openDrill keeps its guard
    // because the history rows' buttons are not disabled).
    if (!canSend) return;
    if (!window.confirm(t('sendConfirm'))) return;
    setSending(true);
    setSent(null);
    setError('');
    try {
      const res = await api.post<BroadcastResult>('/admin/broadcasts', { title: title.trim(), body: body.trim() });
      setSent(res);
      setTitle('');
      setBody('');
      loadHistory();
    } catch (e) {
      // What + why + next (error-message standard): the API message is
      // user-readable (throttle/permission); the banner stays until the
      // next attempt or success.
      setError(apiErrorToMessage(e, terr, 'errors.failed'));
    } finally {
      setSending(false);
    }
  }

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      <div className="max-w-2xl mx-8 my-8 space-y-6">
        {/* Composer card */}
        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <div className="flex items-center gap-2 mb-4">
            <Megaphone className="w-5 h-5 text-brand-green" />
            <h2 className="text-sm font-bold text-gray-900">{t('composerTitle')}</h2>
          </div>

          <label className="block text-xs font-semibold text-gray-500 mb-1" htmlFor="broadcast-title">
            {t('titleLabel')}
          </label>
          <input
            id="broadcast-title"
            value={title}
            onChange={(e) => setTitle(e.target.value.slice(0, TITLE_MAX))}
            maxLength={TITLE_MAX}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-1 focus:outline-none focus:ring-2 focus:ring-brand-green/40"
            placeholder={t('titlePlaceholder')}
          />
          <p className="text-[11px] text-gray-400 mb-4">{t('charCount', { count: title.length, max: TITLE_MAX })}</p>

          <label className="block text-xs font-semibold text-gray-500 mb-1" htmlFor="broadcast-body">
            {t('bodyLabel')}
          </label>
          <textarea
            id="broadcast-body"
            value={body}
            onChange={(e) => setBody(e.target.value.slice(0, BODY_MAX))}
            maxLength={BODY_MAX}
            rows={4}
            className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-1 focus:outline-none focus:ring-2 focus:ring-brand-green/40"
            placeholder={t('bodyPlaceholder')}
          />
          <p className="text-[11px] text-gray-400 mb-4">{t('charCount', { count: body.length, max: BODY_MAX })}</p>

          {error && (
            <p role="alert" className="mb-3 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">
              {error}
            </p>
          )}
          {sent && (
            <p role="status" className="mb-3 rounded-lg border border-green-200 bg-green-50 px-3 py-2 text-sm text-green-700">
              {t('sent', { usersReached: sent.usersReached, recipients: sent.recipients })}
            </p>
          )}

          <button
            onClick={handleSend}
            disabled={!canSend}
            title={online ? undefined : terr('offline')}
            aria-disabled={!online}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-green px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {sending ? <Megaphone className="h-4 w-4 animate-pulse" /> : <Send className="h-4 w-4" />}
            {sending ? t('sending') : t('send')}
          </button>
        </div>

        {/* History card */}
        <div className="bg-white rounded-xl border border-gray-200 p-6">
          <h2 className="text-sm font-bold text-gray-900 mb-4">{t('historyTitle')}</h2>
          {historyLoading ? (
            <LoadingState message={t('loadingHistory')} />
          ) : historyError ? (
            <LoadError error={historyError} onRetry={loadHistory} />
          ) : !history || history.length === 0 ? (
            <p className="text-sm text-gray-500">{t('historyEmpty')}</p>
          ) : (
            <ul className="divide-y divide-gray-100">
              {history.map((b) => (
                <li key={`${b.id ?? ''}:${b.createdAt}`} className="py-3">
                  <div className="flex items-center justify-between gap-3">
                    <p className="text-sm font-semibold text-gray-900 truncate">{b.title}</p>
                    <span className="text-[11px] text-gray-400 flex-shrink-0">
                      {t('stats', { usersReached: b.usersReached, recipients: b.recipients })}
                    </span>
                  </div>
                  <p className="text-xs text-gray-500 mt-0.5 line-clamp-2">{b.body}</p>
                  <p className="text-[11px] text-gray-400 mt-1">
                    {b.audience === 'venue' && b.venueName ? t('audienceVenueTag', { venue: b.venueName }) : t('audienceAllTag')}
                    {b.usersFailed > 0 ? ` · ${t('failedTag', { failed: b.usersFailed })}` : ''}
                  </p>
                  {b.id ? (
                    <button
                      type="button"
                      onClick={() => openDrill(b)}
                      className="mt-1 text-[11px] font-semibold text-brand-green hover:underline"
                    >
                      {t('viewDeliveries')}
                    </button>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </div>

        {/* P2-433: per-delivery drill-down panel */}
        {drill ? (
          <div className="bg-white rounded-xl border border-gray-200 p-6" role="region" aria-label={t('deliveriesTitle')}>
            <div className="flex items-center justify-between gap-3 mb-3">
              <h2 className="text-sm font-bold text-gray-900 truncate">
                {t('deliveriesFor', { title: drill.title })}
              </h2>
              <div className="flex items-center gap-2 flex-shrink-0">
                {/* P2-532: full-filtered-set CSV export (disabled while loading/offline/empty) */}
                <button
                  type="button"
                  onClick={() => void onExportDeliveries()}
                  disabled={drillLoading || !online || !drillRows || drillRows.length === 0 || exportFeedback.exporting}
                  aria-label={drillRows && drillRows.length > 0 ? t('exportDeliveries') : t('exportDisabledEmpty')}
                  title={drillRows && drillRows.length > 0 ? t('exportDeliveries') : t('exportDisabledEmpty')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-1.5 text-xs font-semibold text-gray-700 hover:bg-gray-50 disabled:opacity-40 disabled:cursor-not-allowed"
                >
                  <Download className="h-3.5 w-3.5" />
                  {t('exportDeliveries')}
                </button>
                <button
                  type="button"
                  onClick={closeDrill}
                  aria-label={t('close')}
                  className="text-gray-400 hover:text-gray-600"
                >
                  <X className="h-4 w-4" />
                </button>
              </div>
            </div>
            <ExportFeedbackNote feedback={exportFeedback} />
            <div className="flex gap-2 mb-3">
              {(['all', 'delivered', 'failed', 'skipped'] as const).map((f) => (
                <button
                  key={f}
                  type="button"
                  aria-pressed={drillStatus === f}
                  disabled={!online}
                  onClick={() => {
                    if (!online) return;
                    setDrillStatus(f);
                    void loadDeliveries(drill.id, f);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-semibold disabled:opacity-50 disabled:cursor-not-allowed ${
                    drillStatus === f
                      ? 'bg-brand-green text-white'
                      : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                  }`}
                >
                  {f === 'all' ? t('filterAll') : t(`filter${f.charAt(0).toUpperCase()}${f.slice(1)}`)}
                </button>
              ))}
            </div>
            {drillLoading ? (
              <LoadingState message={t('loadingDeliveries')} />
            ) : drillError ? (
              <div role="alert" className="text-sm text-brand-red">{drillError}</div>
            ) : !drillRows || drillRows.length === 0 ? (
              <p className="text-sm text-gray-500">{t('deliveriesEmpty')}</p>
            ) : (
              <>
                <ul className="divide-y divide-gray-100 max-h-96 overflow-y-auto">
                  {drillRows.map((r) => (
                    <li key={r.userId} className="py-2 flex items-start justify-between gap-3">
                      <div className="min-w-0">
                        <p className="text-sm text-gray-900 truncate">{r.fullName}</p>
                        {r.detail ? <p className="text-[11px] text-gray-400 truncate">{r.detail}</p> : null}
                      </div>
                      <span
                        className={`text-[11px] font-semibold flex-shrink-0 ${
                          r.status === 'delivered'
                            ? 'text-brand-green'
                            : r.status === 'failed'
                              ? 'text-brand-red'
                              : 'text-gray-400'
                        }`}
                      >
                        {t(`status${r.status.charAt(0).toUpperCase()}${r.status.slice(1)}`)}
                      </span>
                    </li>
                  ))}
                </ul>
                {/* P2-532: pager — the full filtered total is reachable (the old silent LIMIT cap is gone) */}
                <Pagination
                  page={drillPage}
                  perPage={DRILL_PER_PAGE}
                  total={drillTotal}
                  onPage={(p) => {
                    if (!online) return;
                    void loadDeliveries(drill.id, drillStatus, p);
                  }}
                />
              </>
            )}
          </div>
        ) : null}
      </div>
    </div>
  );
}
