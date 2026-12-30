'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale, useTranslations } from 'next-intl';
import {
  Bell,
  Plus,
  Users,
  UserPlus,
  UserMinus,
  MessageSquare,
  Trophy,
  CheckCheck,
  AlertTriangle,
  ShieldCheck,
  ShieldAlert,
  Wallet,
  XCircle,
  PauseCircle,
  Ban,
  Flag,
  CalendarClock,
  Megaphone,
  Loader2,
  WifiOff,
  type LucideIcon,
} from 'lucide-react';
import { useNotificationsFeed, useMarkNotificationsRead, useUnreadNotificationCount, type NotificationsView } from '@/hooks/useNotificationsFeed';
import { useAppStore } from '@/store/useAppStore';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { ActivityVerb } from '@/hooks/useFeed';
import { formatRelativeTime } from '@/lib/format';
import { trackEvent } from '@/providers/ObservabilityProvider';
import BottomSheet from '@/components/layout/BottomSheet';

interface NotificationSheetProps {
  open: boolean;
  onClose: () => void;
}

const VERB_ICON: Record<ActivityVerb, LucideIcon> = {
  created_match: Plus,
  joined_match: Users,
  followed: UserPlus,
  messaged: MessageSquare,
  pom_decided: Trophy,
  dispute_resolved: ShieldCheck,
  dispute_rejected: ShieldAlert,
  wallet_refunded: Wallet,
  match_cancelled_admin: XCircle,
  account_suspended: PauseCircle,
  account_banned: Ban,
  account_unbanned: ShieldCheck,
  no_show_marked: AlertTriangle,
  host_underfilled_nudge: UserPlus,
  player_removed: UserMinus,
  match_auto_cancelled: XCircle,
  report_resolved: Flag,
  // ── Waitlist lifecycle + reschedule (run #201: labels were missing → blank rows) ──
  waitlist_promoted: Trophy,
  waitlist_removed: XCircle,
  match_rescheduled: CalendarClock,
  payout_paid: Wallet,
  broadcast_sent: Megaphone,
};

const VERB_LABEL: Record<ActivityVerb, string> = {
  created_match: 'notifications.createdMatch',
  joined_match: 'notifications.joinedYourMatch',
  followed: 'notifications.followedYou',
  messaged: 'notifications.messagedYou',
  pom_decided: 'notifications.pomDecided',
  dispute_resolved: 'notifications.disputeResolved',
  dispute_rejected: 'notifications.disputeRejected',
  wallet_refunded: 'notifications.walletRefunded',
  match_cancelled_admin: 'notifications.matchCancelledAdmin',
  account_suspended: 'notifications.accountSuspended',
  account_banned: 'notifications.accountBanned',
  account_unbanned: 'notifications.accountUnbanned',
  no_show_marked: 'notifications.noShowMarked',
  host_underfilled_nudge: 'notifications.hostUnderfilledNudge',
  player_removed: 'notifications.playerRemoved',
  match_auto_cancelled: 'notifications.matchAutoCancelled',
  report_resolved: 'notifications.reportResolved',
  // ── Waitlist lifecycle + reschedule (run #201) ──
  waitlist_promoted: 'notifications.waitlistPromoted',
  waitlist_removed: 'notifications.waitlistRemoved',
  match_rescheduled: 'notifications.matchRescheduled',
  payout_paid: 'notifications.payoutPaid',
  broadcast_sent: 'notifications.broadcastSent',
};

/**
 * Notification center bottom sheet (US6) — all 5 UX states, z-[60]/z-[70]
 * per bottom-sheet standards, mark-all-read, deep-link rows.
 */
export default function NotificationSheet({ open, onClose }: NotificationSheetProps) {
  const t = useTranslations();
  const locale = useLocale();
  const setNotificationBadge = useAppStore((s) => s.setNotificationBadge);
  // P2-455 (run #262): two views — "All" (the classic directed feed) and
  // "Announcements" (ops/venue broadcasts only, full body). The view rides
  // the queryKey, so each tab keeps its own cache + scroll/page state.
  const [view, setView] = useState<NotificationsView>('all');
  const {
    data,
    isLoading,
    isError,
    refetch,
    hasNextPage,
    fetchNextPage,
    isFetchingNextPage,
    isFetchNextPageError,
  } = useNotificationsFeed(view);
  const { data: unread } = useUnreadNotificationCount(open);
  const markRead = useMarkNotificationsRead();
  // P2-474: truthful offline state — a generic error card (with a Retry that
  // cannot succeed) lies to an offline user. React Query refetches on
  // reconnect, so no listener of our own is needed.
  const isOnline = useOnlineStatus();
  const offline = !isOnline;

  // Lock body scroll while the sheet is open.
  useEffect(() => {
    if (!open) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [open]);

  // Hydrate the bell badge from the server whenever the sheet opens.
  // PR-Agent r1 (run #204): v5 refetch() re-fetches EVERY loaded page, so
  // after "Load more" each sheet-open would fire N sequential requests —
  // the exact cost the poll guard avoids. Page-1 trees keep the fresh
  // on-open hydration; multi-page trees rely on the 45s poll + focus
  // refetch of the last page only.
  useEffect(() => {
    if (open) {
      trackEvent('notification_sheet_opened');
      if ((data?.pages.length ?? 1) <= 1) refetch();
    }
  }, [open, refetch, data?.pages.length]);

  if (!open) return null;

  // "Load more" pages (P2-352) — flatten every loaded page into one list.
  const items = data?.pages.flatMap((p) => p.items) ?? [];
  // A failed "Load more" also flips the query into error status in
  // react-query v5; keep the loaded rows and show the inline retry instead
  // of replacing the whole list with the full-screen error state.
  // While offline the dedicated offline state replaces the error card.
  const showError = isError && !isFetchNextPageError && !offline;
  const showOfflineCard = offline && !isLoading && items.length === 0;

  const handleLoadMore = () => {
    if (isFetchingNextPage) return;
    trackEvent('notifications_load_more', { loadedCount: items.length });
    void fetchNextPage();
  };
  // Server-authoritative unread total (all pages, not just the loaded first
  // page — Reviewer A, run #40): with hasMore the first page alone undercounts
  // and could hide the "Mark all read" action entirely.
  const unreadCount = unread?.unreadCount ?? items.filter((i) => !i.isRead).length;

  const handleMarkAllRead = () => {
    setNotificationBadge(0); // optimistic
    markRead.mutate({ all: true }, {
      onError: () => {
        // Roll the optimistic badge back; the refetch restores server truth.
        refetch();
        const server = unread?.unreadCount;
        if (server !== undefined) setNotificationBadge(server);
      },
    });
  };

  const itemHref = (verb: ActivityVerb, matchId: string | null) => {
    if (matchId) return `/${locale}/match/${matchId}`;
    if (verb === 'followed') return `/${locale}/profile`;
    return `/${locale}/messages`;
  };

  return (
    <BottomSheet open={open} onClose={onClose} maxHeightClass="max-h-[85dvh]" widthClass="max-w-md">
        {/* Pull handle */}
        <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
          <div className="w-10 h-1 rounded-full bg-gray-300" />
        </div>

        {/* Header */}
        <div className="flex items-center justify-between px-5 pb-3 border-b border-gray-100 flex-shrink-0">
          <h2 className="text-base font-bold text-brand-black">
            {t('notifications.title')}
          </h2>
          {unreadCount > 0 && (
            <button
              onClick={handleMarkAllRead}
              disabled={markRead.isPending}
              className="flex items-center gap-1 text-xs font-semibold text-brand-green active:scale-95 transition-transform disabled:opacity-50"
            >
              <CheckCheck className="w-4 h-4" strokeWidth={2} />
              {t('notifications.markAllRead')}
            </button>
          )}
        </div>

        {/* P2-455 (run #262): view tabs — All vs Announcements. Segmented
            control under the header; aria-pressed per the a11y standard. */}
        <div
          className="flex gap-1 px-5 pt-3 flex-shrink-0"
          role="group"
          aria-label={t('notifications.tabGroupLabel')}
        >
          {(
            [
              ['all', t('notifications.tabAll')],
              ['broadcasts', t('notifications.tabAnnouncements')],
            ] as Array<[NotificationsView, string]>
          ).map(([key, label]) => {
            const active = view === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => setView(key)}
                aria-pressed={active}
                className={`flex-1 min-h-[40px] rounded-xl text-xs font-bold transition-colors ${
                  active
                    ? 'bg-brand-green text-white'
                    : 'bg-gray-100 text-brand-black active:scale-95'
                }`}
              >
                {label}
              </button>
            );
          })}
        </div>

        {/* Body — 5 UX states */}
        <div className="flex-1 overflow-y-auto scroll-container min-h-0 px-4 py-3">
          {/* 1. Loading */}
          {isLoading && (
            <div className="space-y-3">
              {[1, 2, 3, 4].map((i) => (
                <div key={i} className="flex items-start gap-3 p-3 animate-pulse">
                  <div className="w-10 h-10 rounded-full bg-gray-200 flex-shrink-0" />
                  <div className="flex-1 space-y-2">
                    <div className="h-4 bg-gray-200 rounded w-3/4" />
                    <div className="h-3 bg-gray-100 rounded w-1/3" />
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* 2. Error */}
          {showError && !isLoading && (
            <div className="flex flex-col items-center justify-center py-14 px-6">
              <div className="w-14 h-14 rounded-full bg-brand-red/10 flex items-center justify-center mb-3">
                <AlertTriangle className="w-7 h-7 text-brand-red" strokeWidth={1.5} />
              </div>
              <p className="text-sm font-bold text-brand-black">{t('common.error')}</p>
              {/* SR announcement (P2-52): mark-read failures here are silent
                  otherwise — the optimistic badge reset was already applied. */}
              {markRead.isError && (
                <p role="status" className="mt-2 text-xs font-medium text-brand-red">
                  {t('notifications.markAllFailed')}
                </p>
              )}
              <button
                onClick={() => refetch()}
                className="mt-4 bg-brand-green text-white px-6 py-2.5 rounded-full text-sm font-bold active:scale-95 transition-transform"
              >
                {t('common.retry')}
              </button>
            </div>
          )}

          {/* 2b. Offline (P2-474) — replaces the error card; no Retry
              (it cannot succeed offline; React Query refetches on reconnect). */}
          {showOfflineCard && (
            <div className="flex flex-col items-center justify-center py-14 px-6">
              <div className="w-14 h-14 rounded-full bg-brand-gray/10 flex items-center justify-center mb-3">
                <WifiOff className="w-7 h-7 text-brand-gray" strokeWidth={1.5} aria-hidden="true" />
              </div>
              <p role="status" className="text-sm font-bold text-brand-black">
                {t('notifications.offlineTitle')}
              </p>
              <p className="text-xs text-brand-gray text-center mt-1">
                {t('notifications.offlineHint')}
              </p>
            </div>
          )}

          {/* 3. Empty — per-view copy (P2-455): announcements deserve their
              own empty message, not the generic "no notifications" one. */}
          {!isLoading && !showError && !offline && items.length === 0 && (
            <div className="flex flex-col items-center justify-center py-14 px-6">
              <div className="w-16 h-16 rounded-full bg-brand-green/10 flex items-center justify-center mb-3">
                {view === 'broadcasts' ? (
                  <Megaphone className="w-7 h-7 text-brand-green" strokeWidth={1.5} />
                ) : (
                  <Bell className="w-7 h-7 text-brand-green" strokeWidth={1.5} />
                )}
              </div>
              <p className="text-sm font-bold text-brand-black">
                {view === 'broadcasts'
                  ? t('notifications.announcementsEmpty')
                  : t('notifications.empty')}
              </p>
              <p className="text-xs text-gray-400 text-center mt-1">
                {view === 'broadcasts'
                  ? t('notifications.announcementsEmptyDescription')
                  : t('notifications.emptyDescription')}
              </p>
            </div>
          )}

          {/* 4. Populated */}
          {!isLoading && !showError && items.length > 0 && (
            <div className="divide-y divide-gray-50">
              {/* P2-474: cached rows stay readable offline — one slim hint. */}
              {offline && (
                <div
                  role="status"
                  data-testid="notifications-offline-hint"
                  className="flex items-center gap-2 px-2 py-2 text-xs text-brand-gray"
                >
                  <WifiOff className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2} aria-hidden="true" />
                  <span>{t('notifications.offlineHint')}</span>
                </div>
              )}
              {items.map((item) => {
                const Icon = VERB_ICON[item.verb] ?? Bell;
                return (
                  <Link
                    key={item.id}
                    href={itemHref(item.verb, item.match?.id ?? null)}
                    onClick={() => {
                      trackEvent('notification_opened', { verb: item.verb });
                      onClose();
                    }}
                    className={`flex items-start gap-3 py-3 px-2 rounded-xl transition-colors ${
                      item.isRead ? 'bg-white' : 'bg-brand-green/5'
                    }`}
                  >
                    <div
                      className={`w-10 h-10 rounded-full flex items-center justify-center flex-shrink-0 ${
                        item.isRead ? 'bg-gray-100' : 'bg-brand-green/15'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 ${item.isRead ? 'text-gray-400' : 'text-brand-green'}`}
                        strokeWidth={2}
                      />
                    </div>
                    <div className="flex-1 min-w-0">
                      <p className="text-sm text-brand-black leading-snug">
                        {/* Run #250: a venue-owner broadcast must NOT present
                            as an official KoraLink notice — venue-audience rows
                            name the venue instead (content.venueName). */}
                        {item.verb === 'broadcast_sent' && item.content?.audience === 'venue' && item.content?.venueName
                          ? t('notifications.broadcastSentVenue', { venue: item.content.venueName })
                          : t(VERB_LABEL[item.verb], {
                              // System actors (purge sweep, moderation) can carry a
                              // null actor — fall back to the app name instead of
                              // crashing the row (Reviewer A minor, run #40).
                              name: item.actor?.name ?? 'KoraLink',
                              title: item.match?.title ?? '',
                            })}
                      </p>
                      {/* P1-45 (run #249): the broadcast message itself — the
                          label only says who sent it; the content carries it.
                          P2-455 (run #262): in the Announcements view the
                          body renders FULL (no 3-line clamp) — the reason
                          the tab exists is readable history. */}
                      {item.verb === 'broadcast_sent' && item.content?.body && (
                        <p
                          className={`text-gray-500 mt-0.5 whitespace-normal ${
                            view === 'broadcasts' ? 'text-xs' : 'text-xs line-clamp-3'
                          }`}
                        >
                          {item.content.body}
                        </p>
                      )}
                      {item.match?.venueName && (
                        <p className="text-xs text-gray-400 mt-0.5 truncate">
                          {item.match.venueName}
                        </p>
                      )}
                      <p className="text-[10px] text-gray-400 mt-1">
                        {formatRelativeTime(item.createdAt, locale === 'ar' ? 'ar' : 'en')}
                      </p>
                    </div>
                    {!item.isRead && (
                      <span className="w-2 h-2 rounded-full bg-brand-green flex-shrink-0 mt-2" />
                    )}
                  </Link>
                );
              })}
              {/* 5. Load more (P2-352) — only while the server reports more pages. */}
              {hasNextPage && !offline && (
                <div className="flex flex-col items-center gap-2 pt-3 pb-1">
                  {isFetchNextPageError && !isFetchingNextPage && (
                    <p role="status" className="text-xs font-medium text-brand-red text-center px-4">
                      {t('notifications.loadMoreFailed')}
                    </p>
                  )}
                  <button
                    type="button"
                    onClick={handleLoadMore}
                    disabled={isFetchingNextPage}
                    aria-busy={isFetchingNextPage}
                    className="flex items-center gap-2 px-5 py-2 rounded-full border border-gray-200 text-xs font-semibold text-brand-black active:scale-95 transition-transform disabled:opacity-60"
                  >
                    {isFetchingNextPage && (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={2} aria-hidden="true" />
                    )}
                    {isFetchingNextPage
                      ? t('notifications.loadingMore')
                      : isFetchNextPageError
                        ? t('common.retry')
                        : t('notifications.loadMore')}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
    </BottomSheet>
  );
}
