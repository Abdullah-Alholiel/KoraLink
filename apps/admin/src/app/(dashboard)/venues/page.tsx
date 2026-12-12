'use client';

import { useTranslations } from 'next-intl';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { CheckCircle2, Download, Loader2, Pencil, Search, UserCog, XCircle } from 'lucide-react';
import EmptyState from '@/components/EmptyState';
import LiveBadge from '@/components/LiveBadge';
import { useOnline } from '@/lib/use-online';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import { api, apiErrorToMessage, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import type { AdminVenue, ListResponse, PartnerVenueRow } from '@/lib/types';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import Pagination from '@/components/Pagination';
import DataTable, { type ColumnDef } from '@/components/DataTable';
import RecordDrawer from '@/components/RecordDrawer';
import VenueTransferDrawer from '@/components/VenueTransferDrawer';
import VenueFormDrawer from '@/components/VenueFormDrawer';
import LoadingState from '@/components/LoadingState';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';

type VenuesResponse = ListResponse<AdminVenue> & { venues: AdminVenue[] };

export default function VenuesPage() {
  const t = useTranslations('hq');
  const tr = useTranslations();
  const ts = useTranslations('status');
  const tc = useTranslations('common');
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  // P2-412: offline guard for approve/reject/transfer submits.
  const online = useOnline();
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canApprove = can(role, 'venue.approve');
  const canTransfer = can(role, 'venue.transfer');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  // P2-448: 'missing' lists venues with no map pin (invisible to geo queries).
  const [coords, setCoords] = useState<'all' | 'missing'>('all');
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [transferring, setTransferring] = useState<AdminVenue | null>(null);
  const [editing, setEditing] = useState<PartnerVenueRow | null>(null);
  const [selected, setSelected] = useState<AdminVenue | null>(null);
  // P2-412 r1: approve/reject failure surface (previously silent unhandled rejection).
  const [decisionError, setDecisionError] = useState<string | null>(null);

  const qs = new URLSearchParams({ page: String(page), perPage: '20' });
  if (search) qs.set('search', search);
  if (status !== 'all') qs.set('status', status);
  if (coords !== 'all') qs.set('coords', coords);

  const { data, loading, error, reload, live, stale } = useLiveAdminData<VenuesResponse>(`/admin/venues?${qs.toString()}`);

  async function decide(id: string, decision: 'approve' | 'reject') {
    setBusyId(id);
    setDecisionError(null);
    try {
      await api.post(`/admin/venues/${id}/decision`, { decision });
      reload();
      setSelected(null);
    } catch (e) {
      // P2-412 r1: the offline guard (and any other failure) now lands here —
      // previously a bare try/finally leaked unhandled rejections silently.
      setDecisionError(apiErrorToMessage(e, tr, 'errors.failed'));
    } finally {
      setBusyId(null);
    }
  }

  /** Fetch the full venue row (hours/closed days live in the detail shape). */
  async function startEdit(v: AdminVenue) {
    setBusyId(v.id);
    try {
      const detail = await api.get<PartnerVenueRow>(`/admin/venues/${v.id}`);
      setEditing(detail);
      setSelected(null);
    } catch (e) {
      // Reviewer A run #258 (P2-451): same class as the P2-412 r1 fix above —
      // a bare try/finally leaked unhandled rejections when the detail fetch
      // fails (offline / 404 / 500): no user-visible error, console noise.
      setDecisionError(apiErrorToMessage(e, tr, 'errors.failed'));
    } finally {
      setBusyId(null);
    }
  }

  const columns: ColumnDef<AdminVenue>[] = [
    {
      key: 'venue',
      header: t('thVenue'),
      role: 'identity',
      render: (v) => (
        <Link
          href={`/venues/${v.id}`}
          onClick={(e) => e.stopPropagation()}
          className="font-medium text-gray-900 hover:text-brand-600"
        >
          {v.name}
        </Link>
      ),
      secondary: (v) => v.address,
    },
    {
      key: 'pitches',
      header: t('thPitches'),
      role: 'value',
      align: 'end',
      tabular: true,
      cardLabel: t('thPitches'),
      render: (v) => v.pitch_count ?? 0,
    },
    {
      key: 'verification',
      header: t('thVerification'),
      role: 'meta',
      render: (v) => <StatusBadge status={v.verification_status ?? 'pending'} />,
    },
    {
      key: 'approved',
      header: ts('approved'),
      role: 'meta',
      render: (v) => <StatusBadge status={v.is_approved ? 'approved' : 'pending'} />,
    },
    {
      key: 'city',
      header: t('thCity'),
      role: 'detail',
      render: (v) => v.city,
    },
    {
      key: 'owner',
      header: t('thOwner'),
      role: 'detail',
      render: (v) => v.owner_name ?? '—',
    },
    {
      key: 'coords',
      header: t('thCoords'),
      role: 'detail',
      render: (v) =>
        v.lat != null && v.lng != null ? (
          <span dir="ltr" className="tabular-nums">
            {Number(v.lat).toFixed(4)}, {Number(v.lng).toFixed(4)}
          </span>
        ) : (
          <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-medium text-amber-700">
            {t('coordsMissing')}
          </span>
        ),
    },
  ];

  // P2-147 semantics on this page too (run #243): export the FULL filtered set
  // (same search/status filters the table shows), not just the rendered page.
  const exportFeedback = useExportFeedback();
  const rows = data?.venues ?? [];
  const exportDisabled = loading || !!error || rows.length === 0 || exportFeedback.exporting;

  async function onExport() {
    const exported = await exportFeedback.runFullExport<VenuesResponse, AdminVenue>({
      url: `/admin/venues?${qs.toString()}`,
      rowKey: 'venues',
      build: (allRows) => ({
        columns: [
          { key: 'venue', header: t('thVenue'), value: (v: AdminVenue) => v.name },
          { key: 'address', header: t('thAddress'), value: (v: AdminVenue) => v.address },
          { key: 'city', header: t('thCity'), value: (v: AdminVenue) => v.city },
          {
            key: 'lat',
            header: t('csvLat'),
            value: (v: AdminVenue) => (v.lat != null ? String(v.lat) : ''),
          },
          {
            key: 'lng',
            header: t('csvLng'),
            value: (v: AdminVenue) => (v.lng != null ? String(v.lng) : ''),
          },
          { key: 'owner', header: t('thOwner'), value: (v: AdminVenue) => v.owner_name ?? '' },
          {
            key: 'pitches',
            header: t('thPitches'),
            value: (v: AdminVenue) => String(v.pitch_count ?? 0),
          },
          {
            key: 'verification',
            header: t('thVerification'),
            value: (v: AdminVenue) => v.verification_status ?? 'pending',
          },
          {
            key: 'approved',
            header: ts('approved'),
            value: (v: AdminVenue) => (v.is_approved ? t('exportYes') : t('exportNo')),
          },
          { key: 'id', header: t('thId') },
        ],
        rows: allRows,
        filePrefix: 'koralink-venues',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'admin.venues', rows: exported });
  }

  return (
    <div>
      <PageHeader title={t('venuesTitle')} subtitle={t('venuesSubtitle')} actions={<LiveBadge live={live} stale={stale} />} />

      <div className="flex flex-wrap items-center gap-3 px-8 py-4">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            setPage(1);
            setSearch(searchInput);
          }}
          className="flex items-center gap-2"
        >
          <div className="relative">
            <Search className="absolute start-2.5 top-2.5 h-4 w-4 text-gray-400" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t('searchVenue')}
              className="w-64 rounded-lg border border-gray-300 py-2 ps-8 pe-3 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
            />
          </div>
          <button type="submit" className="rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700">
            {tc('search')}
          </button>
        </form>

        <select
          aria-label={tc('filterByStatus')}
          value={status}
          onChange={(e) => {
            setStatus(e.target.value);
            setPage(1);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="all">{t('allStatuses')}</option>
          <option value="approved">{ts('approved')}</option>
          <option value="pending">{ts('pending')}</option>
          <option value="rejected">{ts('rejected')}</option>
        </select>

        <select
          aria-label={t('filterByCoords')}
          value={coords}
          onChange={(e) => {
            setCoords(e.target.value === 'missing' ? 'missing' : 'all');
            setPage(1);
          }}
          className="rounded-lg border border-gray-300 px-3 py-2 text-sm"
        >
          <option value="all">{t('coordsAll')}</option>
          <option value="missing">{t('coordsMissing')}</option>
        </select>

        <button
          type="button"
          onClick={onExport}
          disabled={exportDisabled}
          aria-label={tc('exportCsv')}
          className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Download className="h-4 w-4" />
          {t('exportVenues')}
        </button>
      </div>

      {/* shared always-mounted live-region pair (success polite /
           error assertive) — markup lives beside the hook */}
      <ExportFeedbackNote feedback={exportFeedback} />

      {loading ? (
        <LoadingState message={t('loadingVenues')} />
      ) : error ? (
        <LoadError error={error} onRetry={reload} className="mx-8 my-10" />
      ) : (
        <>
          <div className="px-8">
            <DataTable
              columns={columns}
              rows={rows}
              rowKey={(v) => v.id}
              onRowClick={(v) => setSelected(v)}
              empty={<EmptyState message={tc('noData')} />}
            />
          </div>
          <Pagination page={page} perPage={20} total={data?.total ?? 0} onPage={setPage} />
        </>
      )}

      <RecordDrawer
        open={!!selected}
        onClose={() => setSelected(null)}
        page="admin.venues"
        title={selected?.name ?? t('thVenue')}
        recordId={selected?.id}
        fields={
          selected
            ? [
                { label: t('thCity'), value: selected.city },
                { label: t('thOwner'), value: selected.owner_name ?? '—' },
                { label: t('thPitches'), value: selected.pitch_count ?? 0 },
                { label: t('thVerification'), value: <StatusBadge status={selected.verification_status ?? 'pending'} /> },
                { label: ts('approved'), value: <StatusBadge status={selected.is_approved ? 'approved' : 'pending'} /> },
                { label: t('thVenue'), value: selected.address },
              ]
            : []
        }
        actions={
          selected ? (
            busyId === selected.id ? (
              <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {!selected.is_approved && canApprove && (
                  <>
                    <button
                      onClick={() => decide(selected.id, 'approve')}
                      disabled={!online}
                      title={online ? undefined : t('offlineActionTitle')}
                      aria-disabled={!online}
                      className="inline-flex items-center gap-1 rounded-md bg-green-50 px-2 py-1 text-xs font-medium text-green-700 hover:bg-green-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <CheckCircle2 className="h-3.5 w-3.5" /> {t('approveAction')}
                    </button>
                    <button
                      onClick={() => decide(selected.id, 'reject')}
                      disabled={!online}
                      title={online ? undefined : t('offlineActionTitle')}
                      aria-disabled={!online}
                      className="inline-flex items-center gap-1 rounded-md bg-red-50 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-100 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <XCircle className="h-3.5 w-3.5" /> {t('rejectAction')}
                    </button>
                    {decisionError && (
                      <p role="alert" className="mt-2 w-full text-xs text-red-600">
                        {decisionError}
                      </p>
                    )}
                  </>
                )}
                {canTransfer && (
                <button
                  onClick={() => setTransferring(selected)}
                  className="inline-flex items-center gap-1 rounded-md bg-gray-900 px-2 py-1 text-xs font-medium text-white hover:bg-gray-700"
                >
                  <UserCog className="h-3.5 w-3.5" /> {t('transferAction')}
                </button>
                )}
                {canTransfer && (
                <button
                  onClick={() => startEdit(selected)}
                  className="inline-flex items-center gap-1 rounded-md border border-gray-300 px-2 py-1 text-xs font-medium text-gray-700 hover:bg-gray-50"
                >
                  <Pencil className="h-3.5 w-3.5" /> {tc('edit')}
                </button>
                )}
              </div>
            )
          ) : undefined
        }
      />

      <VenueTransferDrawer
        venue={transferring}
        onClose={() => setTransferring(null)}
        onSaved={reload}
      />

      <VenueFormDrawer
        open={!!editing}
        venue={editing}
        onClose={() => setEditing(null)}
        onSaved={reload}
        endpointBase="/admin"
      />
    </div>
  );
}
