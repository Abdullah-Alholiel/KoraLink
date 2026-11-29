'use client';

import { useEffect, useState } from 'react';
import { Loader2, Pencil, Plus, Trash2, Zap } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLiveAdminData } from '@/lib/use-live-data';
import { useOnline } from '@/lib/use-online';
import LoadError from '@/components/LoadError';
import EmptyState from '@/components/EmptyState';
import { api, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import { pitchActionFailure, type PitchActionFailure } from '@/lib/blackout';
import type { PartnerPitch, PartnerSlot, PartnerVenueRow } from '@/lib/types';
import { formatMoney } from '@/lib/utils';
import { weekEnd, weekStart } from '@/lib/week';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import PitchFormDrawer, { type PitchFormResult } from '@/components/PitchFormDrawer';
import ScheduleDrawer from '@/components/ScheduleDrawer';
import ConfirmDialog from '@/components/ConfirmDialog';
import LoadingState from '@/components/LoadingState';
import { Download } from 'lucide-react';
import { buildCsvExport, csvAmount } from '@/lib/csv-export';
import { useExportFeedback, ExportFeedbackNote } from '@/lib/use-export-feedback';
import { trackEvent } from '@/providers/ObservabilityProvider';
import * as Sentry from '@sentry/nextjs';

/** Enriched slot bundle fetched per pitch when its schedule drawer opens. */
interface SlotsResponse {
  slots: PartnerSlot[];
}

export default function MyPitchesPage() {
  const t = useTranslations('partner.pitches');
  const tc = useTranslations('common');
  const tr = useTranslations();
  // P2-412: offline guard for pitch create/edit/delete/availability submits.
  const online = useOnline();
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canCreatePitch = can(role, 'pitch.create');
  const canEditPitch = can(role, 'pitch.edit');
  const { data, loading, error, reload } = useLiveAdminData<PartnerPitch[]>('/partner/pitches', ['venues']);
  const venues = useLiveAdminData<PartnerVenueRow[]>('/partner/venues', ['venues']);

  const [busyId, setBusyId] = useState<string | null>(null);
  // P2-323: localized action-failure bucket (toggle/delete) — what/why/what-next.
  const [actionFailure, setActionFailure] = useState<{ kind: PitchActionFailure; name: string; action: 'toggle' | 'delete' } | null>(null);
  // r6: attempt counter in the remount key — two IDENTICAL failures in a row
  // (same pitch, same kind) must still re-announce (role=alert pattern).
  const [failureSeq, setFailureSeq] = useState(0);
  const recordFailure = (f: { kind: PitchActionFailure; name: string; action: 'toggle' | 'delete' }) => {
    setFailureSeq((s) => s + 1);
    setActionFailure(f);
  };
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<PartnerPitch | null>(null);
  // P2-124 (run #86): resolved once per mount + re-synced whenever the schedule
  // drawer opens — synchronously in openSchedule (PR-Agent MINOR on #51: the
  // effect variant still fired the first fetch with the stale range). The
  // deep-link effect below routes through openSchedule too.
  const [weekFrom, setWeekFrom] = useState(() => weekStart());
  const [weekTo, setWeekTo] = useState(() => weekEnd());
  const [schedulePitchId, setSchedulePitchId] = useState<string | null>(null);
  function openSchedule(id: string) {
    setWeekFrom(weekStart());
    setWeekTo(weekEnd());
    setSchedulePitchId(id);
  }
  const [deleting, setDeleting] = useState<PartnerPitch | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  // Deep-link support: /partner/pitches?schedule=<pitchId> opens the drawer.
  useEffect(() => {
    const q = new URLSearchParams(window.location.search);
    const id = q.get('schedule');
    if (id) openSchedule(id);
  }, []);

  const scheduleState = useLiveAdminData<SlotsResponse>(
    schedulePitchId ? `/partner/pitches/${schedulePitchId}/slots?from=${weekFrom}&to=${weekTo}` : '/partner/pitches',
    [],
    { pollMs: 60_000 },
  );
  // Only fetch when a schedule drawer is open.
  const schedule = schedulePitchId ? scheduleState : { ...scheduleState, data: undefined, loading: false };

  const schedulePitch = (data ?? []).find((p) => p.id === schedulePitchId) ?? null;

  async function toggleActive(p: PartnerPitch) {
    setBusyId(p.id);
    // P2-323: catch the failure — never an unhandled rejection; surface a
    // localized bucket (raw backend text is never shown).
    setActionFailure(null);
    try {
      await api.patch(`/partner/pitches/${p.id}`, { is_active: !p.is_active });
      reload();
      setActionFailure(null); // r5: success clears any stale alert (parity with create/save)
    } catch (err) {
      recordFailure({ kind: pitchActionFailure(err), name: p.name, action: 'toggle' });
    } finally {
      setBusyId(null);
    }
  }

  async function createPitch(values: PitchFormResult) {
    setFormError(null);
    try {
      await api.post('/partner/pitches', values);
      reload();
      setActionFailure(null); // P2-323 r2: success clears any stale alert
    } catch (err) {
      // P2-323: same de-raw rule as toggle/delete — localized bucket, the
      // drawer stays open via the rethrow.
      const kind = pitchActionFailure(err);
      setFormError(
        kind === 'validation' ? t('createFailedValidation')
          : kind === 'auth' ? t('createFailedAuth')
            : kind === 'access' ? t('createFailedAccess')
              : kind === 'server' ? t('createFailedServer')
                : t('createFailedNetwork'),
      );
      throw err; // keep the drawer open so the partner sees the error
    }
  }

  async function savePitch(pitchId: string, values: PitchFormResult) {
    // P2-323 (verified, not drive-by wrapped): PitchFormDrawer's own submit
    // catch buckets the failure into its localized saveError and keeps the
    // drawer open (PitchFormDrawer.tsx submit → catch → setSaveError) —
    // a try/catch here would be a useless rethrow. Nothing to add.
    await api.patch(`/partner/pitches/${pitchId}`, {
      name: values.name,
      size: values.size,
      surface_type: values.surface_type,
      environment: values.environment,
      hourly_rate: values.hourly_rate,
    });
    reload();
    setActionFailure(null); // P2-323 r2: success clears any stale alert
  }

  async function deletePitch(p: PartnerPitch) {
    setBusyId(p.id);
    // P2-323: window.alert(raw e.message) → localized role=alert bucket.
    setActionFailure(null);
    try {
      await api.delete(`/partner/pitches/${p.id}`);
      if (schedulePitchId === p.id) setSchedulePitchId(null);
      reload();
      setActionFailure(null); // r5: success clears any stale alert (parity with create/save)
    } catch (err) {
      recordFailure({ kind: pitchActionFailure(err), name: p.name, action: 'delete' });
    } finally {
      setBusyId(null);
    }
  }

  // Whole-set CSV export (run #243): GET /partner/pitches returns the partner's
  // full pitch list in one response (no server paging) — same shape as
  // partner/venues (runPrebuilt precedent from partner/earnings).
  const exportFeedback = useExportFeedback();
  const pitchRows = data ?? [];
  const exportDisabled = loading || !!error || pitchRows.length === 0 || exportFeedback.exporting;

  function onExport() {
    const rowCount = pitchRows.length;
    try {
      exportFeedback.runPrebuilt(
        buildCsvExport({
          columns: [
            { key: 'name', header: t('phPitchName'), value: (p: PartnerPitch) => p.name },
            {
              key: 'venue',
              header: tr('hq.thVenue'),
              value: (p: PartnerPitch) => p.venue_name ?? '',
            },
            { key: 'size', header: t('size'), value: (p: PartnerPitch) => p.size },
            { key: 'surface', header: t('surface'), value: (p: PartnerPitch) => p.surface_type },
            {
              key: 'environment',
              header: t('environment'),
              value: (p: PartnerPitch) => p.environment,
            },
            {
              key: 'rate',
              header: t('hourlyRate'),
              value: (p: PartnerPitch) => csvAmount(p.hourly_rate),
            },
            {
              key: 'active',
              header: tr('status.approved'),
              value: (p: PartnerPitch) => (p.is_active ? tr('hq.exportYes') : tr('hq.exportNo')),
            },
            { key: 'id', header: tr('hq.thId') },
          ],
          rows: pitchRows,
          filePrefix: 'koralink-partner-pitches',
          timestamp: new Date(),
        }),
        rowCount,
      );
      trackEvent('admin_csv_export', { page: 'partner.pitches', rows: rowCount });
    } catch (e) {
      // Formatter throws land in the same failure envelope as runPrebuilt's
      // internal catch (partner/earnings precedent).
      Sentry.captureException(e, { tags: { area: 'admin-csv-export' } });
      trackEvent('admin_csv_export_error', { page: 'partner.pitches' });
      exportFeedback.reportError();
    }
  }

  return (
    <div>
      <PageHeader
        title={t('title')}
        subtitle={t('subtitle')}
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
            {canCreatePitch && (
            <button
              onClick={() => setCreating(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
            >
              <Plus className="h-4 w-4" /> {t('addNewPitch')}
            </button>
            )}
          </div>
        }
      />

      <ExportFeedbackNote feedback={exportFeedback} />

      <div className="space-y-6 p-8">
        {/* Create drawer */}
        <PitchFormDrawer
          open={creating}
          pitch={null}
          venues={(venues.data ?? []).map((v) => ({ id: v.id, name: v.name, city: v.city }))}
          showVenueSelect
          onClose={() => {
            setCreating(false);
            setFormError(null);
          }}
          onSubmit={createPitch}
        />
        {formError && creating && <p className="text-sm text-brand-red">{formError}</p>}

        {/* P2-323: toggle/delete failure alert — key remounts the node so
            screen readers re-announce on each failure (role=alert, the
            settlements P2-267 pattern). Hidden, never unmounted, when clear. */}
        <p
          role="alert"
          key={actionFailure ? `${failureSeq}-${actionFailure.kind}-${actionFailure.name}` : 'clear'}
          className="mx-8 mt-2 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700"
          style={{ display: actionFailure ? undefined : 'none' }}
        >
          {actionFailure
            ? actionFailure.action === 'delete'
              ? actionFailure.kind === 'validation'
                ? t('deleteFailedValidation', { name: actionFailure.name })
                : actionFailure.kind === 'auth'
                  ? t('deleteFailedAuth', { name: actionFailure.name })
                  : actionFailure.kind === 'access'
                    ? t('deleteFailedAccess', { name: actionFailure.name })
                    : actionFailure.kind === 'server'
                      ? t('deleteFailedServer', { name: actionFailure.name })
                      : t('deleteFailedNetwork', { name: actionFailure.name })
              : actionFailure.kind === 'validation'
                ? t('actionFailedValidation', { name: actionFailure.name })
                : actionFailure.kind === 'auth'
                  ? t('actionFailedAuth', { name: actionFailure.name })
                  : actionFailure.kind === 'access'
                    ? t('actionFailedAccess', { name: actionFailure.name })
                    : actionFailure.kind === 'server'
                      ? t('actionFailedServer', { name: actionFailure.name })
                      : t('actionFailedNetwork', { name: actionFailure.name })
            : ''}
        </p>

        {/* Edit drawer */}
        <PitchFormDrawer
          open={!!editing}
          pitch={editing}
          venues={(venues.data ?? []).map((v) => ({ id: v.id, name: v.name, city: v.city }))}
          onClose={() => setEditing(null)}
          onSubmit={async (values) => {
            if (!editing) return;
            await savePitch(editing.id, values);
          }}
        />

        {/* Schedule slide-over */}
        <ScheduleDrawer
          open={!!schedulePitch}
          onClose={() => setSchedulePitchId(null)}
          pitchId={schedulePitch?.id ?? ''}
          pitchName={`${schedulePitch?.name ?? ''} · ${schedulePitch?.venue_name ?? ''}`}
          slots={schedule.data?.slots ?? []}
          loading={schedule.loading}
          onChanged={scheduleState.reload}
        />

        {/* Pitch cards */}
        {loading ? (
          <LoadingState message={t('loading')} />
        ) : error ? (
          <LoadError error={error} onRetry={reload} className="my-10" />
        ) : (
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {(data ?? []).map((p) => {
              const busy = busyId === p.id;
              return (
                <div key={p.id} className="flex flex-col rounded-xl border border-gray-200 bg-white p-5">
                  <div className="flex items-start justify-between">
                    <div>
                      <div className="font-semibold text-gray-900">{p.name}</div>
                      <div className="text-xs text-gray-500">{p.venue_name ?? '—'}</div>
                    </div>
                    <StatusBadge status={p.is_active ? 'active' : 'inactive'} />
                  </div>

                  <dl className="mt-4 grid grid-cols-2 gap-3 text-sm">
                    <div>
                      <dt className="text-xs text-gray-500">{t('size')}</dt>
                      <dd className="text-gray-900" dir="ltr">{p.size}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">{t('surface')}</dt>
                      <dd className="text-gray-900">{p.surface_type === 'Artificial' ? t('surfaceArtificial') : p.surface_type === 'Grass' ? t('surfaceGrass') : p.surface_type}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">{t('environment')}</dt>
                      <dd className="text-gray-900">{p.environment === 'Outdoor' ? t('envOutdoor') : p.environment === 'Indoor' ? t('envIndoor') : p.environment}</dd>
                    </div>
                    <div>
                      <dt className="text-xs text-gray-500">{t('hourlyRate')}</dt>
                      <dd className="text-gray-900">{formatMoney(p.hourly_rate)}</dd>
                    </div>
                  </dl>

                  <div className="mt-auto space-y-2 pt-4">
                    <button
                      onClick={() => openSchedule(p.id)}
                      className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700"
                    >
                      <Zap className="h-4 w-4" /> {t('manageSchedule')}
                    </button>
                    <div className="flex gap-2">
                      {canEditPitch && (
                      <>
                      <button
                        onClick={() => toggleActive(p)}
                        disabled={busy || !online}
                        title={!online ? tc('offlineActionTitle') : undefined}
                        aria-disabled={!online}
                        className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-xs font-medium text-gray-700 hover:bg-gray-50 disabled:cursor-not-allowed disabled:opacity-50"
                      >
                        {busy ? <Loader2 className="mx-auto h-4 w-4 animate-spin" /> : p.is_active ? t('setUnavailable') : t('setAvailable')}
                      </button>
                      <button
                        onClick={() => setEditing(editing?.id === p.id ? null : p)}
                        className="flex-1 rounded-lg bg-gray-900 px-3 py-2 text-xs font-medium text-white hover:bg-gray-700"
                      >
                        <span className="inline-flex items-center justify-center gap-1.5">
                          <Pencil className="h-3.5 w-3.5" /> {tc('edit')}
                        </span>
                      </button>
                      </>
                      )}
                      {canEditPitch && (
                      <button
                        onClick={() => setDeleting(p)}
                        disabled={busy}
                        className="rounded-lg border border-red-200 px-2.5 py-2 text-brand-red hover:bg-red-50 disabled:opacity-50"
                        aria-label={t('deletePitchAria')}
                      >
                        {busy ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                      </button>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
            {!data?.length && <EmptyState message={t('empty')} className="py-4" />}
          </div>
        )}
      </div>

      <ConfirmDialog
        open={!!deleting}
        title={t('deleteConfirm', { name: deleting?.name ?? '' })}
        confirmLabel={tc('delete')}
        danger
        onConfirm={() => {
          if (deleting) void deletePitch(deleting);
        }}
        onClose={() => setDeleting(null)}
      />
    </div>
  );
}
