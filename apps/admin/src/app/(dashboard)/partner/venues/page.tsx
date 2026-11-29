'use client';

import { useEffect, useState } from 'react';
import { Download, Loader2, MapPin, Pencil, Plus } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import EmptyState from '@/components/EmptyState';
import type { PartnerVenueRow } from '@/lib/types';
import type { Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import VenueFormDrawer from '@/components/VenueFormDrawer';
import LoadingState from '@/components/LoadingState';
import { buildCsvExport } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';
import * as Sentry from '@sentry/nextjs';

export default function PartnerVenuesPage() {
  const t = useTranslations('partner.venues');
  const tc = useTranslations('common');
  const tr = useTranslations();
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canCreateVenue = can(role, 'venue.create');
  const { data, loading, error, reload } = useLiveAdminData<PartnerVenueRow[]>('/partner/venues', ['venues']);
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PartnerVenueRow | null>(null);

  // Whole-set CSV export (run #243): GET /partner/venues returns the partner's
  // full venue list in one response (no server paging), so the export is the
  // response itself — the same shape partner/earnings exports via runPrebuilt.
  const exportFeedback = useExportFeedback();
  const venueRows = data ?? [];
  const exportDisabled = loading || !!error || venueRows.length === 0 || exportFeedback.exporting;

  function onExport() {
    const rowCount = venueRows.length;
    try {
      exportFeedback.runPrebuilt(
        buildCsvExport({
          columns: [
            { key: 'name', header: t('phName'), value: (v: PartnerVenueRow) => v.name },
            { key: 'city', header: tr('hq.thCity'), value: (v: PartnerVenueRow) => v.city },
            { key: 'address', header: t('phAddressShort'), value: (v: PartnerVenueRow) => v.address },
            {
              key: 'pitches',
              header: tr('hq.thPitches'),
              value: (v: PartnerVenueRow) => String(v.pitch_count ?? 0),
            },
            {
              key: 'openHour',
              header: t('openHour'),
              value: (v: PartnerVenueRow) => (v.open_hour !== undefined ? String(v.open_hour) : ''),
            },
            {
              key: 'closeHour',
              header: t('closeHour'),
              value: (v: PartnerVenueRow) => (v.close_hour !== undefined ? String(v.close_hour) : ''),
            },
            {
              key: 'approved',
              header: tr('status.approved'),
              value: (v: PartnerVenueRow) => (v.is_approved ? tr('hq.exportYes') : tr('hq.exportNo')),
            },
            { key: 'id', header: tr('hq.thId') },
          ],
          rows: venueRows,
          filePrefix: 'koralink-partner-venues',
          timestamp: new Date(),
        }),
        rowCount,
      );
      trackEvent('admin_csv_export', { page: 'partner.venues', rows: rowCount });
    } catch (e) {
      // Formatter throws land in the same failure envelope as runPrebuilt's
      // internal catch (partner/earnings precedent).
      Sentry.captureException(e, { tags: { area: 'admin-csv-export' } });
      trackEvent('admin_csv_export_error', { page: 'partner.venues' });
      exportFeedback.reportError();
    }
  }

  return (
    <div>
      <PageHeader
        title={t('titleMine')}
        subtitle={t('subtitleMine')}
        actions={
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onExport}
              disabled={exportDisabled}
              aria-label={tc('exportCsv')}
              className="inline-flex items-center gap-1.5 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Download className="h-4 w-4" /> {t('exportCsvButton')}
            </button>
            {canCreateVenue && (
            <button
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
            >
              <Plus className="h-4 w-4" /> {t('addVenue')}
            </button>
            )}
          </div>
        }
      />

      <ExportFeedbackNote feedback={exportFeedback} />

      <div className="space-y-6 p-8">
        {/* Create drawer */}
        <VenueFormDrawer open={creating} venue={null} onClose={() => setCreating(false)} onSaved={reload} />

        {/* Edit drawer */}
        <VenueFormDrawer open={!!editing} venue={editing} onClose={() => setEditing(null)} onSaved={reload} />

        {loading ? (
          <LoadingState message={t('loading')} />
        ) : error ? (
          <LoadError error={error} onRetry={reload} className="my-10" />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {(data ?? []).map((v) => (
              <div key={v.id} className="flex flex-col rounded-xl border border-gray-200 bg-white p-5">
                <div className="flex items-start justify-between gap-2">
                  <div className="flex items-start gap-3">
                    <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-lg bg-brand-50">
                      <MapPin className="h-5 w-5 text-brand-600" />
                    </div>
                    <div>
                      <div className="font-semibold text-gray-900">{v.name}</div>
                      <div className="text-xs text-gray-500">{v.city} · {v.address}</div>
                    </div>
                  </div>
                  <div className="flex flex-col items-end gap-1">
                    <StatusBadge status={v.is_approved ? 'approved' : 'pending'} />
                    {v.is_koralink_partner && (
                      <span className="rounded bg-brand-50 px-1.5 py-0.5 text-[10px] font-semibold text-brand-700">{t('partnerBadge')}</span>
                    )}
                  </div>
                </div>

                {Array.isArray(v.amenities) && (v.amenities as string[]).length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {(v.amenities as string[]).map((a) => (
                      <span key={a} className="rounded-full bg-gray-100 px-2 py-0.5 text-[11px] text-gray-600">{a}</span>
                    ))}
                  </div>
                )}

                <div className="mt-auto flex items-center justify-between pt-4">
                  <span className="text-xs text-gray-500">
                    {t('pitchCount', { count: v.pitch_count ?? 0 })}
                    {v.open_hour !== undefined && v.close_hour !== undefined && (
                      <> · {t('hoursSummary', { open: v.open_hour, close: v.close_hour })}</>
                    )}
                  </span>
                  <button
                    onClick={() => setEditing(editing?.id === v.id ? null : v)}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-gray-900 px-3 py-1.5 text-xs font-medium text-white hover:bg-gray-700"
                  >
                    <Pencil className="h-3.5 w-3.5" /> {tc('edit')}
                  </button>
                </div>
              </div>
            ))}
            {!data?.length && <EmptyState message={t('empty')} className="py-4" />}
          </div>
        )}
      </div>
    </div>
  );
}
