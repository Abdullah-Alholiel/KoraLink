export interface AdminMetrics {
  totals: {
    users: number;
    matches: number;
    venues: number;
    pitches: number;
    disputesOpen: number;
    floatHeld: number;
    pendingPayouts: number;
  };
  completionRate: number;
  disputeRate: number;
  avgResolutionHours: number;
  revenueSeries: { month: string; revenue: number }[];
  matchesPlayedVsCancelled: { month: string; played: number; cancelled: number }[];
  disputeRateSeries: { month: string; rate: number }[];
}

export interface AdminUser {
  id: string;
  phone: string;
  full_name: string | null;
  handle: string | null;
  avatar_url: string | null;
  role: 'Player' | 'VenueOwner' | 'Admin';
  wallet_balance: string | number;
  karma_score: number;
  rating: number;
  no_show_count: number;
  banned_at: string | null;
  suspended_until: string | null;
  /** P1-37 (run #31): PDPL soft-delete timestamp — set ⇒ scheduled/purged. */
  deleted_at: string | null;
  verification_status: string;
  last_seen_at: string | null;
  created_at: string;
  matchesPlayed?: number;
  totalSpent?: number | string;
}

export interface AdminVenue {
  id: string;
  name: string;
  city: string;
  address: string;
  is_approved: boolean;
  is_koralink_partner: boolean;
  /** P1-55 (run #117): review aggregates (was: dead `rating` column). */
  rating_avg: number;
  rating_count: number;
  created_at?: string;
  owner_id?: string;
  owner_name?: string | null;
  pitch_count?: number;
  verification_status?: string;
  /** P2-448: map pin from the admin list SELECT (null = never set). */
  lat?: number | null;
  lng?: number | null;
}

export interface AdminMatch {
  id: string;
  title: string;
  status: string;
  match_type: string;
  gender_rule: string;
  scheduled_at: string;
  duration_mins: number;
  price_per_player: number;
  max_players: number;
  booking_mode: string;
  created_at: string;
  pitch_name: string | null;
  venue_name: string | null;
  host_name: string | null;
  spots_filled: number;
}

export interface AdminVenueVerification {
  id: string;
  venue_id: string;
  legal_entity_name: string;
  commercial_reg: string | null;
  tax_id: string | null;
  iban: string | null;
  manager_name: string | null;
  manager_phone: string | null;
  status: string;
  submitted_at: string;
  reviewed_by: string | null;
  reviewed_at: string | null;
}

export interface AdminVenueDetail {
  id: string;
  name: string;
  city: string;
  address: string;
  is_approved: boolean;
  is_koralink_partner: boolean;
  /** P1-55 (run #117): review aggregates (was: dead `rating` column). */
  rating_avg: number;
  rating_count: number;
  owner: { id: string; full_name: string | null; handle: string | null; phone: string | null } | null;
  pitches: { id: string; name: string; size: string; surface_type: string; hourly_rate: string | number }[];
  verification: AdminVenueVerification | null;
  /** P2-448: map pin (findOne returns the raw venue row incl. geography). */
  lat?: number | null;
  lng?: number | null;
}

export interface DisputeListItem {
  id: string;
  type: string;
  status: string;
  decision: string | null;
  policy_ref: string | null;
  created_at: string;
  updated_at: string;
  reporter_name: string | null;
  respondent_name: string | null;
  match_id: string | null;
  match_title: string | null;
  appeal_count: number;
  has_appealed: boolean;
  sla_escalated: boolean;
  /** Run #122 SLA triage: deadline = updated_at + 7d (sweep clock); null for decided rows. */
  sla_deadline: string | null;
  /** Decimal hours left until the SLA deadline (numeric, SQL-computed); null for decided rows. */
  sla_hours_left: number | null;
  sla_breached: boolean;
}

export interface AdminReportListItem {
  id: string;
  subject_type: 'user' | 'match' | 'venue' | 'message';
  subject_id: string;
  reason: string;
  status: 'open' | 'reviewing' | 'resolved' | 'dismissed';
  resolution: string | null;
  resolved_at: string | null;
  created_at: string;
  reporter_name: string | null;
  reporter_handle: string | null;
  subject_label: string | null;
}

export interface ReportSubject {
  type: 'user' | 'match' | 'venue' | 'message';
  id: string;
  label: string;
  status: string;
}

export interface AdminReportDetail extends AdminReportListItem {
  reporter: {
    id: string;
    full_name: string | null;
    handle: string | null;
    avatar_url: string | null;
    phone: string | null;
  };
  resolvedBy: { id: string; full_name: string | null } | null;
  subject: ReportSubject;
  /** P2-192: optimistic-edit token — echo on PATCH /admin/reports/:id. */
  version: number;
}

export interface AdminTransaction {
  id: string;
  user_id: string;
  type: 'CREDIT' | 'DEBIT';
  amount: number;
  reference_type: string;
  reference_id: string | null;
  status: string;
  created_at: string;
  user_name: string | null;
  user_phone: string | null;
}

/** Row returned by GET /admin/topup-intents (P2-529). Money = EXACT strings. */
export interface AdminTopupIntent {
  id: string;
  userId: string;
  userName: string | null;
  userPhone: string | null;
  amountHalalas: number;
  /** Exact decimal string, e.g. "50.00" — never a float. */
  amountSar: string;
  currency: string;
  status: 'pending' | 'credited' | 'failed';
  paymentId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AdminVerifyTopupOutcome {
  credited: boolean;
  alreadyCredited: boolean;
  intentId: string;
  paymentId: string;
  amountSar: string;
}

export interface AdminReconcileOutcome {
  scanned: number;
  credited: number;
  skipped: number;
  failed: number;
  agedOut: number;
  expired: number;
}

export interface VenueReview {
  id: string;
  venue_id: string;
  venue_name: string;
  user_id: string;
  author_name: string | null;
  rating: number;
  comment: string | null;
  hidden_at: string | null;
  created_at: string;
  updated_at: string;
}

/** Row returned by every /admin/venue-reviews mutation. */
export type VenueReviewMutation = Pick<
  VenueReview,
  'id' | 'venue_id' | 'user_id' | 'rating' | 'comment' | 'hidden_at' | 'updated_at'
>;

export interface Settlement {
  id: string;
  venue_id: string;
  amount: number;
  period_start: string;
  period_end: string;
  /** P2-285 (run #195): 'voided' — terminal, audit-backed, pending-only (owner decision D-20261106-03). */
  status: 'pending' | 'paid' | 'failed' | 'voided';
  payout_ref: string | null;
  paid_at: string | null;
  created_at: string;
  venue_name: string | null;
  /** P2-250: payout-request provenance — NULL = auto-generated (admin generator / pre-0053 row). */
  requested_by: string | null;
  requested_by_name: string | null;
}

export interface AuditLog {
  id: string;
  admin_id: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before: unknown;
  after: unknown;
  ip: string | null;
  created_at: string;
  admin_name: string | null;
}

export interface ListResponse<T> {
  total: number;
  page: number;
  perPage: number;
}

export interface PartnerDashboard {
  venueNames: string[];
  venueCount: number;
  pitchCount: number;
  todayUtilization: number;
  upcomingMatches: number;
  revenueToday: number | string;
  nextMatchInMinutes: number | null;
  scheduleToday: {
    pitchName: string | null;
    startTime: string;
    endTime: string;
    isBooked: boolean;
    matchTitle: string | null;
  }[];
  recentDeposits: {
    id: string;
    amount: string | number;
    status: string;
    created_at: string;
    venueName: string | null;
  }[];
  /** Slice 6: next 5 upcoming matches with fill progress. */
  upcomingList: {
    id: string;
    title: string;
    scheduledAt: string;
    maxPlayers: number;
    pitchName: string | null;
    playersFilled: number;
  }[];
  /** Slice 6: last 7 days (oldest → today), server-aggregated. */
  weeklyTrend: {
    date: string;
    bookedSlots: number;
    revenue: number;
  }[];
}

export interface PartnerPitch {
  id: string;
  name: string;
  size: string;
  surface_type: string;
  environment: string;
  hourly_rate: string | number;
  is_active: boolean;
  images: unknown;
  venue_id: string;
  venue_name: string | null;
}

export interface PartnerVerificationRow {
  venue_id: string;
  venue_name: string | null;
  verification: {
    legal_entity_name: string;
    commercial_reg: string | null;
    tax_id: string | null;
    iban: string | null;
    manager_name: string | null;
    manager_phone: string | null;
    status: string;
  } | null;
}

export interface PartnerVenueRow {
  id: string;
  name: string;
  city: string;
  address: string;
  amenities: unknown;
  is_approved: boolean;
  is_koralink_partner: boolean;
  owner_id?: string;
  owner_name?: string | null;
  pitch_count?: number;
  // P1-25 operating hours (Riyadh-local; close exclusive, 24 = midnight)
  open_hour?: number;
  close_hour?: number;
  closed_day_0?: boolean;
  closed_day_1?: boolean;
  closed_day_2?: boolean;
  closed_day_3?: boolean;
  closed_day_4?: boolean;
  closed_day_5?: boolean;
  closed_day_6?: boolean;
  /** P1-38: venue photo paths (/media/venues/...), display order. */
  images?: unknown;
  /** P2-448: venue map pin (venues.location) — null when never set. */
  lat?: number | null;
  lng?: number | null;
}

export interface PartnerSlot {
  id: string;
  slot_date: string;
  start_time: string;
  end_time: string;
  is_booked: boolean;
  match_title: string | null;
  match_id: string | null;
}

/** P1-26: one row of GET /partner/matches (partner ops view). */
export interface PartnerMatchRow {
  id: string;
  title: string;
  status: string;
  scheduled_at: string;
  duration_mins: number;
  booking_mode: string;
  spots_filled: number;
  max_players: number;
  no_show_count: number;
  pitch_id: string;
  pitch_name: string | null;
  venue_id: string;
  venue_name: string | null;
  host_name: string | null;
}

export interface PartnerMatchList {
  matches: PartnerMatchRow[];
  total: number;
  hasMore: boolean;
}

export interface PartnerMatchDetail extends Omit<PartnerMatchRow, 'pitch_id'> {
  visibility: string;
  players: {
    user_id: string;
    full_name: string | null;
    phone: string;
    team: string | null;
    is_host: boolean;
    no_show: boolean;
  }[];
}

export interface PartnerEarnings {
  settlements: {
    id: string;
    amount: string | number;
    status: string;
    period_start: string;
    period_end: string;
    payout_ref: string | null;
    paid_at: string | null;
    created_at: string;
    venue_name: string | null;
    /** P2-C (run #143): payout-request provenance — partner actor id or null (auto). */
    requested_by: string | null;
    requested_by_name: string | null;
  }[];
  // Run #163 (P2-216): totals are Postgres exact decimal strings ('0.00' on
  // empty scopes) — formatMoney() branches on strings; `?? 0` still guards a
  // loading-undefined.
  totalPending: number | string;
  totalPaid: number | string;
  /** P2-337 (run #199): server-aggregated settlement-status counts (optional = older-response tolerant). */
  statusBreakdown?: { pending: number; paid: number; voided: number };
  /** P2-337: LIVE payout_cadence_days PlatformSetting, for the partner-facing cadence hint. */
  payoutCadenceDays?: number;
  /** P1-65: 4-week Riyadh window, SQL-aggregated; money as numeric strings. */
  perVenue: PartnerVenueRevenue[];
  fourWeekTrend: PartnerRevenueWeek[];
  utilizationPct: number;
}

export interface PartnerVenueRevenue {
  venueId: string;
  venueName: string;
  bookedCount: number;
  revenue: string;
}

export interface PartnerRevenueWeek {
  weekStart: string;
  revenue: string;
  bookedCount: number;
}

/** One row of GET /admin/venues (used by admin pickers and lists). */
export interface AdminVenueListRow {
  id: string;
  name: string;
  city: string;
  address: string;
  is_approved: boolean;
  is_koralink_partner: boolean;
  /** P1-55 (run #117): review aggregates (was: dead `rating` column). */
  rating_avg: number;
  rating_count: number;
  created_at: string;
  owner_id: string | null;
  owner_name: string | null;
  pitch_count: number;
  verification_status: string;
}

/** One row of GET /admin/pitches (HQ pitch management, admin-ux-overhaul slice 2). */
export interface AdminPitchRow {
  id: string;
  name: string;
  size: string;
  surface_type: string;
  environment: string;
  hourly_rate: number;
  is_active: boolean;
  created_at: string;
  venue_id: string;
  venue_name: string;
  venue_city: string;
  owner_id: string | null;
  owner_name: string | null;
  owner_phone: string | null;
  slots_total?: number;
  slots_booked?: number;
}

export interface AdminPitchList {
  pitches: AdminPitchRow[];
  total: number;
  page: number;
  perPage: number;
}
