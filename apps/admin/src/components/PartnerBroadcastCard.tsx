'use client';

import { useEffect, useState } from 'react';
import { Megaphone, Send } from 'lucide-react';
import { useTranslations } from 'next-intl';

import { api, apiErrorToMessage } from '@/lib/api';

/**
 * P1-45 (run #249): venue-owner broadcast composer card on the partner
 * dashboard — scoped server-side to the caller's OWN venue roster (the
 * venueId is only a selector; ownership is enforced by the API, which is
 * the boundary: RolesGuard + ownership check + 5/hour throttle).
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

interface PartnerVenue {
  id: string;
  name: string;
}

const TITLE_MAX = 120;
const BODY_MAX = 500;

export default function PartnerBroadcastCard() {
  const t = useTranslations('partner.broadcast');
  const terr = useTranslations('errors');

  const [venues, setVenues] = useState<PartnerVenue[]>([]);
  const [venueId, setVenueId] = useState('');
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [sending, setSending] = useState(false);
  const [sent, setSent] = useState<BroadcastResult | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let alive = true;
    api
      .get<{ venues?: PartnerVenue[] } | PartnerVenue[]>('/partner/venues')
      .then((res) => {
        if (!alive) return;
        const list = Array.isArray(res) ? res : (res.venues ?? []);
        setVenues(list);
        if (list.length > 0) setVenueId((cur) => cur || list[0].id);
      })
      .catch(() => {
        // Card degrades to a hidden state — the dashboard itself still loads.
      });
    return () => {
      alive = false;
    };
  }, []);

  const canSend = venueId !== '' && title.trim().length >= 4 && body.trim().length >= 4 && !sending;

  async function handleSend() {
    if (!canSend) return;
    if (!window.confirm(t('sendConfirm'))) return;
    setSending(true);
    setSent(null);
    setError('');
    try {
      const res = await api.post<BroadcastResult>('/partner/broadcasts', {
        venueId,
        title: title.trim(),
        body: body.trim(),
      });
      setSent(res);
      setTitle('');
      setBody('');
    } catch (e) {
      setError(apiErrorToMessage(e, terr, 'errors.failed'));
    } finally {
      setSending(false);
    }
  }

  if (venues.length === 0) return null;

  return (
    <div className="rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex items-center gap-2 mb-3">
        <Megaphone className="w-4 h-4 text-brand-600" />
        <h2 className="text-sm font-bold text-gray-900">{t('title')}</h2>
      </div>
      <p className="text-xs text-gray-500 mb-3">{t('subtitle')}</p>

      <label className="block text-xs font-semibold text-gray-500 mb-1" htmlFor="pb-venue">
        {t('venueLabel')}
      </label>
      <select
        id="pb-venue"
        value={venueId}
        onChange={(e) => setVenueId(e.target.value)}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-brand-600/40"
      >
        {venues.map((v) => (
          <option key={v.id} value={v.id}>
            {v.name}
          </option>
        ))}
      </select>

      <label className="block text-xs font-semibold text-gray-500 mb-1" htmlFor="pb-title">
        {t('titleLabel')}
      </label>
      <input
        id="pb-title"
        value={title}
        onChange={(e) => setTitle(e.target.value.slice(0, TITLE_MAX))}
        maxLength={TITLE_MAX}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-brand-600/40"
        placeholder={t('titlePlaceholder')}
      />

      <label className="block text-xs font-semibold text-gray-500 mb-1" htmlFor="pb-body">
        {t('bodyLabel')}
      </label>
      <textarea
        id="pb-body"
        value={body}
        onChange={(e) => setBody(e.target.value.slice(0, BODY_MAX))}
        maxLength={BODY_MAX}
        rows={3}
        className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm mb-3 focus:outline-none focus:ring-2 focus:ring-brand-600/40"
        placeholder={t('bodyPlaceholder')}
      />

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
        className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50 disabled:cursor-not-allowed"
      >
        {sending ? <Megaphone className="h-4 w-4 animate-pulse" /> : <Send className="h-4 w-4" />}
        {sending ? t('sending') : t('send')}
      </button>
    </div>
  );
}
