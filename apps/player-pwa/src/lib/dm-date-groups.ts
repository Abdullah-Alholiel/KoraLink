import { resolveDateLocale } from '@/lib/format';

/**
 * DM thread date-divider grouping (P2-519, run #296).
 *
 * Pure helpers extracted from `app/[locale]/messages/[id]/page.tsx` so they
 * can be unit-tested. Same style as ChatSheet: Today / Yesterday / Upcoming
 * pills, otherwise a short calendar date.
 */

export type DateGroup = 'today' | 'yesterday' | 'upcoming' | 'older';

export interface DateGroupable {
  id: string;
  createdAt: string;
}

export interface MessageGroup<M extends DateGroupable> {
  /** Stable React key — the FIRST message id of the group (never collides). */
  key: string;
  /** Display text for the date divider. */
  label: string;
  messages: M[];
}

const DAY_MS = 1000 * 60 * 60 * 24;

/**
 * Fallback pill for invalid timestamps (PR-Agent r1 on PR #423): the divider
 * must never render empty. Grouping still buckets them separately via
 * `older:invalid`, so one bad row cannot poison a real date group.
 */
const INVALID_LABEL = 'messages.older';

export function getDateGroup(dateStr: string, now: Date): DateGroup {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'older';
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((msgDay.getTime() - today.getTime()) / DAY_MS);

  if (diffDays === 0) return 'today';
  if (diffDays === -1) return 'yesterday';
  if (diffDays < -1) return 'older';
  // diffDays > 0 — future-dated (clock skew / scheduled). Never "Today".
  return 'upcoming';
}

/** Calendar-day identity used for grouping — includes the year. */
function dayKey(dateStr: string): string {
  const d = new Date(dateStr);
  if (Number.isNaN(d.getTime())) return 'invalid';
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}

function formatOlderLabel(dateStr: string, locale: string, now: Date): string {
  const d = new Date(dateStr);
  // Invalid timestamp: fall back to the localized "Older" pill — never an
  // empty divider (PR-Agent r1 on PR #423).
  if (Number.isNaN(d.getTime())) return INVALID_LABEL;
  // SSR-safety pattern (see the hydration-safe clock comment in the page):
  // a bad timestamp / locale must never crash the thread render.
  try {
    return d.toLocaleDateString(resolveDateLocale(locale === 'ar' ? 'ar' : 'en'), {
      month: 'short',
      day: 'numeric',
      // Disambiguate other years so "Dec 3" 2025 and "Dec 3" 2026 differ.
      ...(d.getFullYear() !== now.getFullYear() ? { year: 'numeric' as const } : {}),
    });
  } catch {
    return INVALID_LABEL;
  }
}

export function groupMessages<M extends DateGroupable>(
  messages: M[],
  t: (key: string) => string,
  locale: string,
  nowMs: number,
): MessageGroup<M>[] {
  const groups: (MessageGroup<M> & { bucket: string })[] = [];
  const now = new Date(nowMs);

  for (const msg of messages) {
    const group = getDateGroup(msg.createdAt, now);
    const label =
      group === 'today' ? t('messages.today') :
      group === 'yesterday' ? t('messages.yesterday') :
      group === 'upcoming' ? t('messages.upcoming') :
      formatOlderLabel(msg.createdAt, locale, now);
    // Group by calendar identity (with year), not by label text.
    const bucket = group === 'older' ? `older:${dayKey(msg.createdAt)}` : group;

    const last = groups[groups.length - 1];
    if (last && last.bucket === bucket) {
      last.messages.push(msg);
    } else {
      groups.push({ key: msg.id, bucket, label, messages: [msg] });
    }
  }
  return groups.map(({ key, label, messages: msgs }) => ({ key, label, messages: msgs }));
}
