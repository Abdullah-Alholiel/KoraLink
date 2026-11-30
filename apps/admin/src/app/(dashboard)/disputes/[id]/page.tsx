'use client';

import { useEffect, useState } from 'react';
import { useParams, useRouter } from 'next/navigation';
import { ArrowLeft, CheckCircle2, Loader2, Pencil, RotateCcw, XCircle } from 'lucide-react';
import { useTranslations } from 'next-intl';
import { useLiveAdminData } from '@/lib/use-live-data';
import { isStaleEditError } from '@/lib/edit-stale';
import { useOnline } from '@/lib/use-online';
import LoadError from '@/components/LoadError';
import { api, type Role } from '@/lib/api';
import { disputeActionFailure } from '@/lib/dispute-errors';
import { can, getRole } from '@/lib/rbac';
import { formatDate } from '@/lib/utils';
import PageHeader from '@/components/PageHeader';
import StatusBadge from '@/components/StatusBadge';
import ConfirmDialog from '@/components/ConfirmDialog';
import LoadingState from '@/components/LoadingState';

interface DisputeDetail {
  id: string;
  type: string;
  status: string;
  decision: string | null;
  internal_note: string | null;
  policy_ref: string | null;
  sla_escalated: boolean;
  version: number;
  evidence: { action?: string; reason?: string; by?: string; at?: string; paths?: string[] }[] | unknown;
  created_at: string;
  reporter: { full_name: string | null; phone: string | null } | null;
  respondent: { full_name: string | null; phone: string | null } | null;
  match: { title: string | null; status: string | null; scheduled_at: string | null } | null;
  messages: { id: string; content: string; created_at: string; author: { full_name: string | null } }[];
}

type EvidenceEntry = { action?: string; reason?: string; at?: string; paths?: string[] };

/** Run #244: only managed dispute-attachment paths are rendered as images (never arbitrary URLs). */
const DISPUTE_PATH_RE = /^\/media\/disputes\/[0-9a-f-]{36}\/[A-Za-z0-9_-]{1,128}\.(jpg|png|webp)$/i;

/** Where the API serves dispute attachments from (auth-gated media route). */
const API_ORIGIN = (process.env.NEXT_PUBLIC_API_URL ?? 'http://localhost:3001/api/v1')
  .replace(/\/+$/, '')
  .replace(/\/api\/v1$/, '');

function parseEvidence(evidence: unknown): EvidenceEntry[] {
  if (!Array.isArray(evidence)) return [];
  return (evidence as EvidenceEntry[]).map((e) => ({
    ...e,
    paths: Array.isArray(e?.paths)
      ? e.paths.filter((p): p is string => typeof p === 'string' && DISPUTE_PATH_RE.test(p))
      : undefined,
  }));
}

const CLOSED = new Set(['resolved', 'rejected']);

// Dispute action ApiError→bucket mapping (code-first, P2-383) lives in
// lib/dispute-errors.ts so it is unit-testable (page files can't export it).

export default function DisputeDetailPage() {
  const t = useTranslations('adminDisputes');
  const tc = useTranslations('common');
  const tHq = useTranslations('hq');
  const params = useParams<{ id: string }>();
  const router = useRouter();
  // React 19 types: useParams() is nullable — defensive read (2d715a1 pattern).
  const id = params?.id ?? '';

  const { data, loading, error, reload } = useLiveAdminData<DisputeDetail>(`/admin/disputes/${id}`, ['disputes']);

  // RBAC (P2-106): getRole() reads browser storage, so resolve it once on
  // mount (layout.tsx pattern). null (SSR / pre-mount) = not permitted, so
  // privileged actions never flash and server/client markup never diverges.
  const [role, setRole] = useState<Role | null>(null);
  // P2-412: offline guard for resolve/reopen/saveEdit submits.
  const online = useOnline();
  useEffect(() => {
    setRole(getRole());
  }, []);
  const canResolve = can(role, 'dispute.resolve');
  const canReopen = can(role, 'dispute.reopen');

  const [outcome, setOutcome] = useState<'resolved' | 'rejected'>('resolved');
  const [decision, setDecision] = useState('');
  const [internalNote, setInternalNote] = useState('');
  // P1-29 (run #173): optional wallet refund credited on resolve (SAR).
  const [refundAmount, setRefundAmount] = useState('');
  // P2-273 (run #174): inline gate — a non-empty but unparseable/≤0 refund
  // entry blocks submit instead of being silently dropped (Reviewer A MINOR 2:
  // the admin must never believe a refund was issued when it was not).
  const [refundInvalid, setRefundInvalid] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [saveSeq, setSaveSeq] = useState(0);

  // ── Admin reply on the dispute thread (P2-2, run #24) ──
  const [reply, setReply] = useState('');
  const [replySending, setReplySending] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);
  const [replySeq, setReplySeq] = useState(0);

  function failureCopy(err: unknown): string {
    const failure = disputeActionFailure(err);
    return failure === 'auth' ? t('disputeFailedAuth')
      : failure === 'access' ? t('disputeFailedAccess')
        : failure === 'conflict' ? t('disputeFailedConflict')
          : failure === 'invalid' ? t('disputeFailedInvalid')
            : failure === 'server' ? t('disputeFailedServer')
              : t('disputeFailedNetwork');
  }

  async function sendReply() {
    const content = reply.trim();
    if (!content || replySending) return;
    setReplySending(true);
    setReplyError(null);
    try {
      await api.post(`/admin/disputes/${id}/messages`, { content });
      reload();
      setReply('');
    } catch (e) {
      setReplyError(failureCopy(e));
      setReplySeq((s) => s + 1);
    } finally {
      setReplySending(false);
    }
  }

  // Edit-outcome mode (available in ANY status — post-decision corrections).
  const [editing, setEditing] = useState(false);
  const [editDecision, setEditDecision] = useState('');
  const [editNote, setEditNote] = useState('');
  const [confirmReopen, setConfirmReopen] = useState(false);

  async function resolve() {
    setSaving(true);
    setSaveError(null);
    // P2-273: validate BEFORE any request — mirror the server DTO rules exactly
    // (min 0.01, max 999999, ≤2dp — PR-Agent r1 #192) so EVERY invalid entry
    // gets the localized inline error instead of an untranslated English 400
    // via saveError. PR-Agent r2 #192: the input is type="text" +
    // inputMode="decimal" (a type="number" field reports sanitized '' for
    // comma decimals / Arabic-Indic digits, which would bypass this gate and
    // silently drop the refund intent again) — so the RAW text always arrives
    // here. PR-Agent r3 #192: Arabic-Indic digits (٣٧٫٥٠) are NORMALIZED to
    // ASCII before validating AND the same normalized value feeds the payload —
    // the console is EN+AR first-class and inputMode=decimal surfaces native
    // digits on Arabic keyboards.
    const normalizedRefund = refundAmount
      .trim()
      .replace(/[\u0660-\u0669]/g, (d) => String(d.charCodeAt(0) - 0x0660))
      .replace(/[\u06f0-\u06f9]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
      .replace(/\u066b/g, '.');
    if (outcome === 'resolved' && normalizedRefund !== '') {
      const valid = /^\d{1,6}(\.\d{1,2})?$/.test(normalizedRefund);
      const refundSar = parseFloat(normalizedRefund);
      if (!valid || !Number.isFinite(refundSar) || refundSar < 0.01 || refundSar > 999999) {
        setRefundInvalid(true);
        setSaving(false);
        return;
      }
    }
    setRefundInvalid(false);
    try {
      // P1-29: refund rides the resolve body only when outcome=resolved AND a
      // positive amount is entered (validated above against the normalized
      // value — the API now 400s a refund on a rejected outcome, run-#174
      // contract).
      const refundSar = outcome === 'resolved' ? parseFloat(normalizedRefund) : NaN;
      await api.post(`/admin/disputes/${id}/resolve`, {
        outcome,
        decision,
        internalNote,
        ...(outcome === 'resolved' && Number.isFinite(refundSar) && refundSar > 0
          ? { refundAmountSar: refundSar }
          : {}),
      });
      reload();
      setDecision('');
      setInternalNote('');
      setRefundAmount('');
    } catch (e) {
      setSaveError(failureCopy(e));
      setSaveSeq((s) => s + 1);
    } finally {
      setSaving(false);
    }
  }

  async function reopen() {
    setSaving(true);
    setSaveError(null);
    try {
      await api.post(`/admin/disputes/${id}/reopen`);
      reload();
    } catch (e) {
      setSaveError(failureCopy(e));
      setSaveSeq((s) => s + 1);
    } finally {
      setSaving(false);
      setConfirmReopen(false);
    }
  }

  async function saveEdit() {
    setSaving(true);
    setSaveError(null);
    try {
      await api.patch(`/admin/disputes/${id}`, {
        decision: editDecision,
        internalNote: editNote,
        version: d.version,
      });
      setEditing(false);
      reload();
    } catch (e) {
      setSaveSeq((s) => s + 1);
      if (isStaleEditError(e)) {
        // P2-192: another admin saved while this editor was open. Keep the
        // editor OPEN (the typed draft is not lost), say what happened +
        // what to do next, and refresh the row in the background so the
        // next save carries the fresh version.
        setSaveError(tc('editStale'));
        reload();
      } else {
        setSaveError(failureCopy(e));
      }
    } finally {
      setSaving(false);
    }
  }

  if (loading) {
    return (
      <div>
        <PageHeader title={t('title')} subtitle={t('loading')} />
        <LoadingState message={t('loading')} />
      </div>
    );
  }
  if (error || !data) {
    return (
      <div>
        <PageHeader title={t('title')} />
        <LoadError error={error} onRetry={reload} className="m-8" />
      </div>
    );
  }

  const closed = CLOSED.has(data.status);
  // Narrowed alias for closures (startEdit etc.).
  const d = data;
  const statusLabel =
    d.status === 'resolved' ? t('statusResolved') : d.status === 'rejected' ? t('statusRejected') : d.status.replace(/_/g, ' ');

  const evidence = parseEvidence(d.evidence);

  function evidenceLabel(action?: string): string {
    if (action === 'marked_no_show') return t('noShowMarked');
    if (action === 'appeal') return t('appeal');
    if (action === 'reopened') return t('reopened');
    if (action === 'sla_escalated') return t('slaTimeline');
    if (action === 'attach') return tHq('dispute.attachments');
    return t('evidence');
  }

  function startEdit() {
    setEditDecision(d.decision ?? '');
    setEditNote(d.internal_note ?? '');
    setEditing(true);
  }

  return (
    <div>
      <PageHeader
        title={`${t('title')} #${data.id.slice(0, 8).toUpperCase()}`}
        subtitle={`${data.type.replace(/_/g, ' ')} · ${formatDate(data.created_at)}`}
        actions={
          <button onClick={() => router.push('/disputes')} className="inline-flex items-center gap-1 text-sm text-gray-500 hover:text-gray-700">
            <ArrowLeft className="h-4 w-4 rtl:rotate-180" /> {t('backToList')}
          </button>
        }
      />

      <div className="grid gap-6 p-8 lg:grid-cols-3">
        <div className="space-y-6 lg:col-span-2">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-4 text-sm font-semibold text-gray-900">{t('caseDetails')}</h2>
            <dl className="grid grid-cols-2 gap-4 text-sm">
              <div>
                <dt className="text-xs text-gray-500">{t('reporter')}</dt>
                <dd className="mt-0.5 text-gray-900">{data.reporter?.full_name ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('respondent')}</dt>
                <dd className="mt-0.5 text-gray-900">{data.respondent?.full_name ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('match')}</dt>
                <dd className="mt-0.5 text-gray-900">{data.match?.title ?? '—'}</dd>
              </div>
              <div>
                <dt className="text-xs text-gray-500">{t('status')}</dt>
                <dd className="mt-0.5">
                  <span className="inline-flex items-center gap-1.5">
                    <StatusBadge status={data.status} />
                    {data.sla_escalated ? (
                      <span className="inline-flex items-center rounded-full bg-red-50 px-2 py-0.5 text-xs font-medium text-red-700">
                        {t('slaBadge')}
                      </span>
                    ) : null}
                  </span>
                </dd>
              </div>
              {data.policy_ref && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500">{t('policyRef')}</dt>
                  <dd className="mt-0.5 text-gray-700">{data.policy_ref}</dd>
                </div>
              )}
              {data.decision && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500">{t('decision')}</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-gray-700">{data.decision}</dd>
                </div>
              )}
              {data.internal_note && (
                <div className="col-span-2">
                  <dt className="text-xs text-gray-500">{t('internalNote')}</dt>
                  <dd className="mt-0.5 whitespace-pre-wrap text-gray-700">{data.internal_note}</dd>
                </div>
              )}
            </dl>
          </div>

          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-4 text-sm font-semibold text-gray-900">{t('timeline')}</h2>
            <div className="space-y-3">
              {evidence.map((e, i) => (
                <div key={i} className="rounded-lg bg-gray-50 p-3">
                  <div className="mb-1 flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-gray-900">
                      <span
                        className={`h-1.5 w-1.5 rounded-full ${
                          e.action === 'appeal'
                            ? 'bg-blue-500'
                            : e.action === 'reopened'
                              ? 'bg-purple-500'
                              : e.action === 'sla_escalated'
                                ? 'bg-red-500'
                                : 'bg-amber-500'
                        }`}
                      />
                      {evidenceLabel(e.action)}
                    </span>
                    {e.at && <span className="text-xs text-gray-400">{formatDate(e.at)}</span>}
                  </div>
                  {e.reason && <p className="text-sm text-gray-700">{e.reason}</p>}
                  {e.action === 'attach' && e.paths && e.paths.length > 0 && (
                    <div className="mt-2 flex flex-wrap gap-2" aria-label={tHq('dispute.attachments')}>
                      {e.paths.map((path) => (
                        <a
                          key={path}
                          href={`${API_ORIGIN}${path}`}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="block h-20 w-20 overflow-hidden rounded-lg border border-gray-200 bg-white hover:ring-2 hover:ring-brand-600"
                        >
                          {/* eslint-disable-next-line @next/next/no-img-element -- auth-gated cross-origin API media path */}
                          <img
                            src={`${API_ORIGIN}${path}`}
                            alt={tHq('dispute.attachments')}
                            loading="lazy"
                            className="h-full w-full object-cover"
                          />
                        </a>
                      ))}
                    </div>
                  )}
                </div>
              ))}
              {!evidence.length && <p className="text-sm text-gray-400">{t('noEvidence')}</p>}
            </div>

            {data.messages?.length > 0 && (
              <>
                <h3 className="mb-3 mt-5 text-xs font-semibold uppercase tracking-wide text-gray-500">{t('followUps')}</h3>
                <div className="space-y-3">
                  {data.messages.map((m) => (
                    <div key={m.id} className="rounded-lg bg-gray-50 p-3">
                      <div className="mb-1 flex items-center justify-between">
                        <span className="text-xs font-medium text-gray-900">{m.author?.full_name ?? 'Unknown'}</span>
                        <span className="text-xs text-gray-400">{formatDate(m.created_at)}</span>
                      </div>
                      <p className="text-sm text-gray-700">{m.content}</p>
                    </div>
                  ))}
                </div>
              </>
            )}

            {/* Admin reply composer (P2-2, run #24) — always available; replies
                allowed in ANY dispute status (closing the loop after a decision
                is legitimate ops). */}
            <div className="mt-5 rounded-lg border border-gray-200 bg-white p-3">
              <label htmlFor="dispute-reply" className="mb-2 block text-xs font-semibold uppercase tracking-wide text-gray-500">
                {t('replyTitle')}
              </label>
              <textarea
                id="dispute-reply"
                value={reply}
                onChange={(e) => setReply(e.target.value)}
                placeholder={t('replyPlaceholder')}
                rows={2}
                maxLength={2000}
                className="w-full rounded-lg border border-gray-300 p-2 text-sm"
              />
              {replyError && <p role="alert" key={`reply-${replySeq}`} className="mt-2 text-sm text-brand-red">{replyError}</p>}
              <div className="mt-2 flex items-center justify-between gap-2">
                <span className="text-xs text-gray-400">{reply.length}/2000</span>
                <button
                  onClick={sendReply}
                  disabled={replySending || reply.trim().length === 0 || !online}
                  title={!online ? tc('offlineActionTitle') : undefined}
                  aria-disabled={!online}
                  className="inline-flex items-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {replySending ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  {replySending ? t('replySending') : t('replySend')}
                </button>
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-6">
          <div className="rounded-xl border border-gray-200 bg-white p-5">
            <h2 className="mb-3 text-sm font-semibold text-gray-900">{t('decisionPanel')}</h2>

            {editing ? (
              <div className="space-y-3">
                <textarea
                  value={editDecision}
                  onChange={(e) => setEditDecision(e.target.value)}
                  placeholder={t('decisionPh')}
                  className="w-full rounded-lg border border-gray-300 p-2 text-sm"
                  rows={3}
                />
                <textarea
                  value={editNote}
                  onChange={(e) => setEditNote(e.target.value)}
                  placeholder={t('notePh')}
                  className="w-full rounded-lg border border-gray-300 p-2 text-sm"
                  rows={2}
                />
                {saveError && <p role="alert" key={`save-${saveSeq}`} className="text-sm text-brand-red">{saveError}</p>}
                <div className="flex gap-2">
                  <button
                    onClick={() => setEditing(false)}
                    className="flex-1 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    {t('backToList')}
                  </button>
                  <button
                    onClick={saveEdit}
                    disabled={saving || !online}
                    title={!online ? tc('offlineActionTitle') : undefined}
                    aria-disabled={!online}
                    className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                    {tc('saveChanges')}
                  </button>
                </div>
              </div>
            ) : closed ? (
              <div className="space-y-3">
                <p className="text-sm text-gray-500">{t('closedAs', { status: statusLabel })}</p>
                <div className="flex gap-2">
                  {canReopen && (
                    <button
                      onClick={() => setConfirmReopen(true)}
                      disabled={saving || !online}
                      title={!online ? tc('offlineActionTitle') : undefined}
                      aria-disabled={!online}
                      className="flex flex-1 items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <RotateCcw className="h-4 w-4" /> {t('reopen')}
                    </button>
                  )}
                  <button
                    onClick={startEdit}
                    className="flex flex-1 items-center justify-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50"
                  >
                    <Pencil className="h-4 w-4" /> {t('editOutcome')}
                  </button>
                </div>
                {saveError && <p role="alert" key={`save-${saveSeq}`} className="text-sm text-brand-red">{saveError}</p>}
              </div>
            ) : canResolve ? (
              <div className="space-y-3">
                <div className="flex gap-2">
                  <button
                    onClick={() => setOutcome('resolved')}
                    className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${
                      outcome === 'resolved' ? 'bg-green-600 text-white' : 'bg-gray-100 text-gray-700'
                    }`}
                  >
                    {t('resolveBtn')}
                  </button>
                  <button
                    onClick={() => setOutcome('rejected')}
                    className={`flex-1 rounded-lg px-3 py-2 text-sm font-medium ${
                      outcome === 'rejected' ? 'bg-red-600 text-white' : 'bg-gray-100 text-gray-700'
                    }`}
                  >
                    {t('rejectBtn')}
                  </button>
                </div>
                <textarea
                  value={decision}
                  onChange={(e) => setDecision(e.target.value)}
                  placeholder={t('decisionPh')}
                  className="w-full rounded-lg border border-gray-300 p-2 text-sm"
                  rows={3}
                />
                <textarea
                  value={internalNote}
                  onChange={(e) => setInternalNote(e.target.value)}
                  placeholder={t('notePh')}
                  className="w-full rounded-lg border border-gray-300 p-2 text-sm"
                  rows={2}
                />
                {outcome === 'resolved' && (
                  <div>
                    <label
                      htmlFor="refund-amount"
                      className="mb-1 block text-xs font-medium text-gray-600"
                    >
                      {t('refundAmount')}
                    </label>
                    <input
                      id="refund-amount"
                      type="text"
                      inputMode="decimal"
                      aria-invalid={refundInvalid}
                      value={refundAmount}
                      onChange={(e) => {
                        setRefundAmount(e.target.value);
                        if (refundInvalid) setRefundInvalid(false);
                      }}
                      placeholder={t('refundAmountHint')}
                      className="w-full rounded-lg border border-gray-300 p-2 text-sm"
                    />
                    {refundInvalid && (
                      <p role="status" className="mt-1 text-sm text-brand-red">
                        {t('refundInvalid')}
                      </p>
                    )}
                  </div>
                )}
                {saveError && <p role="alert" key={`save-${saveSeq}`} className="text-sm text-brand-red">{saveError}</p>}
                <button
                  onClick={resolve}
                  disabled={saving || !online}
                  title={!online ? tc('offlineActionTitle') : undefined}
                  aria-disabled={!online}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-700 disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <CheckCircle2 className="h-4 w-4" />}
                  {t('submit')}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </div>

      <ConfirmDialog
        open={confirmReopen}
        title={t('reopenConfirmTitle')}
        message={t('reopenConfirmMsg')}
        confirmLabel={t('reopen')}
        danger
        onConfirm={reopen}
        onClose={() => setConfirmReopen(false)}
      />
    </div>
  );
}
