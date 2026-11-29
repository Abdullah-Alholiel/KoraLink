'use client';

import Link from 'next/link';
import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import LiveBadge from '@/components/LiveBadge';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import EmptyState from '@/components/EmptyState';
import type { AdminVenue, PartnerMatchList, PartnerMatchRow } from '@/lib/types';
import { formatDate } from '@/lib/utils';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import DataTable, { type ColumnDef } from '@/components/DataTable';
import SortSelect from '@/components/SortSelect';
import { trackEvent } from '@/providers/ObservabilityProvider';
import LoadingState from '@/components/LoadingState';
import { Download } from 'lucide-react';
import { csvDate } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import * as Sentry from '@sentry/nextjs';

const STATUS_OPTIONS = ['Open', 'Full', 'InProgress', 'Completed', 'Cancelled'];
const PAGE_SIZE = 20;

interface PitchOption {
  id: string;
  name: string;
  venue_id: string | null;
  venue_name: string | null;
}

export default function PartnerMatchesPage() {
  const t = useTranslations('partner.matches');
  const tl = useTranslations('list');
  const tr = useTranslations();
  const router = useRouter();
  const [scope, setScope] = useState<'today' | 'upcoming'>('today');
  const [status, setStatus] = useState<string>('');
  const [sort, setSort] = useState('');
  // P2-30: venue/pitch narrowing + server-side pager.
  const [venueId, setVenueId] = useState<string>('');
  const [pitchId, setPitchId] = useState<string>('');
  const [page, setPage] = useState(1);

  const { data: venues, reload, live, stale } = useLiveAdminData<AdminVenue[]>('/partner/venues', ['venues']);
  const { data: pitches } = useLiveAdminData<PitchOption[]>('/partner/pitches', ['pitches']);

  const venuePitches = useMemo(
    () => (pitches ?? []).filter((p) => !venueId || p.venue_id === venueId),
    [pitches, venueId],
  );

  const path = useMemo(() => {
    const qs = new URLSearchParams({ scope });
    if (status) qs.set('status', status);
    if (venueId) qs.set('venueId', venueId);
    if (pitchId) qs.set('pitchId', pitchId);
    if (sort) {
      const [field, dir] = sort.split(':');
      qs.set('sortBy', field);
      qs.set('dir', dir);
    }
    qs.set('limit', String(PAGE_SIZE));
    qs.set('offset', String((page - 1) * PAGE_SIZE));
    return `/partner/matches?${qs.toString()}`;
  }, [scope, status, venueId, pitchId, sort, page]);

  // Any filter change resets to the first page.
  useEffect(() => {
    setPage(1);
  }, [scope, status, venueId, pitchId, sort]);

  const { data, loading, error } = useLiveAdminData<PartnerMatchList>(path, ['matches']);

  const total = data?.total ?? 0;
  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  // P2-147 semantics on this page too (run #243): export the FULL filtered set
  // (scope/status/venue/pitch filters + sort the table shows). This endpoint
  // pages by limit/offset, so the export walks the offset cursor.
  const exportFeedback = useExportFeedback();
  const matchRows = data?.matches ?? [];
  const exportDisabled = loading || !!error || matchRows.length === 0 || exportFeedback.exporting;

  async function onExport() {
    const exported = await exportFeedback.runFullExportOffset<PartnerMatchList, PartnerMatchRow>({
      url: path,
      rowKey: 'matches',
      build: (allRows) => ({
        columns: [
          { key: 'match', header: t('thMatch'), value: (m: PartnerMatchRow) => m.title },
          { key: 'pitch', header: t('thPitch'), value: (m: PartnerMatchRow) => m.pitch_name ?? '' },
          { key: 'venue', header: t('thVenue'), value: (m: PartnerMatchRow) => m.venue_name ?? '' },
          {
            key: 'host',
            header: t('host'),
            value: (m: PartnerMatchRow) => m.host_name ?? '',
          },
          { key: 'status', header: t('thStatus'), value: (m: PartnerMatchRow) => m.status },
          {
            key: 'time',
            header: t('thTime'),
            value: (m: PartnerMatchRow) => csvDate(m.scheduled_at),
          },
          {
            key: 'players',
            header: t('thPlayers'),
            value: (m: PartnerMatchRow) => `${m.spots_filled}/${m.max_players}`,
          },
          {
            key: 'noShows',
            header: t('thNoShows'),
            value: (m: PartnerMatchRow) => String(m.no_show_count ?? 0),
          },
          { key: 'id', header: tr('hq.thId') },
        ],
        rows: allRows,
        filePrefix: 'koralink-partner-matches',
        timestamp: new Date(),
      }),
    });
    if (exported !== null) trackEvent('admin_csv_export', { page: 'partner.matches', rows: exported });
  }

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<LiveBadge live={live} stale={stale} />} />

      <div className="space-y-6 p-8">
        <div className="flex flex-wrap items-center gap-3">
          <select
            aria-label={t('scopeToday')}
            value={scope}
            onChange={(e) => setScope(e.target.value as 'today' | 'upcoming')}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
          >
            <option value="today">{t('scopeToday')}</option>
            <option value="upcoming">{t('scopeUpcoming')}</option>
          </select>
          <select
            aria-label={t('filterAll')}
            value={status}
            onChange={(e) => setStatus(e.target.value)}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
          >
            <option value="">{t('filterAll')}</option>
            {STATUS_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
          {/* P2-30: venue / pitch narrowing. */}
          <select
            aria-label={t('filterAllVenues')}
            value={venueId}
            onChange={(e) => {
              setVenueId(e.target.value);
              setPitchId('');
            }}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
          >
            <option value="">{t('filterAllVenues')}</option>
            {(venues ?? []).map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          <select
            aria-label={t('filterAllPitches')}
            value={pitchId}
            onChange={(e) => setPitchId(e.target.value)}
            className="rounded-lg border border-gray-300 bg-white px-3 py-2 text-sm text-gray-900"
          >
            <option value="">{t('filterAllPitches')}</option>
            {venuePitches.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
          <SortSelect
            value={sort}
            options={[
              { value: '', label: tl('sortNewest') },
              { value: 'scheduled_at:asc', label: tl('sortOldest') },
            ]}
            onChange={(v) => {
              setSort(v);
              setPage(1);
              if (v) {
                const [field, dir] = v.split(':');
                trackEvent('admin_list_sort', { page: 'partner.matches', sortBy: field, dir });
              }
            }}
          />
          {!loading && !error && (
            <span className="text-xs text-gray-500" dir="ltr">
              {t('showing', { count: data?.matches.length ?? 0, total })}
            </span>
          )}

          <button
            type="button"
            onClick={onExport}
            disabled={exportDisabled}
            aria-label={tr('common.exportCsv')}
            className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {t('exportCsvButton')}
          </button>
        </div>

        {/* shared always-mounted live-region pair (success polite /
           error assertive) — markup lives beside the hook */}
        <ExportFeedbackNote feedback={exportFeedback} />

        {loading ? (
          <LoadingState message={t('loading')} />
        ) : error ? (
          <LoadError error={error} onRetry={reload} className="my-10" />
        ) : (
          <>
            <DataTable
              columns={
                [
                  {
                    key: 'match',
                    header: t('thMatch'),
                    role: 'identity',
                    render: (m: PartnerMatchRow) => (
                      <Link
                        href={`/partner/matches/${m.id}`}
                        onClick={(e) => e.stopPropagation()}
                        className="font-medium text-gray-900 hover:underline"
                      >
                        {m.title}
                      </Link>
                    ),
                  },
                  {
                    key: 'players',
                    header: t('thPlayers'),
                    role: 'value',
                    align: 'end',
                    tabular: true,
                    cardLabel: t('thPlayers'),
                    render: (m: PartnerMatchRow) => (
                      <span dir="ltr">
                        {m.spots_filled}/{m.max_players}
                      </span>
                    ),
                  },
                  {
                    key: 'status',
                    header: t('thStatus'),
                    role: 'meta',
                    render: (m: PartnerMatchRow) => <StatusBadge status={m.status} />,
                  },
                  {
                    key: 'time',
                    header: t('thTime'),
                    role: 'meta',
                    cardLabel: t('thTime'),
                    render: (m: PartnerMatchRow) => (
                      <span dir="ltr">{formatDate(m.scheduled_at)}</span>
                    ),
                  },
                  {
                    key: 'noShows',
                    header: t('thNoShows'),
                    role: 'detail',
                    tabular: true,
                    render: (m: PartnerMatchRow) =>
                      m.no_show_count > 0 ? (
                        <span className="rounded bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                          {m.no_show_count}
                        </span>
                      ) : (
                        <span className="text-gray-400">0</span>
                      ),
                  },
                  {
                    key: 'pitch',
                    header: t('thPitch'),
                    role: 'detail',
                    render: (m: PartnerMatchRow) => m.pitch_name ?? '—',
                  },
                  {
                    key: 'venue',
                    header: t('thVenue'),
                    role: 'detail',
                    render: (m: PartnerMatchRow) => m.venue_name ?? '—',
                  },
                ] satisfies ColumnDef<PartnerMatchRow>[]
              }
              rows={data?.matches ?? []}
              rowKey={(m) => m.id}
              onRowClick={(m) => router.push(`/partner/matches/${m.id}`)}
              empty={<EmptyState message={t('empty')} className="py-4" />}
            />

            {/* P2-30: server-side pager (page size 20). */}
            {totalPages > 1 && (
              <div className="flex items-center justify-end gap-3 pt-2">
                <button
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                  disabled={page <= 1}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 disabled:opacity-40"
                >
                  {t('prevPage')}
                </button>
                <span className="text-xs text-gray-500" dir="ltr">
                  {t('pageOf', { page, total: totalPages })}
                </span>
                <button
                  onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                  disabled={page >= totalPages}
                  className="rounded-lg border border-gray-300 bg-white px-3 py-1.5 text-sm text-gray-700 disabled:opacity-40"
                >
                  {t('nextPage')}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
