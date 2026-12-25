import {
  pgTable,
  text,
  varchar,
  boolean,
  integer,
  numeric,
  doublePrecision,
  timestamp,
  date,
  time,
  json,
  pgEnum,
  index,
  uniqueIndex,
  smallint,
  primaryKey, jsonb } from 'drizzle-orm/pg-core';
import { customType } from 'drizzle-orm/pg-core';
import { relations, sql } from 'drizzle-orm';
import { randomUUID } from 'crypto';

// ─────────────────────────────────────────────────────────────────────────────
// PostGIS custom type — geography(Point, 4326)
// ─────────────────────────────────────────────────────────────────────────────

export const geography = customType<{ data: string; driverData: string }>({
  dataType() {
    return 'geography(Point, 4326)';
  },
});

// ─────────────────────────────────────────────────────────────────────────────
// Enums (mirror Prisma enum names so existing DB enums are reused)
// ─────────────────────────────────────────────────────────────────────────────

export const userRoleEnum = pgEnum('UserRole', [
  'Player',
  'VenueOwner',
  'Admin',
]);

export const pitchSizeEnum = pgEnum('PitchSize', [
  '5v5',
  '7v7',
  '8v8',
  '11v11',
]);

export const surfaceTypeEnum = pgEnum('SurfaceType', ['Grass', 'Artificial']);

export const environmentEnum = pgEnum('Environment', ['Indoor', 'Outdoor']);

export const matchTypeEnum = pgEnum('MatchType', ['Casual', 'Competitive']);

export const genderRuleEnum = pgEnum('GenderRule', [
  'Men Only',
  'Women Only',
  'Mixed',
]);

export const matchStatusEnum = pgEnum('MatchStatus', [
  'Open',
  'Full',
  'InProgress',
  'Completed',
  'Cancelled',
]);

export const transactionTypeEnum = pgEnum('TransactionType', [
  'CREDIT',
  'DEBIT',
]);

export const referenceTypeEnum = pgEnum('ReferenceType', [
  'MATCH_FEE',
  'TOPUP',
  'REFUND',
  'PRIZE',
  'PITCH_BOOKING',
  'SETTLEMENT',
  'PAYOUT',
  'ADJUSTMENT',
]);

export const transactionStatusEnum = pgEnum('TransactionStatus', [
  'Pending',
  'Completed',
  'Failed',
  'Reversed',
]);

export const teamEnum = pgEnum('Team', ['Home', 'Away']);

export const activityVerbEnum = pgEnum('ActivityVerb', [
  'created_match',
  'joined_match',
  'followed',
  'messaged',
  'pom_decided',
  // ── Admin→player notifications (ops console actions) ──
  'dispute_resolved',
  'dispute_rejected',
  'wallet_refunded',
  'match_cancelled_admin',
  'account_suspended',
  'account_banned',
  'account_unbanned',
  'no_show_marked',
  // ── Out-of-band applied (present in live DB, see run #14 notes) ──
  'host_underfilled_nudge',
  'match_auto_cancelled',
  // ── Host moderation ──
  'player_removed',
  'report_resolved',
  // ── Host scheduling ──
  'match_rescheduled',
  // ── Waitlist (P1-17) ──
  'waitlist_promoted',
  // Run #200 (P2-347): paid-backfill skip tells the evicted head they're out.
  'waitlist_removed',
  // ── Admin ownership transfer (admin-ux-overhaul slice 4) ──
  'venue_ownership_added',
  'venue_ownership_removed',
  // ── Account security (P1-19 phone change) ──
  'phone_changed',
  // ── Partner money flows (P1-67, run #141): settlement paid → venue owner ──
  'payout_paid',
  // ── Ops broadcast (P1-45, run #249 — D-20261202-01 admin push composer) ──
  'broadcast_sent'
]);

export const bookingModeEnum = pgEnum('BookingMode', ['koralink', 'self']);

// Player-host responsibility & payout regulation (cycle player-host-responsibility):
// 'held' = fee match awaiting completion; 'released' = host paid on completion;
// 'cancelled' = match cancelled (roster refunded, nothing payable);
// 'not_applicable' = venue-hosted / free matches (legacy default).
export const hostPayoutStateEnum = pgEnum('HostPayoutState', [
  'held',
  'released',
  'cancelled',
  'not_applicable',
]);

export const disputeTypeEnum = pgEnum('DisputeType', [
  'no_show',
  'double_booking',
  'pitch_condition',
  'unrecognized_charge',
  'other',
]);

export const disputeStatusEnum = pgEnum('DisputeStatus', [
  'opened',
  'under_review',
  'resolved',
  'rejected',
]);

export const settlementStatusEnum = pgEnum('SettlementStatus', [
  'pending',
  'paid',
  'failed',
  // P2-285 (run #195, owner decision D-20261106-03): an admin may VOID a
  // pending settlement (duplicate/erroneous row). Terminal, audit-backed,
  // never reachable from paid/failed. A voided row no longer blocks its
  // (venue, period) window — see the partial unique index below.
  'voided',
]);

export const verificationStatusEnum = pgEnum('VerificationStatus', [
  'pending',
  'approved',
  'rejected',
]);

export const reportStatusEnum = pgEnum('ReportStatus', [
  'open',
  'reviewing',
  'resolved',
  'dismissed',
]);

// P0-5 (run #28): per-category push preferences. 4 categories that cover every
// web-push trigger today + reserve `promo` for future marketing emails. The
// `users.push_muted` global kill-switch stays (it's a separate semantic — the
// user can globally silence EVERYTHING and still have per-category prefs in
// the table for the day they re-enable).
export const notificationCategoryEnum = pgEnum('NotificationCategory', [
  'match',
  'chat',
  'promo',
  'system',
]);

export type NotificationCategory =
  | 'match'
  | 'chat'
  | 'promo'
  | 'system';

// ─────────────────────────────────────────────────────────────────────────────
// TypeScript string-literal types (replaces @prisma/client enum imports)
// ─────────────────────────────────────────────────────────────────────────────

export type TransactionType = 'CREDIT' | 'DEBIT';
export type ReferenceType =
  | 'MATCH_FEE'
  | 'TOPUP'
  | 'REFUND'
  | 'PRIZE'
  | 'PITCH_BOOKING'
  | 'SETTLEMENT'
  | 'PAYOUT'
  | 'ADJUSTMENT';

// ─────────────────────────────────────────────────────────────────────────────
// Tables
// ─────────────────────────────────────────────────────────────────────────────

export const users = pgTable('users', {
  id: varchar('id', { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  // Nullable since 0038 (email+OTP login): email-only signups have phone NULL.
  // UNIQUE kept — PG counts NULLs as distinct; real numbers stay unique.
  phone: varchar('phone', { length: 20 }).unique(),
  full_name: varchar('full_name', { length: 255 }),
  handle: varchar('handle', { length: 50 }).unique(),
  avatar_url: text('avatar_url'),
  preferred_location: varchar('preferred_location', { length: 255 }),
  preferred_position: varchar('preferred_position', { length: 100 }),
  // P2-264 (run #168): preferred content locale for transactional email
  // ('ar' | 'en'). Saudi-market default 'ar' matches the mailer's historical
  // hardcode; the PWA LanguageToggle syncs it on switch (fire-and-forget).
  locale: varchar('locale', { length: 5 }).notNull().default('ar'),
  role: userRoleEnum('role').notNull().default('Player'),
  wallet_balance: numeric('wallet_balance', { precision: 12, scale: 2 })
    .notNull()
    .default('0'),
  karma_score: integer('karma_score').notNull().default(0),
  rating: doublePrecision('rating').notNull().default(0),
  no_show_count: integer('no_show_count').notNull().default(0),
  home_lat: doublePrecision('home_lat'),
  home_lng: doublePrecision('home_lng'),
  banned_at: timestamp('banned_at', { withTimezone: true }),
  suspended_until: timestamp('suspended_until', { withTimezone: true }),
  // P0-6 (run #29): PDPL soft-delete. NULL = active account. Non-NULL =
  // deactivated with `deleted_at + 30 days` as the hard-purge deadline.
  // Auth gates (jwt-cookie strategy, verifyOtp) reject non-NULL; service
  // methods (searchUsers, getPublicProfile, etc.) filter on it; the
  // hard-purge job at day 30 ANONYMIZES the row (phone → "deleted:<id>",
  // name → "Deleted User", avatar → NULL) but leaves the row standing
  // because `transactions.user_id` is FK RESTRICT — a hard DELETE of a
  // user with transactions is now blocked at the DB level (migration
  // 0031). The anonymized ghost row keeps the financial audit trail.
  deleted_at: timestamp('deleted_at', { withTimezone: true }),
  // ── Push delivery preferences (P1-20, run #13) ──
  // Global kill-switch; quiet hours are Riyadh-local wall-clock hours.
  push_muted: boolean('push_muted').notNull().default(false),
  quiet_hours_enabled: boolean('quiet_hours_enabled').notNull().default(false),
  quiet_start_hour: integer('quiet_start_hour').notNull().default(23),
  quiet_end_hour: integer('quiet_end_hour').notNull().default(7),
  // ── Transactional email (P1-41, run #35) ──
  // Phone-first product: NULL email = the user cannot be emailed (default).
  // `email_verified_at` gates ALL transactional sends (unverified addresses
  // receive only the verification email). `email_muted` is the email
  // kill-switch mirroring `push_muted`. The partial unique index on
  // lower(email) lives in migration 0033 (NOT in this table definition —
  // drizzle-kit on the VPS cannot regenerate it; see kanban run #35 notes).
  // PDPL: the 30-day purge anonymizer nulls email + email_verified_at.
  email: varchar('email', { length: 255 }),
  email_verified_at: timestamp('email_verified_at', { withTimezone: true }),
  // D-20261206-01 (run #257): signup consent record — set on first sign-in
  // after the login page's terms/privacy accept line; migration 0063.
  // NULL = not yet recorded (backfill deliberately omitted: a fabricated
  // consent timestamp would be a false legal record). Updated on every
  // subsequent login (latest acceptance wins).
  terms_accepted_at: timestamp('terms_accepted_at', { withTimezone: true }),
  terms_version: varchar('terms_version', { length: 20 }),
  // P2-446 (run #260): opt-in ICS subscribe-feed capability token (43 chars =
  // 32 random bytes base64url). NULL until the user enables the feed from My
  // Games; DELETE nulls it, instantly invalidating every copy of the URL.
  // Partial unique index lives in migration 0065 (hand-written — see 0065 SQL).
  calendar_token: varchar('calendar_token', { length: 43 }),
  email_muted: boolean('email_muted').notNull().default(false),
  verification_status: verificationStatusEnum('verification_status')
    .notNull()
    .default('pending'),
  last_seen_at: timestamp('last_seen_at', { withTimezone: true }),
  created_at: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  // updated_at: Drizzle's $onUpdateFn alone does NOT reliably refresh this column
  // on every update path — the house convention (apps/api/src/common/utils/timestamp.ts)
  // is for service methods to wrap their .set() payloads in withTimestamp(), which
  // stamps updated_at explicitly. Auth's consent stamp is the reference usage.
  updated_at: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
});

// P0-5 (run #28): per-category push preferences. One row per (user, category);
// absence == `muted = false` (default behaviour) so the table stays sparse — a
// user who only muts `chat` has exactly one row. Cascade-delete with the user
// keeps the table clean on PDPL soft-delete purges.
export const user_notification_prefs = pgTable(
  'user_notification_prefs',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    category: notificationCategoryEnum('category').notNull(),
    muted: boolean('muted').notNull().default(true),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('user_notification_prefs_user_category_uidx').on(
      t.user_id,
      t.category,
    ),
    index('user_notification_prefs_user_idx').on(t.user_id),
  ],
);

export const venues = pgTable(
  'venues',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    owner_id: varchar('owner_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 255 }).notNull(),
    city: varchar('city', { length: 100 }).notNull(),
    address: text('address').notNull(),
    amenities: json('amenities').notNull().default(sql`'[]'::json`),
    // P1-55: aggregates maintained by the review-submit tx (venues.service
    // submitVenueReview) — never written elsewhere; avg is PG round(AVG,1).
    rating_avg: doublePrecision('rating_avg').notNull().default(0),
    rating_count: integer('rating_count').notNull().default(0),
    is_approved: boolean('is_approved').notNull().default(false),
    is_koralink_partner: boolean('is_koralink_partner').notNull().default(false),
    // P1-25 venue operating hours — Riyadh-local wall clock, 24h ints.
    // open_hour/close_hour bound the bookable day (close exclusive; 24 = midnight);
    // closed_day_N (N=0 Sunday … 6 Saturday) marks a fully closed weekday.
    open_hour: smallint('open_hour').notNull().default(8),
    close_hour: smallint('close_hour').notNull().default(23),
    closed_day_0: boolean('closed_day_0').notNull().default(false),
    closed_day_1: boolean('closed_day_1').notNull().default(false),
    closed_day_2: boolean('closed_day_2').notNull().default(false),
    closed_day_3: boolean('closed_day_3').notNull().default(false),
    closed_day_4: boolean('closed_day_4').notNull().default(false),
    closed_day_5: boolean('closed_day_5').notNull().default(false),
    closed_day_6: boolean('closed_day_6').notNull().default(false),
    location: geography('location'),
    // P1-38 first leg (run #170): venue photo paths — array of
    // "/media/venues/<venueId>/<sha256>.<ext>" strings served by the public
    // media route; uploaded via POST /media/venues (auth, owner-or-admin,
    // ≤5MB jpeg/png/webp). Mirrors pitches.images / amenities json convention.
    images: json('images').notNull().default(sql`'[]'::jsonb`),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('venues_city_idx').on(t.city),
    // P1-4 hot-FK index: partner portal venue listing by owner
    index('venues_owner_id_idx').on(t.owner_id),
  ],
);

export const pitches = pgTable('pitches', {
  id: varchar('id', { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  venue_id: varchar('venue_id', { length: 36 })
    .notNull()
    .references(() => venues.id, { onDelete: 'cascade' }),
  name: varchar('name', { length: 255 }).notNull(),
  size: pitchSizeEnum('size').notNull(),
  surface_type: surfaceTypeEnum('surface_type').notNull(),
  environment: environmentEnum('environment').notNull(),
  hourly_rate: numeric('hourly_rate', { precision: 10, scale: 2 }).notNull(),
  is_active: boolean('is_active').notNull().default(true),
  images: json('images').notNull().default(sql`'[]'::json`),
  created_at: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
}, (t) => [index('pitches_venue_id_idx').on(t.venue_id)]);

export const pitch_slots = pgTable('pitch_slots', {
  id: varchar('id', { length: 36 })
    .primaryKey()
    .$defaultFn(() => randomUUID()),
  pitch_id: varchar('pitch_id', { length: 36 })
    .notNull()
    .references(() => pitches.id, { onDelete: 'cascade' }),
  slot_date: date('slot_date').notNull(),
  start_time: time('start_time').notNull(),
  end_time: time('end_time').notNull(),
  is_booked: boolean('is_booked').notNull().default(false),
  booked_match_id: varchar('booked_match_id', { length: 36 })
    .references(() => matches.id, { onDelete: 'set null' }),
  created_at: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updated_at: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
}, (table) => [
  uniqueIndex('uq_pitch_slot').on(table.pitch_id, table.slot_date, table.start_time),
  index('idx_slots_pitch_date').on(table.pitch_id, table.slot_date),
  index('idx_slots_available').on(table.is_booked).where(sql`${table.is_booked} = false`),
  // P2-56 FK index: slot→match reverse lookup + delete enforcement
  index('idx_pitch_slots_booked_match').on(table.booked_match_id),
]);

export const matchVisibilityEnum = pgEnum('match_visibility', [
  'public',
  'private',
] as const);

export const matches = pgTable(
  'matches',
  {
    visibility: matchVisibilityEnum('visibility')
      .notNull()
      .default('public'),
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    host_id: varchar('host_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    pitch_id: varchar('pitch_id', { length: 36 })
      .notNull()
      .references(() => pitches.id, { onDelete: 'cascade' }),
    title: varchar('title', { length: 255 }).notNull(),
    match_type: matchTypeEnum('match_type').notNull(),
    gender_rule: genderRuleEnum('gender_rule').notNull(),
    status: matchStatusEnum('status').notNull().default('Open'),
    scheduled_at: timestamp('scheduled_at', { withTimezone: true }).notNull(),
    duration_mins: integer('duration_mins').notNull(),
    price_per_player: numeric('price_per_player', {
      precision: 10,
      scale: 2,
    }).notNull(),
    pitch_cost_sar: numeric('pitch_cost_sar', {
      precision: 10,
      scale: 2,
    }),
    max_players: integer('max_players').notNull(),
    // Minimum total players (host included) required for the match to be
    // played. Computed server-side at create from max_players (always even:
    // max−2, floor 2). 0 disables nudging/auto-cancel (legacy rows).
    min_players: integer('min_players').notNull().default(0),
    // Last time the host received an underfilled nudge on match day (hourly
    // cap). NULL = armed; cleared again whenever the match reaches minimum.
    last_nudge_at: timestamp('last_nudge_at', { withTimezone: true }),
    location: geography('location'),
    completed_at: timestamp('completed_at', { withTimezone: true }),
    pom_winner_id: varchar('pom_winner_id', { length: 36 })
      .references(() => users.id, { onDelete: 'set null' }),
    pom_announced_at: timestamp('pom_announced_at', { withTimezone: true }),
    // P1-1 scheduler: set once when the "match starting soon" reminder fires,
    // so each match is reminded exactly once (NULL = not yet reminded).
    reminders_sent_at: timestamp('reminders_sent_at', { withTimezone: true }),
    // P2-100 (run #74): stamp-once guard for the T-24h reminder leg of the
    // ladder. NULL = not yet sent; the 45-minute leg keeps its own stamp.
    reminders_24h_sent_at: timestamp('reminders_24h_sent_at', { withTimezone: true }),
    booking_mode: bookingModeEnum('booking_mode').notNull().default('koralink'),
    booking_slot_id: varchar('booking_slot_id', { length: 36 })
      .references(() => pitch_slots.id, { onDelete: 'set null' }),
    // Player-host responsibility & payout regulation (cycle player-host-responsibility):
    // is_player_hosted is PERSISTED at create (never derived from users.role at read
    // time — labeling must not depend on a JOIN and must survive role changes).
    is_player_hosted: boolean('is_player_hosted').notNull().default(false),
    host_payout_state: hostPayoutStateEnum('host_payout_state')
      .notNull()
      .default('not_applicable'),
    // Run #225 (P2-398 / D-20261115-04): stamped when a late host cancel
    // (<12h before kick-off, match never started) forfeits the pitch cost to
    // the venue. Settlement counts this column for Cancelled matches (see
    // settlement-revenue.ts), so the venue is paid through the normal
    // settlement rail. NULL = no forfeit (also the pre-migration state).
    pitch_forfeited_sar: numeric('pitch_forfeited_sar', {
      precision: 10,
      scale: 2,
    }),
    host_accepted_terms_at: timestamp('host_accepted_terms_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('matches_status_idx').on(t.status),
    index('matches_scheduled_at_idx').on(t.scheduled_at),
    // P1-4 hot-FK indexes: my-matches by host, pitch availability lookups
    index('matches_host_id_idx').on(t.host_id),
    index('matches_pitch_id_idx').on(t.pitch_id),
    // P2-56 FK indexes (run #55): booking slot + POTM winner legs
    index('idx_matches_booking_slot').on(t.booking_slot_id),
    index('idx_matches_pom_winner').on(t.pom_winner_id),
  ],
);

export const match_players = pgTable(
  'match_players',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    match_id: varchar('match_id', { length: 36 })
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    team: teamEnum('team'),
    is_host: boolean('is_host').notNull().default(false),
    // Player-host responsibility (cycle player-host-responsibility): per-EPISODE
    // fee snapshot. Refund/forfeit ledger keys derive from THIS row's id — never
    // {match_id, user_id}, which collides on a legal leave→rejoin cycle (run #20).
    fee_paid_sar: numeric('fee_paid_sar', {
      precision: 10,
      scale: 2,
    }),
    no_show: boolean('no_show').notNull().default(false),
    // Run #225 (P2-398 / D-20261113-10): the karma amount ACTUALLY applied by
    // this episode's no-show mark (the −5 penalty clamped by the karma floor).
    // The un-mark reverses THIS amount, not a constant — mark/un-mark stays
    // symmetric for players sitting at the karma floor. NULL = no mark yet,
    // the mark was cleared, or the row was marked BEFORE this column existed
    // (legacy marks never deducted karma, so the un-mark restores 0).
    no_show_karma_applied: integer('no_show_karma_applied'),
    // P2-58 (run #50): per-user read watermark for match-chat unread counts.
    // Roster-row-scoped (per match EPISODE): a leave→rejoin gets a fresh row
    // and thus a fresh watermark, mirroring the fee_paid_sar episode
    // convention. NULL = never read → count all other members' messages
    // (same COALESCE('epoch') semantics as the personal-conversation branch).
    last_read_at: timestamp('last_read_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('match_players_match_user_idx').on(t.match_id, t.user_id),
    index('match_players_user_id_idx').on(t.user_id),
  ],
);

export const transactions = pgTable(
  'transactions',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    // P0-6 (run #29): switched from `cascade` to `restrict`. PDPL requires
    // financial transaction history to be retained for audit; a hard
    // DELETE of a user with transactions is now BLOCKED at the DB level.
    // The hard-purge job (cron @ 5h) anonymizes the user row instead of
    // removing it, so the FK target is preserved. See migration 0031.
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    type: transactionTypeEnum('type').notNull(),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    reference_type: referenceTypeEnum('reference_type').notNull(),
    reference_id: varchar('reference_id', { length: 36 }),
    idempotency_key: varchar('idempotency_key', { length: 255 })
      .notNull()
      .unique(),
    status: transactionStatusEnum('status').notNull().default('Pending'),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('transactions_user_created_idx').on(t.user_id, t.created_at),
    // P1-4 hot-FK index: settlement/refund lookups by reference
    index('transactions_reference_id_idx').on(t.reference_id),
  ],
);

export const match_messages = pgTable(
  'match_messages',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    match_id: varchar('match_id', { length: 36 })
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    /**
     * P1-3 media leg (run #275): optional managed chat-photo path
     * (`/media/chat/<matchId>/<sha256>.<ext>` — content-addressed, written
     * exclusively by the API media service). Null for text-only messages.
     * Validated against the managed-path shape on EVERY send (SendMessageDto
     * + MediaService upload + the storage-level pin can never drift).
     */
    attachment_path: varchar('attachment_path', { length: 255 }),
    client_message_id: varchar('client_message_id', { length: 36 }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // Keyset pagination for chat history: a page is `WHERE match_id = ? AND
    // (created_at, id) < (cursor)` — the composite serves both the match filter
    // and the row-value ordering. Subsumes the old (match_id)-only index.
    index('match_messages_match_created_idx').on(t.match_id, t.created_at, t.id),
    // Idempotent sends (P1-3): a retried send must never duplicate. The
    // partial predicate keeps rows without a client id (NULL) out of the
    // index entirely — multiple NULLs are fine.
    uniqueIndex('match_messages_client_msg_uidx')
      .on(t.user_id, t.match_id, t.client_message_id)
      .where(sql`client_message_id IS NOT NULL`),
  ],
);

export const match_votes = pgTable(
  'match_votes',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    match_id: varchar('match_id', { length: 36 })
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    voter_id: varchar('voter_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    candidate_id: varchar('candidate_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('match_votes_voter_match_idx').on(t.match_id, t.voter_id),
    index('match_votes_match_idx').on(t.match_id),
    // P2-56 FK indexes (run #55): per-voter / per-candidate vote lookups
    index('idx_match_votes_voter').on(t.voter_id),
    index('idx_match_votes_candidate').on(t.candidate_id),
  ],
);

// ── P1-17: FIFO waitlist for full matches ───────────────────────────────────
export const match_waitlist = pgTable(
  'match_waitlist',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    match_id: varchar('match_id', { length: 36 })
      .notNull()
      .references(() => matches.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    // Dense 1-based FIFO position; resequenced inside one tx on leave/promote
    // (unique (match_id, position) is DEFERRABLE in migration 0034).
    position: integer('position').notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('match_waitlist_match_user_idx').on(t.match_id, t.user_id),
    index('match_waitlist_user_id_idx').on(t.user_id),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Relations (replicate Prisma nested reading capabilities)
// ─────────────────────────────────────────────────────────────────────────────

export const usersRelations = relations(users, ({ many }) => ({
  venues: many(venues),
  hosted: many(matches, { relationName: 'HostedMatches' }),
  matchPlayers: many(match_players),
  transactions: many(transactions),
  messages: many(match_messages),
  conversationParticipants: many(conversation_participants),
  sentPersonalMessages: many(personal_messages, { relationName: 'SentPersonalMessages' }),
}));

export const venuesRelations = relations(venues, ({ one, many }) => ({
  owner: one(users, { fields: [venues.owner_id], references: [users.id] }),
  pitches: many(pitches),
  // P1-55: booking-verified reviews feed the aggregates; no relational
  // consumer yet (reviews read via raw-SQL latest-first listing).
  reviews: many(venue_reviews),
}));

export const pitchesRelations = relations(pitches, ({ one, many }) => ({
  venue: one(venues, { fields: [pitches.venue_id], references: [venues.id] }),
  matches: many(matches),
  slots: many(pitch_slots),
}));

export const pitchSlotsRelations = relations(pitch_slots, ({ one }) => ({
  pitch: one(pitches, { fields: [pitch_slots.pitch_id], references: [pitches.id] }),
  match: one(matches, { fields: [pitch_slots.booked_match_id], references: [matches.id] }),
}));

export const matchesRelations = relations(matches, ({ one, many }) => ({
  host: one(users, {
    fields: [matches.host_id],
    references: [users.id],
    relationName: 'HostedMatches',
  }),
  pitch: one(pitches, {
    fields: [matches.pitch_id],
    references: [pitches.id],
  }),
  players: many(match_players),
  messages: many(match_messages),
  // P1-17: queue rows for the detail CTA (count + viewer position).
  waitlist: many(match_waitlist),
}));

export const matchPlayersRelations = relations(match_players, ({ one }) => ({
  match: one(matches, {
    fields: [match_players.match_id],
    references: [matches.id],
  }),
  user: one(users, {
    fields: [match_players.user_id],
    references: [users.id],
  }),
}));

export const transactionsRelations = relations(transactions, ({ one }) => ({
  user: one(users, {
    fields: [transactions.user_id],
    references: [users.id],
  }),
}));

export const matchWaitlistRelations = relations(match_waitlist, ({ one }) => ({
  // P1-17: inverse side of matches.waitlist (many) — Drizzle requires BOTH
  // directions declared or the relational query builder 500s at runtime.
  match: one(matches, {
    fields: [match_waitlist.match_id],
    references: [matches.id],
  }),
  user: one(users, {
    fields: [match_waitlist.user_id],
    references: [users.id],
  }),
}));

export const matchMessagesRelations = relations(match_messages, ({ one }) => ({
  match: one(matches, {
    fields: [match_messages.match_id],
    references: [matches.id],
  }),
  user: one(users, {
    fields: [match_messages.user_id],
    references: [users.id],
  }),
}));

export const matchVotesRelations = relations(match_votes, ({ one }) => ({
  match: one(matches, {
    fields: [match_votes.match_id],
    references: [matches.id],
  }),
  voter: one(users, {
    fields: [match_votes.voter_id],
    references: [users.id],
    relationName: 'CastVotes',
  }),
  candidate: one(users, {
    fields: [match_votes.candidate_id],
    references: [users.id],
    relationName: 'ReceivedVotes',
  }),
}));

// ─────────────────────────────────────────────────────────────────────────────
// Push notification subscriptions (Web Push API)
// ─────────────────────────────────────────────────────────────────────────────

export const push_subscriptions = pgTable(
  'push_subscriptions',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    endpoint: text('endpoint').notNull(),
    p256dh: text('p256dh').notNull(),
    auth: text('auth').notNull(),
    user_agent: text('user_agent'),
    locale: varchar('locale', { length: 5 }).notNull().default('en'),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('push_subscriptions_endpoint_idx').on(t.endpoint),
    index('push_subscriptions_user_idx').on(t.user_id),
  ],
);

export const pushSubscriptionsRelations = relations(push_subscriptions, ({ one }) => ({
  user: one(users, {
    fields: [push_subscriptions.user_id],
    references: [users.id],
  }),
}));

// Broadcast per-delivery ledger (P2-433, run #259): one row per (broadcast,
// recipient user). The bell row's jsonb snapshot stays the fast AGGREGATE
// history; this table is the drill-down ("which users failed, why"). Written
// by BroadcastsService after sendPushDetailed; activity cascade-delete cleans
// up with the bell row (feed pruning).
export const broadcast_deliveries = pgTable(
  'broadcast_deliveries',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    activity_id: varchar('activity_id', { length: 36 })
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    detail: text('detail'),
  },
  (t) => [
    index('broadcast_deliveries_activity_idx').on(t.activity_id),
    index('broadcast_deliveries_user_idx').on(t.user_id),
    uniqueIndex('broadcast_deliveries_activity_user_uidx').on(t.activity_id, t.user_id),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Personal Messages (foundation for future direct-message feature)
// ─────────────────────────────────────────────────────────────────────────────

export const conversations = pgTable(
  'conversations',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
    // Canonical sorted-pair key (least(u1):greatest(u2)) — enforces one 1:1
    // conversation per user pair via conv_pair_unique_idx (migration 0039).
    pair_key: varchar('pair_key', { length: 73 }),
  },
);

export const conversation_participants = pgTable(
  'conversation_participants',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    conversation_id: varchar('conversation_id', { length: 36 })
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    joined_at: timestamp('joined_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    last_read_at: timestamp('last_read_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('conv_participants_unique_idx').on(t.conversation_id, t.user_id),
    index('conv_participants_user_idx').on(t.user_id),
  ],
);

export const personal_messages = pgTable(
  'personal_messages',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    conversation_id: varchar('conversation_id', { length: 36 })
      .notNull()
      .references(() => conversations.id, { onDelete: 'cascade' }),
    sender_id: varchar('sender_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    client_message_id: varchar('client_message_id', { length: 36 }),
    // P2-482 (run #294): optional managed DM-photo path
    // (/media/dm/<conversationId>/<sha256>.<ext>); null = text-only message.
    // No FK by design — the object lives in SeaweedFS. Own `dm/` prefix, never
    // `chat/`: the match-chat reaper's LEG B reaps chat/<matchId>/ prefixes
    // whose MATCH row is gone (0067 header for the full reasoning).
    attachment_path: varchar('attachment_path', { length: 255 }),
    // P2-514 (run #295): sender-only soft delete. Non-null = tombstone; the
    // content/attachment columns are blanked in the same UPDATE so neither the
    // text nor the photo reference survives in any payload that still reads
    // the row (idempotent-send replays). deleted_by mirrors the sender for an
    // explicit audit trail.
    deleted_at: timestamp('deleted_at', { withTimezone: true }),
    deleted_by: varchar('deleted_by', { length: 36 }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('personal_messages_conv_idx').on(t.conversation_id),
    index('personal_messages_conv_created_idx').on(t.conversation_id, t.created_at),
    // Idempotent sends (P1-11): a retried DM must never duplicate. The partial
    // predicate keeps rows without a client id (NULL) out of the index entirely —
    // multiple NULLs are fine. Mirrors match_messages_client_msg_uidx.
    uniqueIndex('personal_messages_client_msg_uidx')
      .on(t.sender_id, t.conversation_id, t.client_message_id)
      .where(sql`client_message_id IS NOT NULL`),
    // P2-514 (run #295): tombstone filter index — mirrors the migration.
    index('personal_messages_deleted_idx')
      .on(t.conversation_id, t.deleted_at)
      .where(sql`deleted_at IS NOT NULL`),
  ],
);

export const follows = pgTable(
  'follows',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    follower_id: varchar('follower_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    following_id: varchar('following_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    uniqueIndex('follows_follower_following_idx').on(t.follower_id, t.following_id),
    index('follows_following_idx').on(t.following_id),
  ],
);

// P1-53: user blocks — a block in either direction prevents DMs between the
// pair. Composite PK (blocker_id, blocked_id) makes block idempotent; the
// blocked_id index serves the reverse-direction check. Self-block is rejected
// by the user_blocks_no_self CHECK (migration 0045) and in BlocksService.
export const user_blocks = pgTable(
  'user_blocks',
  {
    blocker_id: varchar('blocker_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    blocked_id: varchar('blocked_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'user_blocks_pk', columns: [t.blocker_id, t.blocked_id] }),
    index('user_blocks_blocked_id_idx').on(t.blocked_id),
  ],
);

// P2-161: venue favorites (wishlist). Composite PK (user_id, venue_id) makes
// favorite idempotent and serves the per-user listing lookup; venue_id index
// serves cascade + future per-venue counts. Favorites are directional and
// private to the user — no social surface reads them.
export const venue_favorites = pgTable(
  'venue_favorites',
  {
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    venue_id: varchar('venue_id', { length: 36 })
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ name: 'venue_favorites_pk', columns: [t.user_id, t.venue_id] }),
    index('venue_favorites_venue_id_idx').on(t.venue_id),
  ],
);

// P1-55: booking-verified venue reviews. UNIQUE(venue_id,user_id) = one
// review per user per venue (re-submit upserts → latest wins). match_id is a
// PROOF ID ONLY (the verified Completed booking it derives from), stored
// WITHOUT an FK: matches purge/cancel flows must never cascade-delete
// historical reviews (P2-47 pending decision). rating CHECK lives in the
// migration (drizzle has no CHECK API here).
export const venue_reviews = pgTable(
  'venue_reviews',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    venue_id: varchar('venue_id', { length: 36 })
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    match_id: varchar('match_id', { length: 36 }).notNull(),
    rating: smallint('rating').notNull(),
    comment: varchar('comment', { length: 500 }),
    // P2-291: admin moderation — non-NULL = hidden from the public list.
    hidden_at: timestamp('hidden_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    uniqueIndex('venue_reviews_venue_user_idx').on(t.venue_id, t.user_id),
    index('venue_reviews_venue_updated_idx').on(t.venue_id, t.updated_at),
  ],
);

export const activities = pgTable(
  'activities',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    actor_id: varchar('actor_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    verb: activityVerbEnum('verb').notNull(),
    match_id: varchar('match_id', { length: 36 })
      .references(() => matches.id, { onDelete: 'cascade' }),
    subject_id: varchar('subject_id', { length: 36 }),
    // P1-45 (run #249): broadcast payload snapshot per batch — the composer's
    // title/body + delivery stats, so the bell row renders the announcement
    // itself (the run-#201 lesson: a verb must carry what its UI renders).
    content: jsonb('content'),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [index('activities_created_idx').on(t.created_at),
    // P1-4 hot-FK index: activity feed per actor
    index('activities_actor_id_idx').on(t.actor_id),
    // P2-56 FK index (run #55): activity→match cascade enforcement
    index('idx_activities_match').on(t.match_id),
  ],
);

export const feed_items = pgTable(
  'feed_items',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    recipient_id: varchar('recipient_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    activity_id: varchar('activity_id', { length: 36 })
      .notNull()
      .references(() => activities.id, { onDelete: 'cascade' }),
    is_read: boolean('is_read').notNull().default(false),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('feed_items_recipient_created_idx').on(t.recipient_id, t.created_at),
    // P2-56 FK index (run #55): feed item→activity cascade enforcement
    index('idx_feed_items_activity').on(t.activity_id),
  ],
);

// ─────────────────────────────────────────────────────────────────────────────
// Admin / operations tables
// ─────────────────────────────────────────────────────────────────────────────

export const disputes = pgTable(
  'disputes',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    match_id: varchar('match_id', { length: 36 }).references(() => matches.id, {
      onDelete: 'set null',
    }),
    reporter_id: varchar('reporter_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    respondent_id: varchar('respondent_id', { length: 36 }).references(
      () => users.id,
      { onDelete: 'set null' },
    ),
    type: disputeTypeEnum('type').notNull(),
    status: disputeStatusEnum('status').notNull().default('opened'),
    evidence: json('evidence').notNull().default(sql`'[]'::json`),
    decision: text('decision'),
    decided_by: varchar('decided_by', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    internal_note: text('internal_note'),
    policy_ref: text('policy_ref'),
    // P1-63 (run #118): set by the daily admin SLA sweep when an
    // open/under_review dispute passes the 7-day window; informational flag
    // for the admin queue (no money-path coupling, no auto-resolution).
    sla_escalated: boolean('sla_escalated').notNull().default(false),
    // P2-192 (run #130): optimistic-edit token. Bumped only by the guarded
    // admin update() so a second admin editing the same decision/note gets a
    // 409 instead of a silent last-write-wins. Read paths just echo it.
    version: integer('version').notNull().default(1),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('disputes_status_idx').on(t.status),
    index('disputes_match_idx').on(t.match_id),
    // P1-4 hot-FK index: admin disputes queue by reporter
    index('disputes_reporter_id_idx').on(t.reporter_id),
    // P2-56 FK indexes (run #55): admin-actor + respondent set-null legs
    index('idx_disputes_decided_by').on(t.decided_by),
    index('idx_disputes_respondent').on(t.respondent_id),
    // Dedup: at most one open/reviewing dispute per (match, reporter, type).
    // Partial so a resolved dispute does not block a new dispute on the same
    // match. Closes the createDispute TOCTOU race — a concurrent duplicate
    // appeal hits this constraint instead of inserting a second dispute row
    // (mirrors `reports_open_subject_uidx`, schema.ts reports table).
    uniqueIndex('disputes_open_uidx')
      .on(t.match_id, t.reporter_id, t.type)
      .where(sql`${t.status} IN ('opened','under_review')`),
  ],
);

export const dispute_messages = pgTable(
  'dispute_messages',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    dispute_id: varchar('dispute_id', { length: 36 })
      .notNull()
      .references(() => disputes.id, { onDelete: 'cascade' }),
    author_id: varchar('author_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    content: text('content').notNull(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('dispute_messages_dispute_idx').on(t.dispute_id),
    // P2-56 FK index (run #55): messages by author
    index('idx_dispute_messages_author').on(t.author_id),
  ],
);

export const venue_verifications = pgTable(
  'venue_verifications',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    venue_id: varchar('venue_id', { length: 36 })
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    legal_entity_name: varchar('legal_entity_name', { length: 255 }).notNull(),
    commercial_reg: varchar('commercial_reg', { length: 50 }),
    tax_id: varchar('tax_id', { length: 50 }),
    iban: varchar('iban', { length: 34 }),
    manager_name: varchar('manager_name', { length: 255 }),
    manager_phone: varchar('manager_phone', { length: 20 }),
    status: verificationStatusEnum('status').notNull().default('pending'),
    submitted_at: timestamp('submitted_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    reviewed_by: varchar('reviewed_by', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    reviewed_at: timestamp('reviewed_at', { withTimezone: true }),
  },
  (t) => [
    uniqueIndex('venue_verifications_venue_idx').on(t.venue_id),
    // P2-56 FK index (run #55): reviews by admin actor
    index('idx_venue_verifications_reviewed_by').on(t.reviewed_by),
  ],
);

export const settlements = pgTable(
  'settlements',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    venue_id: varchar('venue_id', { length: 36 })
      .notNull()
      .references(() => venues.id, { onDelete: 'cascade' }),
    amount: numeric('amount', { precision: 12, scale: 2 }).notNull(),
    period_start: date('period_start').notNull(),
    period_end: date('period_end').notNull(),
    status: settlementStatusEnum('status').notNull().default('pending'),
    payout_ref: varchar('payout_ref', { length: 255 }),
    // P2-C (run #143): WHO requested this settlement. NULL = auto-generated by
    // the admin generator / SLA sweep; set = the partner actor on
    // POST /partner/payout-requests. Provenance read-model only — pay() and
    // the money sweep never branch on it (P0-2 stays the money authority).
    requested_by: varchar('requested_by', { length: 36 }).references(() => users.id),
    paid_at: timestamp('paid_at', { withTimezone: true }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('settlements_venue_idx').on(t.venue_id),
    // P2-9: one OPEN (pending/paid/failed) settlement per venue per period —
    // closes the generatePending double-insert race under concurrency.
    // P2-285 (run #195): now PARTIAL so voiding a pending settlement frees
    // its window for re-settlement by the generator / a partner payout
    // request; an open row still blocks duplicates.
    // CI-proven trap: the predicate must NOT reference the newly-added
    // 'voided' value (fresh-apply runs all migrations in ONE transaction —
    // PG forbids USING a new enum value before commit), so it enumerates the
    // pre-existing open statuses instead. Semantically identical for this
    // enum; a future SettlementStatus addition must revisit this predicate.
    uniqueIndex('settlements_venue_period_open_uidx')
      .on(t.venue_id, t.period_start)
      .where(sql`${t.status} IN ('pending','paid','failed')`),
  ],
);

// P0-2 (run #169): server-pinned Moyasar top-up intents. The wallet service is
// the table's ONLY writer: intent rows pin user + amount BEFORE the hosted form
// creates the payment client-side (card data never touches our servers), and
// verifyTopup credits the wallet ONLY after the payment record fetched from
// Moyasar matches the intent's amount/currency/owner. idempotency_key is scoped
// 'topup-intent:<userId>:<uuid>' so a client retry replays the original intent.
export const wallet_topup_intents = pgTable(
  'wallet_topup_intents',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    user_id: varchar('user_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'restrict' }),
    /** Smallest currency unit (halalas, SAR × 100) — matches Moyasar's amounts. */
    amount_halalas: integer('amount_halalas').notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('SAR'),
    /** 'pending' → 'credited' | 'failed'. Single writer = WalletService. */
    status: varchar('status', { length: 20 }).notNull().default('pending'),
    payment_id: varchar('payment_id', { length: 64 }),
    idempotency_key: varchar('idempotency_key', { length: 255 })
      .notNull()
      .unique(),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    // DESC matches the live index (0056 raw SQL + pg_indexes) — keep in sync.
    index('wallet_topup_intents_user_created_idx').on(t.user_id, t.created_at.desc()),
    index('wallet_topup_intents_payment_id_idx').on(t.payment_id),
  ],
);

export const audit_logs = pgTable(
  'audit_logs',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    admin_id: varchar('admin_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    action: varchar('action', { length: 100 }).notNull(),
    entity_type: varchar('entity_type', { length: 100 }).notNull(),
    entity_id: varchar('entity_id', { length: 36 }),
    before: json('before'),
    after: json('after'),
    ip: varchar('ip', { length: 45 }),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    index('audit_logs_admin_idx').on(t.admin_id),
    index('audit_logs_entity_idx').on(t.entity_type, t.entity_id),
    index('audit_logs_created_idx').on(t.created_at),
  ],
);

export const reports = pgTable(
  'reports',
  {
    id: varchar('id', { length: 36 })
      .primaryKey()
      .$defaultFn(() => randomUUID()),
    reporter_id: varchar('reporter_id', { length: 36 })
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    subject_type: varchar('subject_type', { length: 50 }).notNull(),
    subject_id: varchar('subject_id', { length: 36 }).notNull(),
    reason: text('reason').notNull(),
    status: reportStatusEnum('status').notNull().default('open'),
    resolution: text('resolution'),
    resolved_by: varchar('resolved_by', { length: 36 }).references(() => users.id, {
      onDelete: 'set null',
    }),
    resolved_at: timestamp('resolved_at', { withTimezone: true }),
    // P2-192 (run #130): optimistic-edit token — see disputes.version comment.
    version: integer('version').notNull().default(1),
    created_at: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updated_at: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow()
      .$onUpdateFn(() => new Date()),
  },
  (t) => [
    index('reports_status_idx').on(t.status),
    index('reports_subject_type_idx').on(t.subject_type),
    // P1-4 hot-FK index: reports moderation queue by reporter
    index('reports_reporter_id_idx').on(t.reporter_id),
    // P2-56 FK index (run #55): resolutions by admin actor
    index('idx_reports_resolved_by').on(t.resolved_by),
    // Dedup: at most one open/reviewing report per (reporter, subject). Partial
    // so a resolved report does not block re-reporting. Closes the create()
    // TOCTOU race — concurrent duplicate submits hit this constraint.
    uniqueIndex('reports_open_subject_uidx')
      .on(t.reporter_id, t.subject_type, t.subject_id)
      .where(sql`${t.status} IN ('open','reviewing')`),
  ],
);

export const app_settings = pgTable('app_settings', {
  key: varchar('key', { length: 100 }).primaryKey(),
  value: json('value').notNull(),
  updated_at: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow()
    .$onUpdateFn(() => new Date()),
});

// ── Personal Messages Relations ─────────────────────────────────────────────

export const conversationsRelations = relations(conversations, ({ many }) => ({
  participants: many(conversation_participants),
  messages: many(personal_messages),
}));

export const conversationParticipantsRelations = relations(conversation_participants, ({ one }) => ({
  conversation: one(conversations, {
    fields: [conversation_participants.conversation_id],
    references: [conversations.id],
  }),
  user: one(users, {
    fields: [conversation_participants.user_id],
    references: [users.id],
  }),
}));

export const personalMessagesRelations = relations(personal_messages, ({ one }) => ({
  conversation: one(conversations, {
    fields: [personal_messages.conversation_id],
    references: [conversations.id],
  }),
  sender: one(users, {
    fields: [personal_messages.sender_id],
    references: [users.id],
  }),
}));

export const followsRelations = relations(follows, ({ one }) => ({
  follower: one(users, {
    fields: [follows.follower_id],
    references: [users.id],
    relationName: 'Followers',
  }),
  following: one(users, {
    fields: [follows.following_id],
    references: [users.id],
    relationName: 'Following',
  }),
}));

export const activitiesRelations = relations(activities, ({ one }) => ({
  actor: one(users, {
    fields: [activities.actor_id],
    references: [users.id],
    relationName: 'ActivityActor',
  }),
  match: one(matches, {
    fields: [activities.match_id],
    references: [matches.id],
  }),
}));

export const feedItemsRelations = relations(feed_items, ({ one }) => ({
  recipient: one(users, {
    fields: [feed_items.recipient_id],
    references: [users.id],
    relationName: 'FeedRecipient',
  }),
  activity: one(activities, {
    fields: [feed_items.activity_id],
    references: [activities.id],
  }),
}));

// ── Admin / operations relations ────────────────────────────────────────────

export const disputesRelations = relations(disputes, ({ one, many }) => ({
  match: one(matches, {
    fields: [disputes.match_id],
    references: [matches.id],
  }),
  reporter: one(users, {
    fields: [disputes.reporter_id],
    references: [users.id],
    relationName: 'DisputeReporter',
  }),
  respondent: one(users, {
    fields: [disputes.respondent_id],
    references: [users.id],
    relationName: 'DisputeRespondent',
  }),
  decidedBy: one(users, {
    fields: [disputes.decided_by],
    references: [users.id],
    relationName: 'DisputeDecider',
  }),
  messages: many(dispute_messages),
}));

export const disputeMessagesRelations = relations(dispute_messages, ({ one }) => ({
  dispute: one(disputes, {
    fields: [dispute_messages.dispute_id],
    references: [disputes.id],
  }),
  author: one(users, {
    fields: [dispute_messages.author_id],
    references: [users.id],
    relationName: 'DisputeMessageAuthor',
  }),
}));

export const venueVerificationsRelations = relations(venue_verifications, ({ one }) => ({
  venue: one(venues, {
    fields: [venue_verifications.venue_id],
    references: [venues.id],
  }),
  reviewer: one(users, {
    fields: [venue_verifications.reviewed_by],
    references: [users.id],
    relationName: 'VerificationReviewer',
  }),
}));

export const settlementsRelations = relations(settlements, ({ one }) => ({
  venue: one(venues, {
    fields: [settlements.venue_id],
    references: [venues.id],
  }),
}));

export const auditLogsRelations = relations(audit_logs, ({ one }) => ({
  admin: one(users, {
    fields: [audit_logs.admin_id],
    references: [users.id],
    relationName: 'AuditAdmin',
  }),
}));

export const reportsRelations = relations(reports, ({ one }) => ({
  reporter: one(users, {
    fields: [reports.reporter_id],
    references: [users.id],
    relationName: 'ReportReporter',
  }),
  resolvedBy: one(users, {
    fields: [reports.resolved_by],
    references: [users.id],
    relationName: 'ReportResolvedBy',
  }),
}));
