// ─── Domain Types ───────────────────────────────────
// Shared across store slices and UI components

export interface User {
    id: string;
    fullName: string;
    handle: string;
    avatarUrl: string;
    phone: string;
    preferredLocation: string;
    preferredPosition: string;
    locale: 'ar' | 'en';
}

export interface OrganizerInfo {
    name: string;
    handle: string;
    avatarUrl: string;
}

export interface Match {
    id: string;
    title: string;
    hostId: string;
    organizer: OrganizerInfo;
    date: string; // ISO date
    time: string; // e.g. "11:00 PM"
    endTime?: string;
    /** Raw scheduled_at ISO string from the API — timezone-safe source for time math. */
    scheduledAt?: string;
    /** ISO timestamp of the scheduled game end (scheduled_at + duration). */
    endsAt?: string;
    /**
     * ISO timestamp after which POTM voting closes (match end + 24h).
     * Mirrors MatchesService.VOTING_WINDOW_HOURS on the API. A completed match
     * the user played in stays actionable on cards/lists until this moment —
     * calendar-date checks wrongly hide it after midnight.
     */
    votingClosesAt?: string;
    location: string;
    venueName: string;
    venueDetails?: string;
    lat?: number;
    lng?: number;
    /** Distance from the requesting user in metres (null when location unknown). */
    distanceM?: number | null;
    format: string; // e.g. "7v7"
    surface: string; // e.g. "Grass", "Artificial Turf"
    gender: 'men' | 'women' | 'mixed';
    intensity: string; // e.g. "Mixed Skill", "High Intensity", "Competitive"
    price: number;
    currency: string;
    /** D-20261204-03: itemised platform fee (SAR) derived from the server
     *  pitch cost; null when the cost is unknown (line is then hidden). */
    platformFeeSar?: number | null;
    totalSpots: number;
    filledSpots: number;
    status: 'open' | 'closing_soon' | 'full' | 'cancelled' | 'in_progress' | 'completed';
    imageUrl?: string;
    rules?: string[];
    roster: RosterPlayer[];
    comments: Comment[];
    /** True if current user is in the match roster (from feed API is_joined). */
    isJoined?: boolean;
    /** True if current user is the match host. */
    isUserHost?: boolean;
    /** True if the current user has already cast a POTM vote for this match. */
    hasVotedPotm?: boolean;
    /** P1-51 (run #116): POTM outcome for History rows — populated only by the
     *  my-matches endpoint; undefined/null elsewhere. */
    potmWinnerName?: string | null;
    potmWinnerAvatar?: string | null;
    potmDecided?: boolean;
    /** True when the match is invite-link only (visibility = 'private'). */
    isPrivate?: boolean;
    /** koralink matches occupy a bookable pitch slot — enables host reschedule. */
    bookingMode?: 'koralink' | 'self';
    /** The pitch the match occupies (reschedule offers this pitch's slots). */
    pitchId?: string;
    /** The slot currently holding the match (excluded from reschedule picker). */
    bookingSlotId?: string | null;
    /** Players queued on a full match (P1-17 waitlist). */
    waitlistCount?: number;
    /** The current user's queue position (null when not queued). */
    yourWaitlistPosition?: number | null;
    /**
     * Player-host responsibility: true when the host is a player (NOT the venue).
     * Persisted server-side at create — drives the mode-aware responsibility badge
     * and banners (self-booked = stronger amber warning).
     */
    isPlayerHosted?: boolean;
    /**
     * Host payout state machine (player-hosted fee matches):
     * held → released on completion | cancelled on cancellation;
     * not_applicable for venue-hosted / free matches.
     */
    hostPayoutState?: 'held' | 'released' | 'cancelled' | 'not_applicable';
}

export interface RosterPlayer {
    id: string;
    userId: string;
    name: string;
    avatarUrl: string;
    team: 'Home' | 'Away' | null;
    isHost: boolean;
    /** Marked no-show by the host (attendance tracking). */
    noShow?: boolean;
}

export interface Comment {
    id: string;
    userId: string;
    userName: string;
    userAvatar: string;
    text: string;
    createdAt: string;
}

export interface Transaction {
    id: string;
    type: 'debit' | 'credit';
    category: 'match_payment' | 'topup' | 'refund' | 'store_purchase' | 'withdrawal';
    title: string;
    description: string;
    amount: number;
    currency: string;
    createdAt: string; // ISO string
    icon: 'match' | 'wallet' | 'refund' | 'store' | 'withdrawal';
}

export interface Venue {
    id: string;
    name: string;
    address: string;
    city: string;
    lat: number;
    lng: number;
    imageUrl: string;
    surfaces: string[];
}

export interface PaymentMethod {
    id: string;
    type: 'card' | 'apple_pay' | 'stc_pay';
    last4?: string;
    brand?: string;
    isDefault: boolean;
}

// ─── UI Types ───────────────────────────────────────

export interface DateOption {
    date: Date;
    label: string;
    dayNumber: number;
    isToday: boolean;
}

export interface NavItem {
    key: string;
    labelEn: string;
    labelAr: string;
    icon: string;
    href: string;
}

export type MatchGender = 'men' | 'women' | 'mixed';

// ─── Discussion (Messages screen) ────────────────────

export interface Discussion {
    id: string;
    type: 'match' | 'personal';
    title: string;
    avatarUrl: string | null;
    avatarInitials: string;
    lastMessage: string | null;
    lastMessageAt: string | null;
    lastMessageSenderName: string | null;
    unreadCount: number;
    matchStatus?: Match['status'];
    participantCount?: number;
    isOnline?: boolean;
}
