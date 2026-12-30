'use client';

import { useEffect, useState } from 'react';
import { Loader2, Save } from 'lucide-react';
import { useTranslations } from 'next-intl';
import LiveBadge from '@/components/LiveBadge';
import { useLiveAdminData } from '@/lib/use-live-data';
import LoadError from '@/components/LoadError';
import { api, apiErrorToMessage, type Role } from '@/lib/api';
import { can, getRole } from '@/lib/rbac';
import type { PartnerVerificationRow } from '@/lib/types';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import LoadingState from '@/components/LoadingState';
import { useOnline } from '@/lib/use-online';

export default function PartnerSettingsPage() {
  const t = useTranslations('partner.settings');
  const tc = useTranslations('common');
  const online = useOnline();
  // P2-522 (Reviewer A run #298): root translator for apiErrorToMessage — the
  // classifier fallback key lives in the `errors` namespace.
  const tr = useTranslations();
  // RBAC (P2-400): resolve the role once on mount (getRole() reads browser
  // storage). null = not permitted, so write buttons never flash.
  const [role, setRole] = useState<Role | null>(null);
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canSubmit = can(role, 'verification.submit');
  const { data, loading, error, reload, live, stale } = useLiveAdminData<PartnerVerificationRow[]>('/partner/verification', ['venues']);
  const [selected, setSelected] = useState<string>('');
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  // P2-522: a failed verification submit previously vanished (bare
  // try/finally — unhandled rejection, spinner reset, zero feedback while the
  // partner believes the paperwork landed). Surfaced via role=alert banner.
  const [saveError, setSaveError] = useState<string | null>(null);
  const [form, setForm] = useState({
    legal_entity_name: '',
    commercial_reg: '',
    tax_id: '',
    iban: '',
    manager_name: '',
    manager_phone: '',
  });

  const selectedRow = (data ?? []).find((r) => r.venue_id === selected) ?? (data ?? [])[0];
  const existing = selectedRow?.verification ?? null;

  function fillFromExisting(row: PartnerVerificationRow | undefined) {
    const v = row?.verification;
    if (v) {
      setForm({
        legal_entity_name: v.legal_entity_name,
        commercial_reg: v.commercial_reg ?? '',
        tax_id: v.tax_id ?? '',
        iban: v.iban ?? '',
        manager_name: v.manager_name ?? '',
        manager_phone: v.manager_phone ?? '',
      });
    } else {
      setForm({ legal_entity_name: '', commercial_reg: '', tax_id: '', iban: '', manager_name: '', manager_phone: '' });
    }
  }

  async function submit() {
    if (!selectedRow) return;
    setSaveError(null);
    setSaving(true);
    setSaved(false);
    try {
      await api.put('/partner/verification', { venue_id: selectedRow.venue_id, ...form });
      setSaved(true);
      reload();
    } catch (e) {
      // P2-522 (Reviewer A run #298, P2-451 class): classified copy, never a
      // silent rejection — errors.failed states no changes were saved.
      setSaveError(apiErrorToMessage(e, tr, 'errors.failed'));
    } finally {
      setSaving(false);
    }
  }

  return (
    <div>
      <PageHeader title={t('title')} subtitle={t('subtitle')} actions={<LiveBadge live={live} stale={stale} />} />

      <div className="max-w-2xl p-8">
        {loading ? (
          <LoadingState message={t('loading')} />
        ) : error ? (
          <LoadError error={error} onRetry={reload} className="my-10" />
        ) : !data?.length ? (
          <div className="text-sm text-gray-400">{t('noVenues')}</div>
        ) : (
          <div className="space-y-5">
            {saved && <p className="rounded-lg bg-green-50 px-3 py-2 text-sm text-green-700">{t('submitted')}</p>}
            {saveError && (
              <p role="alert" className="rounded-lg bg-red-50 px-3 py-2 text-sm text-red-700">
                {saveError}
              </p>
            )}

            <div>
              <label htmlFor="partner-settings-venue" className="mb-1 block text-sm font-medium text-gray-700">{t('venueLabel')}</label>
              <select
                id="partner-settings-venue"
                value={selectedRow?.venue_id ?? ''}
                onChange={(e) => {
                  // P2-522 r3 (PR-Agent MINOR): switching venues must clear the
                  // previous venue's failure banner — same stale-alert class
                  // fixed on the matches page (onRowClick).
                  setSaveError(null);
                  setSelected(e.target.value);
                  fillFromExisting(data.find((r) => r.venue_id === e.target.value));
                }}
                className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
              >
                {data.map((r) => (
                  <option key={r.venue_id} value={r.venue_id}>
                    {r.venue_name ?? r.venue_id}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex items-center gap-2 text-sm">
              <span className="text-gray-500">{t('verificationStatus')}</span>
              <StatusBadge status={existing?.status ?? 'pending'} />
            </div>

            <div className="space-y-3 rounded-xl border border-gray-200 bg-white p-4">
              <div>
                <label className="mb-1 block text-sm font-medium text-gray-700">{t('legalEntityName')}</label>
                <input
                  value={form.legal_entity_name}
                  onChange={(e) => setForm((f) => ({ ...f, legal_entity_name: e.target.value }))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  placeholder={t('phLegalEntity')}
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">{t('commercialReg')}</label>
                  <input
                    value={form.commercial_reg}
                    onChange={(e) => setForm((f) => ({ ...f, commercial_reg: e.target.value }))}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">{t('taxId')}</label>
                  <input
                    value={form.tax_id}
                    onChange={(e) => setForm((f) => ({ ...f, tax_id: e.target.value }))}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">{t('iban')}</label>
                  <input
                    value={form.iban}
                    onChange={(e) => setForm((f) => ({ ...f, iban: e.target.value }))}
                    dir="ltr"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-sm font-medium text-gray-700">{t('managerName')}</label>
                  <input
                    value={form.manager_name}
                    onChange={(e) => setForm((f) => ({ ...f, manager_name: e.target.value }))}
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                  />
                </div>
                <div className="col-span-2">
                  <label className="mb-1 block text-sm font-medium text-gray-700">{t('managerPhone')}</label>
                  <input
                    value={form.manager_phone}
                    onChange={(e) => setForm((f) => ({ ...f, manager_phone: e.target.value }))}
                    dir="ltr"
                    className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm"
                    placeholder="+9665xxxxxxxx"
                  />
                </div>
              </div>
              {canSubmit && (
              <button
                onClick={submit}
                disabled={saving || !form.legal_entity_name || !online}
                title={!online ? tc('offlineActionTitle') : undefined}
                aria-disabled={!online}
                className="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:opacity-50"
              >
                {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
                {t('submitVerification')}
              </button>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
