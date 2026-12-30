'use client';

import { useEffect, useState } from 'react';
import { CalendarClock, Download, Loader2, Search } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import EmptyState from '@/components/EmptyState';
import { api, apiErrorToMessage, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import type { AdminPitchList, AdminPitchRow, AdminVenueListRow, PartnerSlot } from '@/lib/types';
import { formatMoney } from '@/lib/utils';
import { weekEnd, weekStart } from '@/lib/week';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import Pagination from '@/components/Pagination';
import PitchFormDrawer from '@/components/PitchFormDrawer';
import ScheduleDrawer from '@/components/ScheduleDrawer';
import { useOnline } from '@/lib/use-online';
import DataTable, { type ColumnDef } from '@/components/DataTable';
import RecordDrawer from '@/components/RecordDrawer';
import type { PitchFormResult } from '@/components/PitchFormDrawer';
import { csvAmount } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';

interface SlotsResponse {
  slots: PartnerSlot[];
}

/**
 * HQ pitch management (admin-ux-overhaul slice 2; restructured 2026-09-07):
 * every pitch across all venues with owner resolution, search, and admin edit
 * (rate, size, active, cross-venue move = effective ownership hand-off).
 */
export default function AdminPitchesPage() {
  const t = useTranslations('adminPitches');
  const ts = useTranslations('status');
  const tc = useTranslations('common');
  const online = useOnline();
  // P2-522 (Reviewer A run #298): root translator for apiErrorToMessage — the
  // classifier fallback key lives in the `errors` namespace.
  const tr = useTranslations();
  // P2-522: mutation failures previously vanished (bare try/finally —
  // unhandled rejection, busy reset, zero feedback). Surfaced via role=alert.
  const [actionError, setActionError] = useState<string | null>(null);
  // hq namespace reuse for CSV export headers that adminPitches doesn't define
  // (city/phone/ID — run #243). Same pattern as venues page using ts() for the
  // approved column header.
  const hqLocale = useTranslations('hq');
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canEditPitch = can(role, 'pitch.edit');
  const [searchInput, setSearchInput] = useState('');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [editing, setEditing] = useState<AdminPitchRow | null>(null);
  const [schedulePitchId, setSchedulePitchId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [selected, setSelected] = useState<AdminPitchRow | null>(null);

  // Debounced search: 300ms after the last keystroke, back to page 1.
  useEffect(() => {
    const timer = setTimeout(() => {
      setSearch(searchInput.trim());
      setPage(1);
    }, 300);
    return () => clearTimeout(timer);
  }, [searchInput]);

  const qs = new URLSearchParams({ page: String(page), perPage: '20' });
  if (search) qs.set('search', search);
  const { data, loading, error, reload } = useLiveAdminData<AdminPitchList>(
    `/admin/pitches?${qs.toString()}`,
    ['venues'],
  );

  // Venue options for the edit drawer (cross-venue move / ownership hand-off).
  const venues = useLiveAdminData<{ venues: AdminVenueListRow[] }>('/admin/venues?perPage=100', ['venues']);

  // P2-124 (run #86): resolved once per mount + re-synced whenever the schedule
  // drawer opens — synchronously in the open handler (PR-Agent MINOR on #51:
  // an effect-after-render still fires the first fetch with the stale range;
  // openSchedule writes the fresh window BEFORE the URL derives, so the very
  // first slots fetch already carries the current week).
  const [weekFrom, setWeekFrom] = useState(() => weekStart());
  const [weekTo, setWeekTo] = useState(() => weekEnd());
  function openSchedule(id: string) {
    setWeekFrom(weekStart());
    setWeekTo(weekEnd());
    setSchedulePitchId(id);
  }
  const scheduleState = useLiveAdminData<SlotsResponse>(
    schedulePitchId ? `/admin/pitches/${schedulePitchId}/slots?from=${weekFrom}&to=${weekTo}` : '/admin/pitches',
    [],
    { pollMs: 60_000 },
  );
  const schedule = schedulePitchId ? scheduleState : { ...scheduleState, data: undefined, loading: false };
  const schedulePitch = (data?.pitches ?? []).find((p) => p.id === schedulePitchId) ?? null;

  async function save(pitch: AdminPitchRow, values: PitchFormResult) {
    await api.patch(`/admin/pitches/${pitch.id}`, {
      name: values.name,
      size: values.size,
      surface_type: values.surface_type,
      environment: values.environment,
      hourly_rate: values.hourly_rate,
      is_active: values.is_active,
      ...(values.venue_id && values.venue_id !== pitch.venue_id ? { venue_id: values.venue_id } : {}),
    });
    await reload();
  }

  async function toggleActive(p: AdminPitchRow) {
    setActionError(null);
    setBusyId(p.id);
    try {
      await api.patch(`/admin/pitches/${p.id}`, { is_active: !p.is_active });
      await reload();
    } catch (e) {
      // P2-522 (Reviewer A run #298, P2-451 class): a failed is_active PATCH
      // must surface classified copy — never a silent unhandled rejection.
      setActionError(apiErrorToMessage(e, tr, 'adminPitches.failed'));
    } finally {
      setBusyId(null);
    }
  }

  const columns: ColumnDef<AdminPitchRow>[] = [
    {
      key: 'pitch',
      header: t('thPitch'),
      role: 'identity',
      render: (p) => <span className="font-medium text-gray-900">{p.name}</span>,
      secondary: (p) => `${p.venue_name} · ${p.venue_city}`,
    },
    {
      key: 'rate',
      header: t('thRate'),
      role: 'value',
      align: 'end',
      tabular: true,
      render: (p) => formatMoney(p.hourly_rate),
    },
    {
      key: 'status',
      header: t('thStatus'),
      role: 'meta',
      render: (p) => <StatusBadge status={p.is_active ? 'active' : 'inactive'} />,
    },
    {
      key: 'slots',
      header: t('thSlots'),
      role: 'meta',
      cardLabel: t('thSlots'),
      tabular: true,
      render: (p) => (
        <span dir="ltr">
          {p.slots_booked ?? 0}/{p.slots_total ?? 0}
        </span>
      ),
    },
    {
      key: 'owner',
      header: t('thOwner'),
      role: 'detail',
      render: (p) => (
        <>
          {p.owner_name ?? <span className="text-gray-400">{t('ownerNone')}</span>}
          {p.owner_phone && (
            <span className="ms-2 text-xs text-gray-400" dir="ltr">
              {p.owner_phone}
            </span>
          )}
        </>
      ),
    },
    {
      key: 'size',
      header: t('thSize'),
      role: 'detail',
      render: (p) => <span dir="ltr">{p.size}</span>,
    },
  ];

  // P2-147 semantics on this page too (run #243): export the FULL filtered
  // search set, not just the rendered page.
  const exportFeedback = useExportFeedback();
  const pitchRows = data?.pitches ?? [];
  const exportDisabled = loading || !!error || pitchRows.length === 0 || exportFeedback.exporting;

  async function onExport() {
    const exported = await exportFeedback.runFullExport<AdminPitchList, AdminPitchRow>({
      url: `/admin/pitches?${qs.toString()}`,
      rowKey: 'pitches',
      build: (allRows) => ({
        columns: [
          { key: 'pitch', header: t('thPitch'), value: (p: AdminPitchRow) => p.name },
          { key: 'venue', header: t('thVenue'), value: (p: AdminPitchRow) => p.venue_name },
          { key: 'city', header: hqLocale('thCity'), value: (p: AdminPitchRow) => p.venue_city },
          {
            key: 'rate',
            header: t('thRate'),
            value: (p: AdminPitchRow) => csvAmount(p.hourly_rate),
          },
          {
            key: 'status',
            header: t('thStatus'),
            value: (p: AdminPitchRow) =>
              p.is_active ? hqLocale('exportYes') : hqLocale('exportNo'),
          },
          {
            key: 'owner',
            header: t('thOwner'),
            value: (p: AdminPitchRow) => p.owner_name ?? '',
          },
          {
            key: 'phone',
            header: hqLocale('thPhone'),
            value: (p: AdminPitchRow) => p.owner_phone ?? '',
          },
          { key: 'size', header: t('thSize'), value: (p: AdminPitchRow) => p.size },
          { key: 'id', header: hqLocale('thId') },
        ],
        rows: allRows,
        filePrefix: 'koralink-pitches',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'admin.pitches', rows: exported });
  }

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} />

      <div className="p-8">
        <div className="mb-4 max-w-md">
          <div className="flex items-center gap-2 rounded-lg border border-gray-300 bg-white px-3 py-2 focus-within:border-brand-500">
            <Search className="h-4 w-4 flex-shrink-0 text-gray-400" />
            <input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder={t('searchPh')}
              className="w-full bg-transparent text-sm outline-none placeholder:text-gray-400"
            />
          </div>
        </div>

        <div className="mb-4 flex items-center justify-between gap-3">
          <ExportFeedbackNote feedback={exportFeedback} />
          <button
            type="button"
            onClick={onExport}
            disabled={exportDisabled}
            aria-label={tc('exportCsv')}
            className="inline-flex flex-shrink-0 items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {t('exportPitches')}
          </button>
        </div>

        {loading && !data ? (
          <div className="flex items-center justify-center gap-2 py-16 text-sm text-gray-500">
            <Loader2 className="h-4 w-4 animate-spin" /> {tc('loading')}
          </div>
        ) : error ? (
          <LoadError error={error} onRetry={reload} className="my-16 self-center" />
        ) : (
          <>
            <DataTable
              columns={columns}
              rows={data?.pitches ?? []}
              rowKey={(p) => p.id}
              onRowClick={(p) => {
                // P2-522 r5 (PR-Agent MINOR): same stale-alert class as matches
                // r2 — clear a failed toggle's banner on every new selection.
                setActionError(null);
                setSelected(p);
              }}
              empty={<EmptyState message={t('empty')} className="px-4 py-12 text-center" />}
            />
            {data && <Pagination page={data.page} perPage={data.perPage} total={data.total} onPage={setPage} />}
          </>
        )}
      </div>

      <RecordDrawer
        open={!!selected}
        onClose={() => {
          // P2-522 r5 (PR-Agent MINOR): closing the drawer clears a stale
          // toggle-failure banner so it can never re-render in another
          // record's footer.
          setActionError(null);
          setSelected(null);
        }}
        page="admin.pitches"
        title={selected?.name ?? t('thPitch')}
        recordId={selected?.id}
        fields={
          selected
            ? [
                { label: t('thVenue'), value: `${selected.venue_name} · ${selected.venue_city}` },
                {
                  label: t('thOwner'),
                  value: (
                    <>
                      {selected.owner_name ?? t('ownerNone')}
                      {selected.owner_phone && (
                        <span className="ms-2 text-xs text-gray-400" dir="ltr">
                          {selected.owner_phone}
                        </span>
                      )}
                    </>
                  ),
                },
                { label: t('thSize'), value: <span dir="ltr">{selected.size}</span> },
                { label: t('thRate'), value: formatMoney(selected.hourly_rate) },
                {
                  label: t('thSlots'),
                  value: (
                    <span dir="ltr">
                      {selected.slots_booked ?? 0}/{selected.slots_total ?? 0}
                    </span>
                  ),
                },
                { label: t('thStatus'), value: <StatusBadge status={selected.is_active ? 'active' : 'inactive'} /> },
              ]
            : []
        }
        actions={
          selected ? (
            busyId === selected.id ? (
              <Loader2 className="h-4 w-4 animate-spin text-gray-400" />
            ) : (
              <div className="flex flex-wrap items-center gap-2">
                {/* P2-522 r4 (PR-Agent MINOR): the toggle failure alert renders
                    HERE — inside the drawer footer — not at page top: with the
                    RecordDrawer open its overlay covers the page body, so a
                    page-level alert would be visually obscured (the same
                    r1-class placement fix as the matches cancel alert). */}
                {actionError && (
                  <p role="alert" className="w-full text-xs text-red-600">
                    {actionError}
                  </p>
                )}
                <button
                  onClick={() => openSchedule(selected.id)}
                  className="inline-flex items-center gap-1 rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50"
                >
                  <CalendarClock className="h-3.5 w-3.5" /> {t('scheduleBtn')}
                </button>
                {canEditPitch && (
                <>
                <button
                  onClick={() => toggleActive(selected)}
                  disabled={!online}
                  title={!online ? tc('offlineActionTitle') : undefined}
                  aria-disabled={!online}
                  aria-label={selected.is_active ? ts('inactive') : ts('active')}
                  className="rounded-lg border border-gray-300 px-2.5 py-1.5 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {selected.is_active ? '−' : '✓'}
                </button>
                <button
                  onClick={() => setEditing(selected)}
                  className="rounded-lg bg-gray-900 px-2.5 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                >
                  {tc('edit')}
                </button>
                </>
                )}
              </div>
            )
          ) : undefined
        }
      />

      <ScheduleDrawer
        open={!!schedulePitch}
        onClose={() => setSchedulePitchId(null)}
        pitchId={schedulePitch?.id ?? ''}
        pitchName={`${schedulePitch?.name ?? ''} · ${schedulePitch?.venue_name ?? ''}`}
        slots={schedule.data?.slots ?? []}
        loading={schedule.loading}
        onChanged={scheduleState.reload}
        endpointBase="/admin"
      />

      <PitchFormDrawer
        open={!!editing}
        pitch={editing}
        venues={venues.data?.venues ?? null}
        showVenueSelect
        showIsActive
        onClose={() => setEditing(null)}
        onSubmit={async (values) => {
          if (!editing) return;
          await save(editing, values);
        }}
      />
    </div>
  );
}
