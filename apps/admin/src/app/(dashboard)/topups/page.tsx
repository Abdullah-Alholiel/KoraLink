'use client';

import { useTranslations } from 'next-intl';

import { useEffect, useState } from 'react';
import { Loader2, RefreshCcw } from 'lucide-react';
import EmptyState from '@/components/EmptyState';
import LiveBadge from '@/components/LiveBadge';
import { useOnline } from '@/lib/use-online';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import { api, apiErrorToMessage, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import type {
  AdminTopupIntent,
  AdminVerifyTopupOutcome,
} from '@/lib/types';
import { formatDate } from '@/lib/utils';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import Pagination from '@/components/Pagination';
import DataTable, { type ColumnDef } from '@/components/DataTable';
import RecordDrawer from '@/components/RecordDrawer';
import ConfirmDialog from '@/components/ConfirmDialog';
import SortSelect from '@/components/SortSelect';
import { trackEvent } from '@/providers/ObservabilityProvider';
import * as Sentry from '@sentry/nextjs';
import { csvDate, csvAmount } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import LoadingState from '@/components/LoadingState';
import { Download } from 'lucide-react';

type TopupResponse = {
  items: AdminTopupIntent[];
  total: number;
  page: number;
  perPage: number;
  hasMore: boolean;
};

/**
 * P2-529 (run #303): admin wallet top-up / reconciliation surface.
 * Money NEVER moves from this page directly — verify delegates to the API's
 * guarded verifyTopup (binding/amount/currency/replay guards preserved);
 * reconcile triggers the existing sweep. The page is the ops VIEW the
 * reconcile sweep's aged-out alert points at.
 */
export default function TopupsPage() {
  const hq = useTranslations('topups');
  const cf = useTranslations('confirm');
  const tl = useTranslations('list');
  const tc = useTranslations('common');
  // Root translator for classified error copy (apiErrorToMessage resolves
  // `errors.<bucket>` from the root — venues-page pattern).
  const tr = useTranslations();
  const ts = useTranslations('status');
  // RBAC (P2-400): resolve the role once on mount so money buttons never
  // flash for a role that would 403.
  const [role, setRole] = useState<Role | null>(null);
  // P2-412: offline guard for money submits (choke-point backstop in apiFetch).
  const online = useOnline();
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canVerify = can(role, 'topup.verify');
  const canReconcile = can(role, 'topup.reconcile');

  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('');
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AdminTopupIntent | null>(null);
  const [confirmTarget, setConfirmTarget] = useState<AdminTopupIntent | null>(null);
  const [reconcileConfirm, setReconcileConfirm] = useState(false);
  const [reconcileBusy, setReconcileBusy] = useState(false);
  const [paymentId, setPaymentId] = useState('');
  // Money-op feedback (P2-210 pattern): always-mounted polite/assertive pair.
  const [note, setNote] = useState<'success' | 'error' | null>(null);
  const [noteDetail, setNoteDetail] = useState('');
  const [noteSeq, setNoteSeq] = useState(0);
  // A stale note must not outlive its row context (run-#142 Reviewer A MINOR).
  function resetNote() {
    setNote(null);
    setNoteDetail('');
  }

  const qs = new URLSearchParams({ page: String(page), perPage: '20' });
  if (status) qs.set('status', status);
  if (sort) {
    const [field, dir] = sort.split(':');
    qs.set('sortBy', field);
    qs.set('dir', dir);
  }

  const { data, loading, error, reload, live, stale } = useLiveAdminData<TopupResponse>(
    `/admin/topup-intents?${qs.toString()}`,
  );

  async function verify(id: string, pid: string) {
    setBusyId(id);
    try {
      const out = await api.post<AdminVerifyTopupOutcome>(`/admin/topup-intents/${id}/verify`, {
        paymentId: pid,
      });
      reload();
      setNoteSeq((s) => s + 1);
      setNote('success');
      setNoteDetail(
        out.credited
          ? hq('resultCredited', { amount: out.amountSar })
          : hq('resultAlready'),
      );
      setSelected(null);
      trackEvent('admin_topup_verify_success', { page: 'admin.topups' });
    } catch (err) {
      Sentry.captureException(err, { tags: { area: 'admin-topup-verify' } });
      trackEvent('admin_topup_verify_failed', { page: 'admin.topups' });
      setNoteSeq((s) => s + 1);
      setNote('error');
      // PR-Agent r1 MINOR (PR #430): classified localized copy — never the
      // API's raw English string (error-message standard: what+why+next).
      setNoteDetail(apiErrorToMessage(err, tr, 'errors.generic'));
    } finally {
      setBusyId(null);
      setConfirmTarget(null);
    }
  }

  async function reconcile() {
    setReconcileBusy(true);
    try {
      await api.post('/admin/topup-intents/reconcile');
      reload();
      setNoteSeq((s) => s + 1);
      setNote('success');
      setNoteDetail(hq('reconcileDone'));
      trackEvent('admin_topup_reconcile', { page: 'admin.topups' });
    } catch (err) {
      Sentry.captureException(err, { tags: { area: 'admin-topup-reconcile' } });
      setNoteSeq((s) => s + 1);
      setNote('error');
      setNoteDetail(apiErrorToMessage(err, tr, 'errors.generic'));
    } finally {
      setReconcileBusy(false);
      setReconcileConfirm(false);
    }
  }

  const columns: ColumnDef<AdminTopupIntent>[] = [
    {
      key: 'user',
      header: hq('thUser'),
      role: 'identity',
      render: (t) => t.userName ?? '—',
      secondary: (t) => t.userPhone ?? '',
    },
    {
      key: 'status',
      header: hq('thStatus'),
      role: 'meta',
      render: (t) => <StatusBadge status={t.status} />,
    },
    {
      key: 'date',
      header: hq('thDate'),
      role: 'meta',
      cardLabel: hq('thDate'),
      render: (t) => <span dir="ltr">{formatDate(t.createdAt)}</span>,
    },
    {
      key: 'amount',
      header: hq('thAmount'),
      role: 'value',
      align: 'end',
      tabular: true,
      render: (t) => (
        <span className={t.status === 'credited' ? 'text-green-700' : 'text-gray-900'}>
          {t.amountSar} {t.currency}
        </span>
      ),
    },
    {
      key: 'payment',
      header: hq('thPayment'),
      role: 'detail',
      render: (t) => (
        <span dir="ltr">{t.paymentId ? `#${t.paymentId.slice(0, 8).toUpperCase()}` : '—'}</span>
      ),
    },
    {
      key: 'id',
      header: hq('thId'),
      role: 'detail',
      render: (t) => <span dir="ltr">{`#${t.id.slice(0, 8).toUpperCase()}`}</span>,
    },
  ];

  const rows = data?.items ?? [];
  const exportFeedback = useExportFeedback();
  const exportDisabled = loading || !!error || rows.length === 0 || exportFeedback.exporting;

  // P2-529 r2 (run #303): export the FULL filtered set (same filters/sort as
  // the table), not just the rendered page — ops hands auditors the ledger.
  async function onExport() {
    const exported = await exportFeedback.runFullExport<TopupResponse, AdminTopupIntent>({
      url: `/admin/topup-intents?${qs.toString()}`,
      rowKey: 'items',
      build: (allRows) => ({
        columns: [
          { key: 'user', header: hq('thUser'), value: (t: AdminTopupIntent) => t.userName ?? '' },
          { key: 'phone', header: hq('thPhone'), value: (t: AdminTopupIntent) => t.userPhone ?? '' },
          { key: 'status', header: hq('thStatus') },
          { key: 'amount', header: hq('thAmount'), value: (t: AdminTopupIntent) => t.amountSar },
          { key: 'currency', header: hq('thCurrency') },
          { key: 'payment', header: hq('thPayment'), value: (t: AdminTopupIntent) => t.paymentId ?? '' },
          { key: 'intentId', header: hq('thId'), value: (t: AdminTopupIntent) => t.id },
          { key: 'created', header: hq('thDate'), value: (t: AdminTopupIntent) => csvDate(t.createdAt) },
          { key: 'updated', header: hq('updated'), value: (t: AdminTopupIntent) => csvDate(t.updatedAt) },
        ],
        rows: allRows,
        filePrefix: 'koralink-topups',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'admin.topups', rows: exported });
  }

  const sortOptions = [
    { value: '', label: tl('sortNewest') },
    { value: 'created_at:asc', label: tl('sortOldest') },
    { value: 'amount:desc', label: tl('sortAmountHigh') },
    { value: 'amount:asc', label: tl('sortAmountLow') },
  ];

  return (
    <div>
      <PageHeader
        title={hq('title')}
        subtitle={hq('subtitle')}
        actions={
          <>
            <LiveBadge live={live} stale={stale} />
            {canReconcile && (
              <button
                type="button"
                onClick={() => setReconcileConfirm(true)}
                disabled={!online || reconcileBusy}
                title={online ? undefined : tc('offlineActionTitle')}
                aria-disabled={!online || reconcileBusy}
                className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {reconcileBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
                ) : (
                  <RefreshCcw className="h-4 w-4" />
                )}
                {hq('reconcileAction')}
              </button>
            )}
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-3 px-8 py-4">
        <select
          aria-label={tc('filterByStatus')}
          value={status}
          onChange={(e) => {
            resetNote();
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="">{hq('allStatuses')}</option>
          <option value="pending">{ts('pending')}</option>
          <option value="credited">{ts('credited')}</option>
          <option value="failed">{ts('failed')}</option>
        </select>
        <SortSelect
          value={sort}
          options={sortOptions}
          onChange={(v) => {
            resetNote();
            setSort(v);
            setPage(1);
            if (v) {
              const [field, dir] = v.split(':');
              trackEvent('admin_list_sort', { page: 'admin.topups', sortBy: field, dir });
            }
          }}
        />
        <button
          type="button"
          onClick={onExport}
          disabled={exportDisabled}
          aria-label={tc('exportCsv')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {tc('exportCsv')}
        </button>
      </div>

      <ExportFeedbackNote feedback={exportFeedback} />

      {/* money-op feedback pair (P2-210 pattern): always mounted so SRs announce repeats */}
      <p
        role="status"
        aria-live="polite"
        className={`mx-8 text-sm ${note === 'success' ? 'mt-3' : 'h-0'}`}
      >
        {note === 'success' && (
          <span className="inline-block rounded-lg bg-green-50 px-3 py-2 text-green-700">
            {noteDetail || hq('resultCredited', { amount: '' })}
            <span className="sr-only"> #{noteSeq}</span>
          </span>
        )}
      </p>
      <p role="alert" className={`mx-8 text-sm ${note === 'error' ? 'mt-3' : 'h-0'}`}>
        {note === 'error' && (
          <span className="inline-block rounded-lg bg-red-50 px-3 py-2 text-red-700">
            {noteDetail || tc('errors.generic')}
            <span className="sr-only"> #{noteSeq}</span>
          </span>
        )}
      </p>

      {loading ? (
        <LoadingState message={hq('loadingTopups')} />
      ) : error ? (
        <LoadError error={error} onRetry={reload} className="mx-8 my-10" />
      ) : (
        <>
          <div className="px-8">
            <DataTable
              columns={columns}
              rows={rows}
              rowKey={(t) => t.id}
              onRowClick={(t) => {
                resetNote();
                setSelected(t);
                setPaymentId(t.paymentId ?? '');
              }}
              empty={<EmptyState message={hq('empty')} />}
            />
          </div>
          <Pagination
            page={page}
            perPage={20}
            total={data?.total ?? 0}
            onPage={(p) => {
              resetNote();
              setPage(p);
            }}
          />
        </>
      )}

      <RecordDrawer
        open={!!selected}
        onClose={() => setSelected(null)}
        page="admin.topups"
        title={selected?.userName ?? hq('thUser')}
        recordId={selected?.id}
        footerLink={
          selected
            ? { href: `/users/${selected.userId}`, label: tl('openPage') }
            : undefined
        }
        fields={
          selected
            ? [
                { label: hq('thUser'), value: selected.userName ?? '—' },
                {
                  label: hq('thPhone'),
                  value: <span dir="ltr">{selected.userPhone ?? '—'}</span>,
                },
                {
                  label: hq('thAmount'),
                  value: (
                    <span dir="ltr">
                      {selected.amountSar} {selected.currency}
                    </span>
                  ),
                },
                { label: hq('thStatus'), value: <StatusBadge status={selected.status} /> },
                {
                  label: hq('thPayment'),
                  value: <span dir="ltr">{selected.paymentId ?? '—'}</span>,
                },
                { label: hq('created'), value: <span dir="ltr">{formatDate(selected.createdAt)}</span> },
                { label: hq('updated'), value: <span dir="ltr">{formatDate(selected.updatedAt)}</span> },
              ]
            : []
        }
        actions={
          selected && selected.status === 'pending' && canVerify ? (
            busyId === selected.id ? (
              <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
            ) : (
              <div className="flex w-full flex-col gap-2">
                <label className="text-xs font-medium text-gray-600" htmlFor="topup-payment-id">
                  {hq('verifyPaymentLabel')}
                </label>
                <div className="flex gap-2">
                  <input
                    id="topup-payment-id"
                    dir="ltr"
                    value={paymentId}
                    onChange={(e) => setPaymentId(e.target.value)}
                    placeholder={hq('verifyPaymentPlaceholder')}
                    className="w-full rounded-md border border-gray-300 px-2 py-1 text-sm"
                  />
                  <button
                    type="button"
                    onClick={() => setConfirmTarget(selected)}
                    disabled={!online || paymentId.trim().length === 0}
                    title={online ? undefined : tc('offlineActionTitle')}
                    aria-disabled={!online || paymentId.trim().length === 0}
                    className="inline-flex shrink-0 items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    <RefreshCcw className="h-3.5 w-3.5" /> {hq('verifyAction')}
                  </button>
                </div>
              </div>
            )
          ) : undefined
        }
      />

      <ConfirmDialog
        open={!!confirmTarget}
        title={cf('topupVerifyConfirmTitle')}
        message={
          confirmTarget
            ? `${cf('topupVerifyConfirmMessage')} (${confirmTarget.amountSar} ${confirmTarget.currency})`
            : undefined
        }
        confirmLabel={hq('verifyAction')}
        danger
        onConfirm={() => confirmTarget && verify(confirmTarget.id, paymentId.trim())}
        onClose={() => setConfirmTarget(null)}
      />

      <ConfirmDialog
        open={reconcileConfirm}
        title={cf('topupReconcileConfirmTitle')}
        message={cf('topupReconcileConfirmMessage')}
        confirmLabel={hq('reconcileAction')}
        onConfirm={reconcile}
        onClose={() => setReconcileConfirm(false)}
      />
    </div>
  );
}
