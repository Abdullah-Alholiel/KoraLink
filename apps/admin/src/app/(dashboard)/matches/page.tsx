'use client';

import { useTranslations } from 'next-intl';

import { useEffect, useState } from 'react';
import { Ban, Download, Loader2, Pencil } from 'lucide-react';
import EmptyState from '@/components/EmptyState';
import LiveBadge from '@/components/LiveBadge';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import { api, apiErrorToMessage, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import type { AdminMatch, ListResponse } from '@/lib/types';
import { formatDate, formatMoney } from '@/lib/utils';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import Pagination from '@/components/Pagination';
import DataTable, { type ColumnDef } from '@/components/DataTable';
import RecordDrawer from '@/components/RecordDrawer';
import SortSelect from '@/components/SortSelect';
import MatchEditDrawer from '@/components/MatchEditDrawer';
import { useOnline } from '@/lib/use-online';
import { csvDate } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';
import LoadingState from '@/components/LoadingState';

type MatchesResponse = ListResponse<AdminMatch> & { matches: AdminMatch[] };

const TERMINAL = new Set(['Completed', 'Cancelled']);

export default function MatchesPage() {
  const t = useTranslations('hq');
  const ts = useTranslations('status');
  const tl = useTranslations('list');
  const tc = useTranslations('common');
  const online = useOnline();
  // P2-522 (Reviewer A run #298): root translator for apiErrorToMessage — the
  // classifier fallback key lives in the `errors` namespace.
  const tr = useTranslations();
  // P2-522: mutation failures previously vanished (bare try/finally —
  // unhandled rejection, busy reset, zero feedback). Surfaced via role=alert.
  const [actionError, setActionError] = useState<string | null>(null);
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canEditMatch = can(role, 'match.edit');
  const canCancelMatch = can(role, 'match.cancel');
  const [status, setStatus] = useState('');
  const [sort, setSort] = useState('');
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [editing, setEditing] = useState<AdminMatch | null>(null);
  const [selected, setSelected] = useState<AdminMatch | null>(null);

  const sortParts = sort ? sort.split(':') : null;
  const sortField = sortParts?.[0] ?? '';
  const sortDir = sortParts?.[1] ?? '';

  const qs = new URLSearchParams({ page: String(page), perPage: '20' });
  if (status) qs.set('status', status);
  if (sortField) qs.set('sortBy', sortField);
  if (sortDir) qs.set('dir', sortDir);

  const { data, loading, error, reload, live, stale } = useLiveAdminData<MatchesResponse>(`/admin/matches?${qs.toString()}`);

  async function cancel(id: string) {
    setActionError(null);
    setBusyId(id);
    try {
      await api.post(`/admin/matches/${id}/cancel`);
      reload();
      setSelected(null);
    } catch (e) {
      // P2-522 (Reviewer A run #298, P2-451 class): a failed cancel must
      // surface classified copy — the dialog stays open, the row stays put.
      // errors.failed = "no changes were saved" — truthful for a cancel that
      // never landed. The money sweep runs server-side in the same tx.
      setActionError(apiErrorToMessage(e, tr, 'errors.failed'));
    } finally {
      setBusyId(null);
    }
  }

  const columns: ColumnDef<AdminMatch>[] = [
    {
      key: 'match',
      header: t('thMatch'),
      role: 'identity',
      render: (m) => <span className="font-medium text-gray-900">{m.title}</span>,
      secondary: (m) => `${m.venue_name} · ${m.pitch_name}`,
    },
    {
      key: 'price',
      header: t('thPrice'),
      role: 'value',
      align: 'end',
      tabular: true,
      render: (m) => formatMoney(m.price_per_player),
    },
    {
      key: 'status',
      header: t('thStatus'),
      role: 'meta',
      render: (m) => <StatusBadge status={m.status} />,
    },
    {
      key: 'scheduled',
      header: t('thScheduled'),
      role: 'meta',
      cardLabel: t('thScheduled'),
      render: (m) => <span dir="ltr">{formatDate(m.scheduled_at)}</span>,
    },
    {
      key: 'host',
      header: t('thHost'),
      role: 'detail',
      render: (m) => m.host_name ?? '—',
    },
    {
      key: 'spots',
      header: t('thSpots'),
      role: 'detail',
      tabular: true,
      render: (m) => (
        <span dir="ltr">
          {m.spots_filled}/{m.max_players}
        </span>
      ),
    },
  ];

  const sortOptions = [
    { value: '', label: tl('sortNewest') },
    { value: 'scheduled_at:asc', label: tl('sortOldest') },
    { value: 'price_per_player:desc', label: tl('sortAmountHigh') },
    { value: 'price_per_player:asc', label: tl('sortAmountLow') },
  ];

  function onSortChange(v: string) {
    setSort(v);
    setPage(1);
    if (v) {
      const [field, dir] = v.split(':');
      trackEvent('admin_list_sort', { page: 'admin.matches', sortBy: field, dir });
    }
  }

  const rows = data?.matches ?? [];
  const exportFeedback = useExportFeedback();
  const exportDisabled = loading || !!error || rows.length === 0 || exportFeedback.exporting;


  // P2-147: export the FULL filtered set (same filters/sort as the table),
  // not just the rendered page.
  async function onExport() {
    const exported = await exportFeedback.runFullExport<MatchesResponse, AdminMatch>({
      url: `/admin/matches?${qs.toString()}`,
      rowKey: 'matches',
      build: (allRows) => ({
        columns: [
          { key: 'match', header: t('thMatch'), value: (m: AdminMatch) => m.title ?? '' },
          { key: 'venue', header: t('thVenue'), value: (m: AdminMatch) => m.venue_name ?? '' },
          { key: 'pitch', header: t('thPitch'), value: (m: AdminMatch) => m.pitch_name ?? '' },
          { key: 'status', header: t('thStatus'), value: (m: AdminMatch) => m.status },
          { key: 'scheduled', header: t('thScheduled'), value: (m: AdminMatch) => csvDate(m.scheduled_at) },
          { key: 'host', header: t('thHost'), value: (m: AdminMatch) => m.host_name ?? '' },
          { key: 'price', header: t('thPrice'), value: (m: AdminMatch) => String(m.price_per_player ?? 0) },
          { key: 'spots', header: t('thSpots'), value: (m: AdminMatch) => `${m.spots_filled ?? 0}/${m.max_players ?? 0}` },
          { key: 'id', header: t('thId') },
        ],
        rows: allRows,
        filePrefix: 'koralink-matches',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'admin.matches', rows: exported });
  }

  return (
    <div>
      <PageHeader title={t('matchesTitle')} subtitle={t('matchesSubtitle')} actions={<LiveBadge live={live} stale={stale} />} />

      <div className="flex flex-wrap items-center gap-3 px-8 py-4">
        <select
          aria-label={tc('filterByStatus')}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="">{t('allStatuses')}</option>
          <option value="Open">{ts('open')}</option>
          <option value="Full">{ts('full')}</option>
          <option value="InProgress">{ts('inprogress')}</option>
          <option value="Completed">{ts('completed')}</option>
          <option value="Cancelled">{ts('cancelled')}</option>
        </select>
        <SortSelect value={sort} options={sortOptions} onChange={onSortChange} />
        <button
          type="button"
          onClick={onExport}
          disabled={exportDisabled}
          aria-label={tc('exportCsv')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {t('exportMatches')}
        </button>
      </div>

      {/* shared always-mounted live-region pair (success polite /
           error assertive) — markup lives beside the hook */}
      <ExportFeedbackNote feedback={exportFeedback} />

      {loading ? (
        <LoadingState message={t('loadingMatches')} />
      ) : error ? (
        <LoadError error={error} onRetry={reload} className="mx-8 my-10" />
      ) : (
        <>
          <div className="px-8">
            <DataTable
              columns={columns}
              rows={data?.matches ?? []}
              rowKey={(m) => m.id}
              onRowClick={(m) => {
                // P2-522 r2 (PR-Agent MINOR): a stale cancel-failure alert must
                // never render in a DIFFERENT record's drawer — clear it on
                // every new selection.
                setActionError(null);
                setSelected(m);
              }}
              empty={<EmptyState message={tc('noData')} />}
            />
          </div>
          <Pagination page={page} perPage={20} total={data?.total ?? 0} onPage={setPage} />
        </>
      )}

      <RecordDrawer
        open={!!selected}
        onClose={() => setSelected(null)}
        page="admin.matches"
        title={selected?.title ?? t('thMatch')}
        recordId={selected?.id}
        fields={
          selected
            ? [
                { label: t('thVenue'), value: selected.venue_name },
                { label: t('thPitch'), value: selected.pitch_name },
                { label: t('thHost'), value: selected.host_name ?? '—' },
                { label: t('thStatus'), value: <StatusBadge status={selected.status} /> },
                { label: t('thScheduled'), value: <span dir="ltr">{formatDate(selected.scheduled_at)}</span> },
                {
                  label: t('thSpots'),
                  value: (
                    <span dir="ltr">
                      {selected.spots_filled}/{selected.max_players}
                    </span>
                  ),
                },
                { label: t('thPrice'), value: formatMoney(selected.price_per_player) },
              ]
            : []
        }
        actions={
          selected &&
          (busyId === selected.id ||
            !!actionError ||
            (!TERMINAL.has(selected.status) && (canEditMatch || canCancelMatch))) ? (
            busyId === selected.id ? (
              <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {/* P2-522 r1 (PR-Agent MINOR): the cancel failure alert renders
                    HERE — inside the drawer footer — not at page top: with the
                    RecordDrawer open its overlay covers the page body, so a
                    page-level alert would be visually obscured (partial
                    silent-failure regression). Cancel only fires from this
                    footer, so the drawer is always open when this matters.
                    r5: the alert sits OUTSIDE the !TERMINAL conditional — a
                    live refresh flipping the match terminal right after a
                    failed cancel must not swallow the message. */}
                {actionError && (
                  <p role="alert" className="w-full text-xs text-red-600">
                    {actionError}
                  </p>
                )}
                {!TERMINAL.has(selected.status) && (
                <>
                {canEditMatch && (
                <button
                  onClick={() => setEditing(selected)}
                  disabled={!online}
                  title={!online ? tc('offlineActionTitle') : undefined}
                  aria-disabled={!online}
                  className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-2 py-1 text-xs font-medium text-white hover:bg-gray-700 disabled:opacity-50"
                >
                  <Pencil className="h-3.5 w-3.5" /> {t('editAction')}
                </button>
                )}
                {canCancelMatch && (
                <button
                  onClick={() => cancel(selected.id)}
                  disabled={!online}
                  title={!online ? tc('offlineActionTitle') : undefined}
                  aria-disabled={!online}
                  className="inline-flex items-center gap-1 rounded-md bg-amber-50 px-2 py-1 text-xs font-medium text-amber-700 hover:bg-amber-100 disabled:opacity-50"
                >
                  <Ban className="h-3.5 w-3.5" /> {t('cancelAction')}
                </button>
                )}
                </>
                )}
              </div>
            )
          ) : undefined
        }
      />

      <MatchEditDrawer
        match={editing}
        onClose={() => setEditing(null)}
        onSaved={() => {
          // P2-522 r7 (PR-Agent MINOR): a successful edit save contradicts a
          // stale cancel-failure banner ("no changes were saved") — clear it
          // so the footer never contradicts the just-completed save.
          setActionError(null);
          reload();
        }}
      />
    </div>
  );
}
