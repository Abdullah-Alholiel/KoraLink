'use client';

import { useQuery } from '@tanstack/react-query';
import { fetcher, FetchError } from '@/lib/fetcher';
import { listRefetchInterval } from '@/lib/query-schedule';

export type ActivityVerb =
  | 'created_match'
  | 'joined_match'
  | 'followed'
  | 'messaged'
  | 'pom_decided'
  // ── Admin/ops → player ──
  | 'dispute_resolved'
  | 'dispute_rejected'
  | 'wallet_refunded'
  | 'match_cancelled_admin'
  | 'account_suspended'
  | 'account_banned'
  | 'account_unbanned'
  | 'no_show_marked'
  | 'host_underfilled_nudge'
  | 'player_removed'
  | 'match_auto_cancelled'
  | 'report_resolved'
  // ── Waitlist lifecycle (P1-17 promotion; run #201: removal + reschedule labels) ──
  | 'waitlist_promoted'
  | 'waitlist_removed'
  | 'match_rescheduled'
  // ── Partner money flows (P1-67, run #141) ──
  | 'payout_paid'
  // ── Ops broadcast (P1-45, run #249 — admin push composer) ──
  | 'broadcast_sent';

export interface FeedItem {
  id: string;
  verb: ActivityVerb;
  actor: { id: string; name: string; handle: string | null; avatarUrl: string | null };
  match: { id: string; title: string; venueName: string | null; scheduledAt: string | null } | null;
  subjectUserId: string | null;
  isRead: boolean;
  createdAt: string;
  /**
   * P1-45 (run #249): broadcast payload snapshot — present ONLY on
   * broadcast_sent rows; the bell/feed render the announcement itself.
   */
  content?: { title?: string; body?: string; audience?: string; venueName?: string } | null;
}

interface FeedApiResponse {
  items: FeedItem[];
  total: number;
  hasMore: boolean;
}

/** Activity feed (most relevant first — recency + social proximity). */
export function useFeed() {
  return useQuery<FeedApiResponse, FetchError>({
    queryKey: ['feed'],
    queryFn: () => fetcher<FeedApiResponse>('/users/me/feed'),
    staleTime: 30_000,
    // Freshness poll (P2-135) — same policy as the paged lists (run #92):
    // 45s, paused while fetching / tab hidden. Single-page query, so the
    // page-1 guard passes trivially (pageParam 0).
    refetchInterval: ({ state }) =>
      listRefetchInterval({ isFetching: state.fetchStatus === 'fetching', pageParam: 0 }),
  });
}

/** Notifications directed at the user (followed/messaged/pom/joined-my-match). */
export function useNotifications() {
  return useQuery<FeedApiResponse, FetchError>({
    queryKey: ['notifications'],
    queryFn: () => fetcher<FeedApiResponse>('/users/me/notifications'),
    staleTime: 30_000,
    // Same freshness poll (P2-135) — notification list on home must not
    // read stale while the user sits on the screen.
    refetchInterval: ({ state }) =>
      listRefetchInterval({ isFetching: state.fetchStatus === 'fetching', pageParam: 0 }),
  });
}
