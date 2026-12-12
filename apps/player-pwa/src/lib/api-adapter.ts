// ─────────────────────────────────────────────────────────────────────────────
// API Adapter — Snake case → camelCase transformations
// The NestJS API returns snake_case fields from Drizzle ORM. This module
// adapts those raw shapes into the camelCase domain types expected by the UI.
// ─────────────────────────────────────────────────────────────────────────────

import type { Match, Transaction, OrganizerInfo, RosterPlayer, Comment } from '@/types';
import { dateInRiyadh } from '@/lib/riyadh-time';
import { POTM_VOTING_WINDOW_HOURS } from '@/lib/match-pricing';

// ═════════════════════════════════════════════════════════════════════════════
// API Raw Types (snake_case, matches what the backend returns)
// ═════════════════════════════════════════════════════════════════════════════

/** Shape returned by GET /matches (nearby feed) — direct PostgreSQL row via sql`` */
export interface NearbyMatchApi {
  id: string;
  title: string;
  match_type: string;
  gender_rule: string;
  status: string;
  scheduled_at: string | Date;
  duration_mins: number;
  price_per_player: number;
  max_players: number;
  spots_filled: number;
  distance_m: number | null;
  host_id: string;
  host_name: string | null;
  host_avatar: string | null;
  pitch_id: string;
  pitch_name: string;
  pitch_size?: string;
  pitch_surface?: string;
  venue_name: string;
  venue_city: string;
  is_joined: boolean;
  /** Match visibility — 'private' matches are invite-link only. */
  visibility?: 'public' | 'private';
  /** True if the current user already voted POTM for this match. */
  has_voted?: boolean;
  last_message?: string | null;
  /** Authoritative POTM voting deadline from the API (effective completion + 24h). */
  voting_closes_at?: string | Date | null;
  /** P1-51 (run #116): POTM outcome for History rows — set by finalizePomVoting.
   *  potm_winner_* NULL until a winner is announced; potm_decided true once the
   *  window resolved (winner OR tie/no-vote stamp). */
  potm_winner_id?: string | null;
  potm_winner_name?: string | null;
  potm_winner_avatar?: string | null;
  potm_decided?: boolean;
  /** Player-host responsibility fields (0040): flat feed/my-matches SQL columns. */
  booking_mode?: 'koralink' | 'self';
  is_player_hosted?: boolean;
  host_payout_state?: 'held' | 'released' | 'cancelled' | 'not_applicable' | string;
  /** P1-17: players queued on a full match (feed + my-matches SQL). */
  waitlist_count?: number;
  /** P2-312: the viewer's queue position (null when not queued). */
  your_waitlist_position?: number | null;
}

/** Shape returned by GET /matches/:id — Drizzle findFirst with relations */
export interface MatchDetailApi {
  id: string;
  title: string;
  host_id: string;
  match_type: string;
  gender_rule: string;
  status: string;
  scheduled_at: string | Date;
  duration_mins: number;
  completed_at?: string | null;
  price_per_player: string | number;
  /** D-20261204-03: server-persisted pitch cost (fee-line derivation source). */
  pitch_cost_sar?: string | number;
  max_players: number;
  location?: unknown; // PostGIS geography (may be absent in JSON)
  visibility?: 'public' | 'private';
  booking_mode?: 'koralink' | 'self';
  booking_slot_id?: string | null;
  /** Player-host responsibility fields (0040): Drizzle relational columns. */
  is_player_hosted?: boolean;
  host_payout_state?: 'held' | 'released' | 'cancelled' | 'not_applicable' | string;
  host_accepted_terms_at?: string | null;
  created_at?: string;
  updated_at?: string;
  /** P1-17: players queued on this match (CTA counter). */
  waitlist_count?: number;
  /** P1-17: the viewer's queue position (null when not queued). */
  your_waitlist_position?: number | null;
  host: MatchHostApi;
  pitch: MatchPitchApi;
  players?: MatchPlayerApi[];
  messages?: MatchMessageApi[];
}

export interface MatchHostApi {
  id: string;
  full_name: string | null;
  handle: string | null;
  avatar_url: string | null;
  karma_score?: number;
}

export interface MatchPitchApi {
  id?: string;
  name: string;
  surface_type?: string;
  size?: string; // e.g. '5v5', '7v7'
  venue?: {
    name: string;
    city: string;
    address: string;
    amenities?: unknown;
  };
}

export interface MatchPlayerApi {
  id: string;
  is_host: boolean;
  team: string | null;
  no_show?: boolean;
  user: {
    id: string;
    full_name: string | null;
    handle: string | null;
    avatar_url: string | null;
  };
}

export interface MatchMessageApi {
  id: string;
  content: string;
  created_at: string;
  user: {
    id: string;
    full_name: string | null;
    avatar_url: string | null;
  };
}

/** Shape returned by GET /wallet/history — Drizzle select array */
export interface TransactionApi {
  id: string;
  user_id: string;
  type: 'CREDIT' | 'DEBIT';
  amount: string; // numeric comes as string from PostgreSQL
  reference_type: 'MATCH_FEE' | 'TOPUP' | 'REFUND' | 'PRIZE';
  reference_id: string | null;
  idempotency_key: string;
  status: 'Pending' | 'Completed' | 'Failed' | 'Reversed';
  created_at: string;
  /** Run #200 (P2-333): match title for MATCH_FEE / match REFUND rows
   *  (server-side enrichment). Optional — older responses tolerate. */
  match_title?: string | null;
}

/** Shape returned by GET /wallet/balance */
export interface WalletBalanceApi {
  balance: string; // numeric
}

/** Shape returned by GET /wallet/history (wrapper) */
export interface WalletHistoryApi {
  transactions: TransactionApi[];
  total?: number;
  hasMore?: boolean;
}

// ═════════════════════════════════════════════════════════════════════════════
// Helpers
// ═════════════════════════════════════════════════════════════════════════════

function toNum(v: string | number): number {
  if (typeof v === 'number') return v;
  const n = parseFloat(v);
  return Number.isNaN(n) ? 0 : n;
}

import type { AppLocale } from '@/lib/format';

/**
 * P2-rider (run #133): clock-time rendering follows the active locale —
 * ar → "٧:٠٠ م" (Gregorian-pinned, Arabic-Indic digits), en → byte-identical
 * legacy "7:00 PM" (explicit en-US keeps the uppercase AM/PM; en-GB renders
 * lowercase in some ICU builds). Default 'en' keeps existing direct callers
 * (tests, non-locale surfaces) byte-for-byte; hooks thread the real locale.
 */
function fmtTime(d: Date, locale: AppLocale = 'en'): string {
  return d.toLocaleTimeString(locale === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-US', {
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
}

// ── Domain-pure helpers (P2-153 hex fold, run #124) ────────────────────────
// The Riyadh-time + pricing/POTM helpers moved to domain modules so UI
// components never import the adapter; these re-exports keep every existing
// hook/test import working. New code: import from '@/lib/riyadh-time' /
// '@/lib/match-pricing' directly.
export {
  dateInRiyadh,
  todayInRiyadh,
  riyadhISO,
  parseHostDateParam,
} from '@/lib/riyadh-time';
export {
  POTM_VOTING_WINDOW_HOURS,
  PLATFORM_MARGIN_SAR,
  round2,
  pitchCostForDuration,
  pricePerPlayer,
  estimatePricing,
  isPotmVotingOpen,
} from '@/lib/match-pricing';

function fmtEnd(scheduled: Date, durationMins: number, locale: AppLocale = 'en'): string {
  return fmtTime(new Date(scheduled.getTime() + durationMins * 60_000), locale);
}

function mapGender(rule: string): 'men' | 'women' | 'mixed' {
  const l = rule.toLowerCase();
  // Check 'women' FIRST — 'women only'.includes('men') is true (substring at index 2)
  if (l.includes('women')) return 'women';
  if (l.includes('men')) return 'men';
  return 'mixed';
}

function mapMatchStatus(status: string): Match['status'] {
  const s = status.toLowerCase();
  if (s === 'open') return 'open';
  if (s === 'full') return 'full';
  if (s === 'inprogress') return 'in_progress';
  if (s === 'cancelled') return 'cancelled';
  if (s === 'completed') return 'completed';
  return 'open';
}

function mapTransactionType(t: 'CREDIT' | 'DEBIT'): 'credit' | 'debit' {
  return t === 'CREDIT' ? 'credit' : 'debit';
}

function mapTransactionCategory(ref: 'MATCH_FEE' | 'TOPUP' | 'REFUND' | 'PRIZE'): Transaction['category'] {
  switch (ref) {
    case 'MATCH_FEE': return 'match_payment';
    case 'TOPUP': return 'topup';
    case 'REFUND': return 'refund';
    case 'PRIZE': return 'store_purchase';
  }
}

function mapTransactionIcon(ref: 'MATCH_FEE' | 'TOPUP' | 'REFUND' | 'PRIZE'): Transaction['icon'] {
  switch (ref) {
    case 'MATCH_FEE': return 'match';
    case 'TOPUP': return 'wallet';
    case 'REFUND': return 'refund';
    case 'PRIZE': return 'store';
  }
}

function mapTransactionStatus(status: 'Pending' | 'Completed' | 'Failed' | 'Reversed'): 'pending' | 'completed' | 'failed' {
  switch (status) {
    case 'Pending': return 'pending';
    case 'Failed': return 'failed';
    case 'Reversed': return 'failed';
    case 'Completed': return 'completed';
  }
}

function buildOrganizer(host: MatchHostApi): OrganizerInfo {
  return {
    name: host.full_name ?? 'Unknown',
    handle: host.handle ?? '@unknown',
    avatarUrl: host.avatar_url ?? '',
  };
}

function buildRoster(players: MatchPlayerApi[]): RosterPlayer[] {
  return players.map((p) => ({
    id: p.user.id,
    userId: p.user.id,
    name: p.user.full_name ?? 'Player',
    avatarUrl: p.user.avatar_url ?? '',
    team: p.team as 'Home' | 'Away' | null,
    isHost: p.is_host,
    noShow: p.no_show ?? false,
  }));
}

export function buildComments(messages: MatchMessageApi[]): Comment[] {
  return messages.map((m) => ({
    id: m.id,
    userId: m.user.id,
    userName: m.user.full_name ?? 'Player',
    userAvatar: m.user.avatar_url ?? '',
    text: m.content,
    createdAt: m.created_at,
  }));
}

// ═════════════════════════════════════════════════════════════════════════════
// Primary Adapters
// ═════════════════════════════════════════════════════════════════════════════

/** Adapts a NearbyMatchApi row → frontend Match (sparse fields from feed query) */
export function adaptNearbyMatch(
  row: NearbyMatchApi,
  currentUserId?: string,
  locale: AppLocale = 'en',
): Match {
  const scheduled = new Date(row.scheduled_at);
  const durationMins = row.duration_mins ?? 60;
  const startMs = scheduled.getTime();
  const endMs = startMs + durationMins * 60_000;

  // Status is DB-truth: the server's underfill nets own the lifecycle, and
  // InProgress is written ONLY by the host's gated Start action. Never derive
  // status from the wall clock — the clock override made any below-minimum
  // match display "Live Now" + "Join Ongoing Match" (2026-09-18).
  const status = mapMatchStatus(row.status);

  return {
    id: row.id,
    title: row.title,
    hostId: row.host_id,
    organizer: {
      name: row.host_name ?? 'Unknown',
      handle: '',
      avatarUrl: row.host_avatar ?? '',
    },
    date: dateInRiyadh(scheduled),
    time: fmtTime(scheduled, locale),
    endTime: fmtEnd(scheduled, durationMins, locale),
    scheduledAt: scheduled.toISOString(),
    endsAt: new Date(endMs).toISOString(),
    votingClosesAt: row.voting_closes_at
      ? new Date(row.voting_closes_at).toISOString()
      : new Date(endMs + POTM_VOTING_WINDOW_HOURS * 60 * 60_000).toISOString(),
    location: row.venue_city,
    venueName: row.venue_name,
    venueDetails: row.pitch_name,
    format: row.pitch_size ?? '7v7',
    surface: row.pitch_surface ?? '',
    gender: mapGender(row.gender_rule),
    intensity: row.match_type,
    price: toNum(row.price_per_player),
    currency: 'SAR',
    totalSpots: row.max_players,
    filledSpots: row.spots_filled,
    waitlistCount: row.waitlist_count ?? 0,
    yourWaitlistPosition: row.your_waitlist_position ?? null,
    status,
    imageUrl: '',
    roster: [],
    comments: [],
    isJoined: row.is_joined,
    isUserHost: currentUserId ? row.host_id === currentUserId : false,
    hasVotedPotm: row.has_voted ?? false,
    // P1-51 (run #116): POTM outcome for History rows (undefined on other feeds
    // — the fields are optional and only my-matches SQL ships them today).
    potmWinnerName: row.potm_winner_name ?? null,
    potmWinnerAvatar: row.potm_winner_avatar ?? null,
    potmDecided: row.potm_decided ?? false,
    distanceM: row.distance_m ?? null,
    isPrivate: row.visibility === 'private',
    // Player-host responsibility (0040): mode-aware labeling source of truth.
    bookingMode: row.booking_mode,
    isPlayerHosted: !!row.is_player_hosted,
    hostPayoutState:
      row.host_payout_state === 'held' ||
      row.host_payout_state === 'released' ||
      row.host_payout_state === 'cancelled'
        ? row.host_payout_state
        : 'not_applicable',
  };
}

/** Adapts a MatchDetailApi response → frontend Match (full detail). */
export function adaptMatchDetail(
  detail: MatchDetailApi,
  currentUserId?: string,
  locale: AppLocale = 'en',
): Match {
  const scheduled = new Date(detail.scheduled_at);
  const duration = detail.duration_mins ?? 60;
  const startMs = scheduled.getTime();
  const endMs = startMs + duration * 60_000;
  const venue = detail.pitch?.venue;
  const players = detail.players ?? [];
  const messages = detail.messages ?? [];

  // Status is DB-truth: findOne() already applies the server-side effective
  // status (underfill rule reads underfilled past-end rows as Cancelled), and
  // InProgress is written ONLY by the host's gated Start action. Never derive
  // lifecycle state from the wall clock here — the clock override made any
  // below-minimum match display "Live Now" + "Join Ongoing Match" (2026-09-18).
  const status = mapMatchStatus(detail.status);

  return {
    id: detail.id,
    title: detail.title,
    hostId: detail.host_id,
    organizer: buildOrganizer(detail.host),
    date: dateInRiyadh(scheduled),
    time: fmtTime(scheduled, locale),
    endTime: fmtEnd(scheduled, duration, locale),
    scheduledAt: scheduled.toISOString(),
    endsAt: new Date(endMs).toISOString(),
    votingClosesAt: new Date(
      (detail.completed_at ? new Date(detail.completed_at).getTime() : endMs) +
        POTM_VOTING_WINDOW_HOURS * 60 * 60_000,
    ).toISOString(),
    location: venue?.city ?? '',
    venueName: venue?.name ?? detail.pitch?.name ?? '',
    venueDetails: venue?.address ?? '',
    format: detail.pitch?.size ?? '7v7',
    surface: detail.pitch?.surface_type ?? '',
    gender: mapGender(detail.gender_rule),
    intensity: detail.match_type,
    price: toNum(detail.price_per_player),
    currency: 'SAR',
    // D-20261204-03: itemised platform-fee line before payment. Derived from
    // the server-persisted pitch cost — the same truth the server debits —
    // NOT from re-deriving client-side from max_players (a reschedule or a
    // margin change would make a derived cost lie). margin = price − cost
    // share: pricePerPlayer = cost/(maxPlayers−1) + margin, so
    // margin = price − cost/(maxPlayers−1). Absent/zero cost → null (the
    // sheet hides the line rather than showing a wrong number).
    platformFeeSar: (() => {
      const cost = toNum(detail.pitch_cost_sar ?? 0);
      if (!cost || detail.max_players < 2) return null;
      const share = cost / (detail.max_players - 1);
      const fee = toNum(detail.price_per_player) - share;
      return Number.isFinite(fee) && fee > 0 ? Math.round(fee * 100) / 100 : null;
    })(),
    totalSpots: detail.max_players,
    filledSpots: players.length,
    status,
    imageUrl: '',
    rules: [],
    roster: buildRoster(players),
    comments: buildComments(messages),
    isJoined: currentUserId
      ? players.some((p) => p.user.id === currentUserId)
      : false,
    isUserHost: currentUserId
      ? detail.host_id === currentUserId
      : false,
    isPrivate: detail.visibility === 'private',
    bookingMode: detail.booking_mode,
    pitchId: detail.pitch?.id,
    bookingSlotId: detail.booking_slot_id ?? null,
    waitlistCount: detail.waitlist_count ?? 0,
    yourWaitlistPosition: detail.your_waitlist_position ?? null,
    // Player-host responsibility (0040): mode-aware labeling source of truth.
    isPlayerHosted: !!detail.is_player_hosted,
    hostPayoutState:
      detail.host_payout_state === 'held' ||
      detail.host_payout_state === 'released' ||
      detail.host_payout_state === 'cancelled'
        ? detail.host_payout_state
        : 'not_applicable',
  };
}

/** Adapts many NearbyMatchApi rows → Match[] */
export function adaptMatchList(
  rows: NearbyMatchApi[],
  currentUserId?: string,
  locale: AppLocale = 'en',
): Match[] {
  return rows.map((row) => adaptNearbyMatch(row, currentUserId, locale));
}

// ── Wallet Adapters ──────────────────────────────────────────────────────────

/** Adapts a raw transaction row → frontend Transaction */
export function adaptTransaction(
  row: TransactionApi,
  locale: AppLocale = 'en',
): Transaction {
  const amount = toNum(row.amount);
  const category = mapTransactionCategory(row.reference_type);
  const type = mapTransactionType(row.type);
  const icon = mapTransactionIcon(row.reference_type);
  const status = mapTransactionStatus(row.status);

  // Build human-readable title and description
  const title = buildTransactionTitle(row.reference_type, row.reference_id, row.match_title, locale);
  const description = buildTransactionDescription(status, row.created_at, locale);

  return {
    id: row.id,
    type,
    category,
    title,
    description,
    amount,
    currency: 'SAR',
    createdAt: row.created_at,
    icon,
  };
}

/** Adapts many TransactionApi rows → Transaction[] */
export function adaptTransactionList(rows: TransactionApi[], locale: AppLocale = 'en'): Transaction[] {
  return rows.map((row) => adaptTransaction(row, locale));
}

/** Parses wallet balance from string to number */
export function adaptWalletBalance(raw: WalletBalanceApi): number {
  return toNum(raw.balance);
}

// ─── Transaction Title / Description builders ─────────────────────────────

function buildTransactionTitle(
  ref: string,
  refId: string | null,
  matchTitle?: string | null,
  locale: AppLocale = 'en',
): string {
  // Run #200 (P2-333): prefer the server-enriched match title — the raw
  // reference-id slice ("Match Payment #a3b2c1d4") reads as noise in a
  // wallet list. Fallback strings unchanged for responses without the field.
  // PR-Agent r1 (run #200): the refund prefix is LOCALIZED — an Arabic user
  // must not get a mixed "Refund — <arabic title>" row (the rest of the
  // title surface stays English data per the existing legacy strings;
  // full key-ification is P2-342's scope).
  if (ref === 'REFUND' && matchTitle) {
    return locale === 'ar' ? `استرداد — ${matchTitle}` : `Refund — ${matchTitle}`;
  }
  if (ref === 'MATCH_FEE') {
    if (matchTitle) return matchTitle;
    return refId ? `Match Payment #${refId.slice(0, 8)}` : 'Match Payment';
  }
  switch (ref) {
    // 2026-11-13 (owner P0-2 finding #6): the top-up row rendered English
    // "Wallet Top Up" inside the Arabic UI. Same localization shape as the
    // REFUND prefix above (run #200); full key-ification stays P2-342's scope.
    case 'TOPUP':
      return locale === 'ar' ? 'شحن المحفظة' : 'Wallet Top Up';
    case 'REFUND': return 'Refund';
    case 'PRIZE': return 'Prize / Store Credit';
    default: return 'Transaction';
  }
}

function buildTransactionDescription(
  status: 'pending' | 'completed' | 'failed',
  createdAt: string,
  locale: AppLocale = 'en',
): string {
  const date = new Date(createdAt);
  const timeStr = date.toLocaleTimeString(locale === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-US', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  });
  const capStatus = status.charAt(0).toUpperCase() + status.slice(1);
  // 2026-11-13 (owner P0-2 finding #6): the status half rendered English
  // "Completed" inside the Arabic UI. Same inline-localization shape as the
  // title switch (full key-ification stays P2-342's scope); strings match the
  // existing wallet.completed/pending/failed lexicon.
  const statusStr =
    locale === 'ar'
      ? status === 'pending'
        ? 'قيد الانتظار'
        : status === 'completed'
          ? 'مكتمل'
          : 'فشل'
      : capStatus;
  return `${timeStr} • ${statusStr}`;
}
