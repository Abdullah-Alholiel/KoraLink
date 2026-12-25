import {
  Injectable,
  Inject,
  NotFoundException,
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  UnauthorizedException,
  Optional,
  Logger,
} from '@nestjs/common';
import { eq, sql, and, inArray, isNull, isNotNull, lt } from 'drizzle-orm';
import { randomInt, randomBytes } from 'node:crypto';
import * as Sentry from '@sentry/node';
import { escapeLikePattern } from '../../common/utils/escape-like';
import { isValidManagedAvatarUrl } from '../../common/utils/managed-avatar';
import { reportFanOutError } from '../../common/utils/fanout';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import * as schema from '../../database/schema';
import { users, match_players, match_votes, matches, follows, user_notification_prefs, transactions, push_subscriptions, activities, reports, disputes, match_messages, personal_messages, venue_reviews } from '../../database/schema';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { UpdatePushPreferencesDto } from './dto/update-push-preferences.dto';
import { withTimestamp } from '../../common/utils/timestamp';
import { PDPL_GRACE_DAYS } from '../../common/constants/pdpl';
import { maskPhone } from '../../common/utils/pii-safe-logging';
import { MailerService } from '../mailer/mailer.service';
import { OtpStoreService } from '../auth/otp-store.service';
import { MediaService } from '../media/media.service';
import { StorageService } from '../../common/storage/storage.service';
import { otpMatches } from '../../common/security/otp-compare';
import { UnifonicService } from '../auth/unifonic.service';

type DB = PostgresJsDatabase<typeof schema>;

/** Profile projection returned by mutations (PATCH /users/me contract). */
export interface UpdatedProfile {
  id: string;
  phone: string;
  full_name: string | null;
  handle: string | null;
  avatar_url: string | null;
  preferred_location: string | null;
  preferred_position: string | null;
  role: string;
}

@Injectable()
export class UsersService {
  private readonly logger = new Logger(UsersService.name);

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    // P1-41 (run #35): optional — deletion-confirmation email (E15).
    @Optional() private readonly mailer?: MailerService,
    // P1-19 (run #44): phone-change OTP dispatch + scoped storage. Optional
    // marker mirrors mailer (AuthModule is always imported by UsersModule, so
    // DI always provides them; the marker keeps direct-test construction
    // ergonomic and trailing-optionals TS-valid).
    @Optional() private readonly otpStore?: OtpStoreService,
    @Optional() private readonly unifonic?: UnifonicService,
    // P2-50 (run #181): avatar storage/persistence seam. Optional marker keeps
    // the direct-test construction pattern (spec stubs) working.
    @Optional() private readonly media?: MediaService,
    // D-20261204-03: purge deletes the stored avatar FILE (not just the
    // avatar_url reference). Optional marker mirrors `media` — StorageModule
    // is @Global so DI always provides it in the running app; direct-test
    // construction stays ergonomic.
    @Optional() private readonly storage?: StorageService,
  ) {}

  /**
   * Count how many times a user won Player of the Match.
   * A "win" = the user was the candidate with the most votes in a completed
   * match where votes are closed (completed_at + 24h < now).
   */
  private async getPomCount(userId: string): Promise<number> {
    // Find completed matches where voting window has closed, and the user
    // had the most votes (no tie at top).
    const result = await this.db.execute(sql`
      WITH closed_matches AS (
        SELECT m.id
        FROM ${matches} m
        WHERE m.status = 'Completed'
          AND m.completed_at IS NOT NULL
          AND m.completed_at + INTERVAL '24 hours' < NOW()
      ),
      vote_winners AS (
        SELECT
          mv.match_id,
          mv.candidate_id,
          COUNT(*)::int AS vc,
          RANK() OVER (PARTITION BY mv.match_id ORDER BY COUNT(*) DESC) AS rnk
        FROM ${match_votes} mv
        INNER JOIN closed_matches cm ON cm.id = mv.match_id
        INNER JOIN ${match_players} mp
          ON mp.match_id = mv.match_id
         AND mp.user_id = mv.candidate_id
         AND mp.no_show = false
        GROUP BY mv.match_id, mv.candidate_id
      )
      SELECT COUNT(*)::int AS pom_count
      FROM vote_winners vw
      WHERE vw.rnk = 1
        AND vw.candidate_id = ${userId}
        AND vw.vc > 0
        -- Exclude ties: ensure no other candidate has same count at rank 1
        AND NOT EXISTS (
          SELECT 1 FROM vote_winners vw2
          WHERE vw2.match_id = vw.match_id
            AND vw2.rnk = 1
            AND vw2.candidate_id != vw.candidate_id
        )
    `);

    return (result[0] as { pom_count: number })?.pom_count ?? 0;
  }

  /**
   * Get the authenticated user's profile including stats.
   */
  async getProfile(userId: string) {
    const user = await this.db.query.users.findFirst({
      where: eq(users.id, userId),
      columns: {
        id: true,
        phone: true,
        full_name: true,
        handle: true,
        avatar_url: true,
        preferred_location: true,
        preferred_position: true,
        role: true,
        wallet_balance: true,
        karma_score: true,
        no_show_count: true,
        home_lat: true,
        home_lng: true,
        push_muted: true,
        email: true,
        email_verified_at: true,
        email_muted: true,
        locale: true,
        quiet_hours_enabled: true,
        quiet_start_hour: true,
        quiet_end_hour: true,
        created_at: true,
      },
    });

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const pom_count = await this.getPomCount(userId);

    return { ...user, pom_count };
  }

  /**
   * P2-50 (run #181): avatar upload. The controller gates the feature flag;
   * storage + persistence live in MediaService (same module that owns venue
   * images — one upload/serve seam, one error-mapping style). This delegation
   * keeps the users controller's constructor dependency on its own service.
   */
  async uploadAvatar(
    userId: string,
    file: { buffer: Buffer; size: number; mimetype?: string },
  ): Promise<{ avatarUrl: string }> {
    if (!this.media) {
      // MediaModule is always imported (app.module) — this is a test-only guard.
      throw new InternalServerErrorException('Media service unavailable.');
    }
    return this.media.uploadAvatar(userId, file);
  }

  /**
   * Get the authenticated user's stats summary.
   */
  async getStats(userId: string) {
    const [user] = await this.db
      .select({
        karma_score: users.karma_score,
        no_show_count: users.no_show_count,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    // Games played = COMPLETED games only (owner directive 2026-09-10):
    // merely booking/hosting/joining a match must NEVER count as played.
    // Cancelled or reported-not-played matches drop out automatically (live
    // computation — no stored counter to backfill), including matches that
    // get cancelled at any later point.
    const [{ count }] = await this.db
      .select({ count: sql<number>`COUNT(*)::int` })
      .from(match_players)
      .innerJoin(matches, eq(matches.id, match_players.match_id))
      .where(and(eq(match_players.user_id, userId), eq(matches.status, 'Completed')));

    // Hosted count (My Games stats strip, 2026-09-18): server-truth so the My
    // Games strip and any other stat surface can never drift. Hosted = every
    // match row with host_id = me, ALL statuses (the strip answers "how many
    // games did I host", including cancelled ones). No POTM/"wins" metric
    // here — Abdullah removed it 2026-09-18: POTM depends on post-match
    // voting, it is not collected when a match finishes, so the cell read as
    // a fake number. (Profile hero keeps its own pom_count from /users/me.)
    const [matches_hosted] = await Promise.all([
      this.db
        .select({ count: sql<number>`COUNT(*)::int` })
        .from(matches)
        .where(eq(matches.host_id, userId))
        .then((r) => r[0]?.count ?? 0),
    ]);

    return {
      games_played: count,
      matches_hosted,
      karma_score: user.karma_score,
      no_show_count: user.no_show_count,
    };
  }

  /**
   * Get the list of matches the user has joined (for Active Discussions).
   */
  async getMyMatches(userId: string) {
    const rows = await this.db.execute(sql`
      SELECT
        m.id,
        m.title,
        m.match_type,
        m.gender_rule,
        m.status,
        m.scheduled_at,
        m.duration_mins,
        m.max_players,
        m.price_per_player::float AS price_per_player,
        COUNT(mp2.id)::int AS spots_filled,
        NULL::float8 AS distance_m,
        TRUE AS is_joined,
        u.id AS host_id,
        u.full_name AS host_name,
        u.avatar_url AS host_avatar,
        p.id AS pitch_id,
        p.name AS pitch_name,
        p.size AS pitch_size,
        p.surface_type AS pitch_surface,
        COALESCE((SELECT mm.content FROM match_messages mm WHERE mm.match_id = m.id ORDER BY mm.created_at DESC LIMIT 1), '') AS last_message,
        EXISTS(SELECT 1 FROM match_votes mv WHERE mv.match_id = m.id AND mv.voter_id = ${userId}::text) AS has_voted,
        m.visibility AS visibility,
        m.booking_mode AS booking_mode,
        m.is_player_hosted AS is_player_hosted,
        m.host_payout_state AS host_payout_state,
        v.name AS venue_name,
        v.city AS venue_city,
        COALESCE(m.completed_at, m.scheduled_at + (COALESCE(m.duration_mins, 60) * INTERVAL '1 minute')) + INTERVAL '24 hours' AS voting_closes_at,
        -- P1-51 (run #116): POTM outcome for History rows. The winner is set by
        -- finalizePomVoting (single top vote); a tie/no-vote finish stamps
        -- pom_announced_at with pom_winner_id NULL. potm_decided = the window
        -- resolved either way, so the card can stop showing vote affordances.
        m.pom_winner_id AS potm_winner_id,
        u2.full_name AS potm_winner_name,
        u2.avatar_url AS potm_winner_avatar,
        (m.pom_winner_id IS NOT NULL OR m.pom_announced_at IS NOT NULL) AS potm_decided,
        -- P2-312 (run #191): waitlist size + the viewer's queue position for card chips.
        COALESCE((SELECT COUNT(*)::int FROM match_waitlist w WHERE w.match_id = m.id), 0) AS waitlist_count,
        (SELECT w.position::int FROM match_waitlist w WHERE w.match_id = m.id AND w.user_id = ${userId}::text LIMIT 1) AS your_waitlist_position
      FROM match_players my
      INNER JOIN matches m ON m.id = my.match_id
      INNER JOIN users u ON u.id = m.host_id
      LEFT JOIN users u2 ON u2.id = m.pom_winner_id
      INNER JOIN pitches p ON p.id = m.pitch_id
      INNER JOIN venues v ON v.id = p.venue_id
      LEFT JOIN match_players mp2 ON mp2.match_id = m.id
      WHERE my.user_id = ${userId}
      GROUP BY m.id, u.id, u2.id, p.id, v.id
      ORDER BY
        -- Upcoming/active matches first (scheduled today or later)
        CASE WHEN m.status IN ('Open', 'Full', 'InProgress') AND m.scheduled_at >= date_trunc('day', NOW()) THEN 0
             WHEN m.status = 'Cancelled' THEN 1
             WHEN m.status = 'Completed' THEN 2
             ELSE 3 END,
        -- Upcoming: soonest first
        CASE WHEN m.status IN ('Open', 'Full', 'InProgress') AND m.scheduled_at >= date_trunc('day', NOW()) THEN m.scheduled_at END ASC,
        -- Past: most recent first
        m.scheduled_at DESC
      LIMIT 50
    `);

    return rows as unknown as Array<{
      id: string;
      title: string;
      match_type: string;
      gender_rule: string;
      status: string;
      scheduled_at: Date;
      duration_mins: number;
      max_players: number;
      price_per_player: number;
      spots_filled: number;
      distance_m: number | null;
      host_id: string;
      host_name: string | null;
      host_avatar: string | null;
      visibility: 'public' | 'private';
      pitch_id: string;
      pitch_name: string;
      pitch_surface: string;
      last_message: string;
      has_voted: boolean;
      booking_mode: 'koralink' | 'self';
      is_player_hosted: boolean;
      host_payout_state: 'held' | 'released' | 'cancelled' | 'not_applicable';
      venue_name: string;
      venue_city: string;
      voting_closes_at: Date;
      potm_winner_id: string | null;
      potm_winner_name: string | null;
      potm_winner_avatar: string | null;
      potm_decided: boolean;
      waitlist_count: number;
      your_waitlist_position: number | null;
    }>;
  }

  // ── P2-446 (run #260): ICS subscribe-feed capability token ──────────────

  /**
   * Idempotently ensure the user's calendar-feed token: returns the existing
   * one, mints a fresh 32-byte base64url capability (43 chars) when absent.
   * The token NEVER leaves the owner's session except inside the feed URL
   * they copy themselves; it is never logged.
   */
  async ensureCalendarToken(userId: string): Promise<{ token: string }> {
    const [row] = await this.db
      .select({ calendar_token: schema.users.calendar_token })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    if (!row) throw new NotFoundException('User not found.');
    if (row.calendar_token) return { token: row.calendar_token };

    const token = randomBytes(32).toString('base64url'); // 43 chars, url-safe
    const [updated] = await this.db
      .update(schema.users)
      .set(withTimestamp({ calendar_token: token }))
      .where(and(eq(schema.users.id, userId), isNull(schema.users.calendar_token)))
      .returning({ calendar_token: schema.users.calendar_token });
    // Two concurrent ensures: the partial unique index lets exactly one
    // UPDATE through — the loser re-reads the winner's token (never 500s).
    if (updated?.calendar_token) return { token: updated.calendar_token };
    const [again] = await this.db
      .select({ calendar_token: schema.users.calendar_token })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    if (!again?.calendar_token) {
      throw new InternalServerErrorException('Could not create the calendar feed token.');
    }
    return { token: again.calendar_token };
  }

  /**
   * Revoke the feed: nulls the token so every copy of the subscribed URL
   * starts returning 404 on the calendar app's next refresh.
   */
  async revokeCalendarToken(userId: string): Promise<void> {
    const [updated] = await this.db
      .update(schema.users)
      .set(withTimestamp({ calendar_token: null }))
      .where(and(eq(schema.users.id, userId), isNotNull(schema.users.calendar_token)))
      .returning({ id: schema.users.id });
    if (!updated) throw new NotFoundException('No calendar feed is active for this account.');
  }

  /**
   * P2-457 (run #264): mount-time status read for the My Games subscribe
   * row, so a subscribed player stops seeing the OFF state (and stop
   * burning the POST throttle) on every visit. Returns ONLY the enabled
   * flag — the capability token itself stays copy-only (POST response),
   * never re-served from a status read.
   */
  async getCalendarTokenStatus(userId: string): Promise<{ enabled: boolean }> {
    const [row] = await this.db
      .select({ calendar_token: schema.users.calendar_token })
      .from(schema.users)
      .where(eq(schema.users.id, userId))
      .limit(1);
    if (!row) throw new NotFoundException('User not found.');
    return { enabled: Boolean(row.calendar_token) };
  }

  /**
   * Owner lookup for the feed controller: does this capability token belong
   * to a live account? Separate from getCalendarFeed so the controller can
   * distinguish "valid token, empty roster" (render an empty VCALENDAR —
   * PR-Agent #360 r1: a 404 on the first post-subscribe fetch makes some
   * calendar clients drop the subscription) from "unknown/revoked token"
   * (uniform 404, no enumeration).
   */
  async getCalendarFeedOwner(token: string): Promise<{ id: string } | null> {
    // D-20261208-02 (run #261): a capability token must not outlive the
    // account — deleted or banned owners resolve to null so the feed 404s
    // uniformly (same semantics as unknown/revoked tokens; no enumeration).
    const [owner] = await this.db
      .select({ id: schema.users.id })
      .from(schema.users)
      .where(
        and(
          eq(schema.users.calendar_token, token),
          isNull(schema.users.deleted_at),
          isNull(schema.users.banned_at),
        ),
      )
      .limit(1);
    return owner ?? null;
  }

  /**
   * Resolve a capability token to its feed rows: the user's UPCOMING roster
   * matches (member-scope IS the access control — a subscriber can only ever
   * see their own roster; private matches stay private per P2-22). Recently
   * finished games stay visible for 24h so post-match calendar entries do not
   * vanish at the final whistle. Cancelled matches are excluded.
   */
  async getCalendarFeedRows(ownerId: string): Promise<
    Array<{
      id: string;
      title: string;
      match_type: string;
      gender_rule: string;
      scheduled_at: Date;
      duration_mins: number | null;
      venue_name: string | null;
      venue_address: string | null;
    }>
  > {
    // Caller (CalendarFeedController) already resolved the capability token
    // to this owner id (PR-Agent #360 r3: ONE token lookup per feed poll,
    // not two). Owner-scoped roster query only.
    const rows = await this.db.execute(sql`
      SELECT
        m.id,
        m.title,
        m.match_type,
        m.gender_rule,
        m.scheduled_at,
        m.duration_mins,
        v.name AS venue_name,
        v.address AS venue_address
      FROM match_players mp
      INNER JOIN matches m ON m.id = mp.match_id
      LEFT JOIN pitches p ON p.id = m.pitch_id
      LEFT JOIN venues v ON v.id = p.venue_id
      WHERE mp.user_id = ${ownerId}::text
        AND m.status <> 'Cancelled'
        AND m.scheduled_at >= now() - interval '24 hours'
      ORDER BY m.scheduled_at
      LIMIT 200
    `);
    return (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
      id: r.id as string,
      title: r.title as string,
      match_type: r.match_type as string,
      gender_rule: r.gender_rule as string,
      scheduled_at: new Date(r.scheduled_at as string),
      duration_mins: (r.duration_mins as number | null) ?? 60,
      venue_name: (r.venue_name as string | null) ?? null,
      venue_address: (r.venue_address as string | null) ?? null,
    }));
  }

  /**
   * Get unified discussions list — match group chats AND personal 1:1
   * conversations in ONE recency-sorted list, with last message preview
   * and unread counts. Single source for the Messages screen.
   *
   * Paginated (page/perPage, default 30/50): every joined match creates a
   * discussion row, so active players outgrow one page quickly — the old
   * hard LIMIT 30 made discussion #31 permanently unreachable. OFFSET for
   * the same reasons as listForUser (bounded per-user union list, COALESCE
   * sort key); `type,id` breaks ties deterministically across pages.
   */
  async getMyDiscussions(
    userId: string,
    page = 1,
    perPage = 30,
  ) {
    const limit = Math.min(100, Math.max(1, perPage));
    const safePage = Math.max(1, page);
    const offset = (safePage - 1) * limit;

    const rows = await this.db.execute(sql`
      SELECT * FROM (
        SELECT
          COUNT(*) OVER()::int AS total_count,
          unified_discussions.*
        FROM (
        SELECT
          m.id,
          'match'::text AS type,
          m.title,
          m.status::text AS match_status,
          m.scheduled_at,
          u.full_name AS other_name,
          u.avatar_url AS other_avatar,
          (SELECT COUNT(*) FROM match_players mp2 WHERE mp2.match_id = m.id)::int AS participant_count,
          last_msg.content AS last_message,
          last_msg.created_at AS last_message_at,
          last_msg.sender_name AS last_message_sender_name,
          -- P2-58 (run #50): real unread count, mirroring the personal branch.
          -- Watermark = caller's roster row (per episode); NULL = never read.
          (SELECT COUNT(*)::int
            FROM match_messages mm2
            WHERE mm2.match_id = m.id
              AND mm2.user_id != my.user_id
              AND mm2.created_at > COALESCE(my.last_read_at, 'epoch'::timestamptz)
          ) AS unread_count,
          COALESCE(last_msg.created_at, m.scheduled_at) AS last_activity
        FROM match_players my
        INNER JOIN matches m ON m.id = my.match_id
        INNER JOIN users u ON u.id = m.host_id
        LEFT JOIN LATERAL (
          SELECT mm.content, mm.created_at, u2.full_name AS sender_name
          FROM match_messages mm
          INNER JOIN users u2 ON u2.id = mm.user_id
          WHERE mm.match_id = m.id
          ORDER BY mm.created_at DESC
          LIMIT 1
        ) last_msg ON true
        WHERE my.user_id = ${userId}
          AND m.status NOT IN ('Cancelled')

        UNION ALL

        SELECT
          c.id,
          'personal'::text AS type,
          COALESCE(other.full_name, other.handle, 'KoraLink') AS title,
          NULL::text AS match_status,
          NULL::timestamptz AS scheduled_at,
          COALESCE(other.full_name, other.handle, 'KoraLink') AS other_name,
          other.avatar_url AS other_avatar,
          2::int AS participant_count,
          last_pm.content AS last_message,
          last_pm.created_at AS last_message_at,
          sender_u.full_name AS last_message_sender_name,
          (SELECT COUNT(*)::int
            FROM personal_messages pm2
            WHERE pm2.conversation_id = c.id
              AND pm2.sender_id != ${userId}::text
              AND pm2.deleted_at IS NULL
              AND pm2.created_at > COALESCE(cp.last_read_at, 'epoch'::timestamptz)
          ) AS unread_count,
          COALESCE(last_pm.created_at, c.updated_at) AS last_activity
        FROM conversation_participants cp
        INNER JOIN conversations c ON c.id = cp.conversation_id
        INNER JOIN conversation_participants cp2
          ON cp2.conversation_id = c.id AND cp2.user_id != ${userId}::text
        INNER JOIN users other ON other.id = cp2.user_id
        LEFT JOIN LATERAL (
          SELECT pm.content, pm.created_at, pm.sender_id
          FROM personal_messages pm
          WHERE pm.conversation_id = c.id
            AND pm.deleted_at IS NULL
          ORDER BY pm.created_at DESC
          LIMIT 1
        ) last_pm ON true
        LEFT JOIN users sender_u ON sender_u.id = last_pm.sender_id
        WHERE cp.user_id = ${userId}
      ) unified_discussions
      ) unified
      ORDER BY unified.last_activity DESC, unified.type ASC, unified.id ASC
      LIMIT ${limit} OFFSET ${offset}
    `);

    const totalRows = rows as unknown as Array<{ total_count: number }>;
    const total = Number(totalRows[0]?.total_count ?? 0);

    return {
      discussions: (rows as unknown as Array<{
        id: string;
        type: string;
        title: string;
        match_status: string | null;
        scheduled_at: Date | null;
        other_name: string | null;
        other_avatar: string | null;
        participant_count: number;
        last_message: string | null;
        last_message_at: Date | null;
        last_message_sender_name: string | null;
        unread_count: number;
      }>).map((r) => ({
        id: r.id,
        type: r.type,
        title: r.title,
        matchStatus: r.match_status,
        scheduledAt: r.scheduled_at,
        hostName: r.other_name,
        hostAvatar: r.other_avatar,
        avatarUrl: r.other_avatar,
        personal: r.type === 'personal' ? true : undefined,
        participantCount: r.participant_count,
        lastMessage: r.last_message,
        lastMessageAt: r.last_message_at,
        lastMessageSenderName: r.last_message_sender_name,
        unreadCount: r.unread_count ?? 0,
      })),
      total,
      hasMore: offset + rows.length < total,
    };
  }

  /**
   * Update the authenticated user's profile fields.
   */
  async updateProfile(userId: string, dto: UpdateProfileDto) {
    // P1-71 (Strix run-183 HIGH): canonical managed-path gate. The DTO validator
    // guards HTTP requests; the service re-check is the real gate (internal call
    // sites bypass DTO validation). `null` normalizes to '' so an explicit
    // avatar-clear stays legal through the validator.
    const avatarUrl =
      (dto.avatar_url as string | null | undefined) === null
        ? ''
        : dto.avatar_url;
    if (avatarUrl !== undefined && !isValidManagedAvatarUrl(avatarUrl)) {
      throw new BadRequestException(
        'avatar_url must be a managed media path under /media/avatars/',
      );
    }
    // Handle-collision guard (cutover Card 2 companion, 2026-11-16): the
    // profile-settings screen saves an explicit handle (POST /users/me
    // equivalent — PATCH /users/me). A handle owned by ANOTHER user must
    // surface as a clean 409 { code: 'HANDLE_TAKEN' } the PWA classifies —
    // never the raw 23505 → HTTP 500 this path produced before. Self-owned
    // and unchanged handles pass through (the UNIQUE index ignores them).
    if (dto.handle && dto.handle.trim()) {
      const requestedHandle = dto.handle.trim();
      const [owner] = await this.db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.handle, requestedHandle))
        .limit(1);
      if (owner && owner.id !== userId) {
        throw new ConflictException({
          message: 'Handle already taken.',
          code: 'HANDLE_TAKEN',
        });
      }
    }
    const [updated] = await this.db
      .update(users)
      .set(
        withTimestamp({
          ...dto,
          ...(avatarUrl !== undefined ? { avatar_url: avatarUrl } : {}),
        }),
      )
      .where(eq(users.id, userId))
      .returning({
        id: users.id,
        phone: users.phone,
        full_name: users.full_name,
        handle: users.handle,
        avatar_url: users.avatar_url,
        preferred_location: users.preferred_location,
        preferred_position: users.preferred_position,
        role: users.role,
        home_lat: users.home_lat,
        home_lng: users.home_lng,
        locale: users.locale,
      });

    if (!updated) {
      throw new NotFoundException('User not found.');
    }

    return updated;
  }

  // ── P1-19 (run #44): phone-change flow ──────────────────────────────────
  // A user who loses their SIM is otherwise permanently locked out (OTP is
  // the sole credential; PDPL soft-delete+recreate loses history). Flow:
  //   1. request: validate + prove nothing yet — dispatch a fresh OTP to the
  //      NEW number under the SCOPED otp:change:* key (login codes can never
  //      verify a change, and change codes can never log in).
  //   2. verify: consume that code → flip users.phone → audit activity +
  //      Pino log. Live JWTs stay valid (JwtCookieStrategy resolves by `sub`,
  //      never re-checks the phone claim); new logins use the new number.
  // Abuse caps (60s cooldown, 10/day/phone, 50/day/IP, 5-fail lockout) are
  // the SAME counters the login flow uses — one SMS budget.

  /** Normalized-status users blocked from changing their phone. */
  private async getPhoneChangeActor(userId: string) {
    const [user] = await this.db
      .select({
        id: users.id,
        phone: users.phone,
        role: users.role,
        banned_at: users.banned_at,
        suspended_until: users.suspended_until,
        deleted_at: users.deleted_at,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found.');
    }
    // P1-47: stable machine codes on moderation blocks — the PWA classifies
    // via err.code (error-classify.ts) and renders localized blocked screens.
    if (user.banned_at) {
      throw new ForbiddenException({
        message: 'Account banned.',
        code: 'ACCOUNT_BANNED',
      });
    }
    if (user.suspended_until && user.suspended_until.getTime() > Date.now()) {
      throw new ForbiddenException({
        // End instant rides in the message — PWA blocked card shows the
        // exact date/time localized (same contract as the auth-flow throws).
        message: `Account suspended until ${user.suspended_until.toISOString()}.`,
        code: 'ACCOUNT_SUSPENDED',
      });
    }
    // Mirror the login-side PDPL guard: a soft-deleted account cannot mint
    // or consume change-flow OTPs (restore is the only escape there).
    if (user.deleted_at) {
      throw new ForbiddenException({
        message: 'Account scheduled for deletion.',
        code: 'ACCOUNT_DELETED',
      });
    }
    return user;
  }

  /** Map a PG unique-violation on users.phone to a localized-able 409. */
  private phoneTakenConflict(): ConflictException {
    return new ConflictException('This phone number is already registered.');
  }

  /** Shared caps/daily-counters (P1-19 otpStore is DI-provided in prod). */
  private otp(): OtpStoreService {
    if (!this.otpStore || !this.unifonic) {
      throw new HttpException(
        'Phone changes are unavailable in this environment.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return this.otpStore;
  }

  private sms(): UnifonicService {
    if (!this.unifonic) {
      throw new HttpException(
        'Phone changes are unavailable in this environment.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
    return this.unifonic;
  }

  async requestPhoneChange(
    userId: string,
    newPhone: string,
    ip?: string,
  ): Promise<{ message: string; cooldownSeconds: number }> {
    const actor = await this.getPhoneChangeActor(userId);

    // Self-change guard: same number ⇒ nothing to verify, don't burn SMS.
    if (actor.phone === newPhone) {
      throw new BadRequestException('This is already your phone number.');
    }

    // Fast path 409 (the authoritative one is the 23505 catch below — a
    // concurrent signup can take the number between check and verify).
    const [taken] = await this.db
      .select({ id: users.id })
      .from(users)
      .where(eq(users.phone, newPhone))
      .limit(1);
    if (taken) {
      throw this.phoneTakenConflict();
    }

    // ── Shared abuse caps (identical semantics to auth sendOtp) ──
    // P2-194: single-read gate (see auth.service sendOtp comment).
    const otp = this.otp();
    const cooldownRemaining = await otp.getCooldownRemaining(newPhone);
    if (cooldownRemaining > 0) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Please wait before requesting another code.',
          error: 'Too Many Requests',
          retryAfter: cooldownRemaining,
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    const dailyCount = await otp.getDailyCount(newPhone);
    if (dailyCount >= OtpStoreService.DAILY_CAP) {
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Daily SMS limit reached. Try again tomorrow.',
          error: 'Too Many Requests',
        },
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }
    if (ip) {
      const ipDailyCount = await otp.getIpDailyCount(ip);
      if (ipDailyCount >= OtpStoreService.DAILY_IP_CAP) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Daily SMS limit reached for this IP. Try again tomorrow.',
            error: 'Too Many Requests',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
    }

    // NOTE: deliberately NO users upsert (login sendOtp pre-creates the row;
    // here the actor already exists and the target number must stay free).

    const code = randomInt(100_000, 1_000_000).toString();
    await otp.setChangeOtp(newPhone, code);
    await otp.setCooldown(newPhone);
    await otp.incrementDaily(newPhone);
    if (ip) {
      await otp.incrementIpDaily(ip);
    }

    try {
      await this.sms().sendSms(
        newPhone,
        `KoraLink: your number-change code is ${code}. If you did not request this, ignore this message.`,
      );
    } catch (err) {
      // No stale code left behind: the user retries with a clean slate and
      // the failure is observable (Sentry + Pino) — money-path discipline
      // applied to credential flows.
      await otp.deleteChangeOtp(newPhone);
      this.logger.error(
        { event: 'phone_change_sms_failed', new_phone: maskPhone(newPhone), err },
        'phone-change SMS dispatch failed; stored code rolled back',
      );
      Sentry.captureException(err, {
        tags: { scope: 'users.requestPhoneChange' },
      });
      throw new HttpException(
        'Could not send the verification SMS. Try again in a moment.',
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }

    this.logger.log(
      { event: 'phone_change_requested', user_id: userId },
      'phone-change OTP dispatched to the new number',
    );
    return { message: 'OTP sent to your new number.', cooldownSeconds: 60 };
  }

  async verifyPhoneChange(
    userId: string,
    newPhone: string,
    code: string,
  ): Promise<UpdatedProfile> {
    const actor = await this.getPhoneChangeActor(userId);

    if (actor.phone === newPhone) {
      throw new BadRequestException('This is already your phone number.');
    }

    // The verify body must match the number the code was dispatched to.
    // Without this, a code for phone A could be spent moving the account to
    // phone B (possession of A must prove possession of exactly A).
    const otp = this.otp();
    // Run-#53: atomic claim — inside the change lock the code is read AND
    // deleted, so two concurrent verifies can never both see the fresh code
    // (the old get→compare→delete double-spend: one code → two phone flips).
    // A missed claim (code already consumed/expired) falls through to the
    // lockout-aware 401 below; the constant-time compare kills the timing
    // side-channel the plain `!==` comparison had.
    const storedCode = await otp.claimChangeOtp(newPhone);
    if (!storedCode || !otpMatches(storedCode, code)) {
      // Distinguish lockout from a plain wrong/expired code (lockout throws
      // 429 WITHOUT charging further — the counter got them there).
      const fails = await otp.getFailCount(newPhone);
      if (fails >= OtpStoreService.FAIL_LIMIT) {
        throw new HttpException(
          {
            statusCode: HttpStatus.TOO_MANY_REQUESTS,
            message: 'Too many attempts. Try again later.',
            error: 'Too Many Requests',
          },
          HttpStatus.TOO_MANY_REQUESTS,
        );
      }
      // Run-#53: charge EVERY failed attempt, including a missed claim (code
      // expired / already consumed by a concurrent verify). The old
      // `if (storedCode)` guard let replay races brute-force the 6-digit
      // space with free attempts — the lockout never advanced. Mirrors the
      // login + email-verify flows, which charge on any miss.
      await otp.incrementFail(newPhone);
      throw new UnauthorizedException('Invalid or expired OTP.');
    }

    try {
      // Consume under the same change lock: the verified flip + code deletion
      // are atomic w.r.t. any concurrent verify for this number.
      await otp.consumeChangeOtp(newPhone, async () => {
        await this.db
          .update(users)
          .set(withTimestamp({ phone: newPhone }))
          .where(and(eq(users.id, userId), isNull(users.deleted_at)));
      });
    } catch (err) {
      // Race window: a signup took the number between request and verify
      // (PG 23505 on users.phone_unique) → same localized 409 shape as the
      // request-step pre-check. OTP is consumed either way (single use).
      if (
        err &&
        typeof err === 'object' &&
        (err as { code?: string }).code === '23505'
      ) {
        throw this.phoneTakenConflict();
      }
      throw err;
    }

    await otp.resetFails(newPhone);

    // Audit trail (verb added to ActivityVerb by migration 0037). No feed
    // fan-out — feed_items only materialize for templated social verbs.
    await this.db.insert(activities).values({
      actor_id: userId,
      verb: 'phone_changed',
      subject_id: userId,
    });

    this.logger.log(
      {
        event: 'phone_changed',
        user_id: userId,
        // Audit log carries the NEW number masked to last-4 only.
        new_phone_suffix: newPhone.slice(-4),
      },
      'user changed their phone number',
    );

    // Same projection as updateProfile — the PWA reconciles its caches with
    // one response shape. getProfile re-reads committed state (outside any
    // transaction) per the mutation-return contract.
    return this.getProfile(userId) as Promise<UpdatedProfile>;
  }

  /**
   * Update the authenticated user's push delivery preferences
   * (P1-20, run #13). Only the provided fields change. Returns the full
   * preference set so the client can reconcile its UI in one round-trip.
   *
   * P0-5 (run #28): also persists per-category mutes into
   * `user_notification_prefs`. Each `categoryMutes` key is a partial PATCH
   * (absent == leave the stored value alone). On read, missing rows default
   * to `muted: false` so a brand-new user sees an all-allowed response.
   */
  async updatePushPreferences(
    userId: string,
    dto: UpdatePushPreferencesDto,
  ) {
    const set: Record<string, unknown> = {};
    if (dto.pushMuted !== undefined) set.push_muted = dto.pushMuted;
    if (dto.emailMuted !== undefined) set.email_muted = dto.emailMuted; // P1-41 (run #35)
    if (dto.quietHoursEnabled !== undefined)
      set.quiet_hours_enabled = dto.quietHoursEnabled;
    if (dto.quietStartHour !== undefined)
      set.quiet_start_hour = dto.quietStartHour;
    if (dto.quietEndHour !== undefined) set.quiet_end_hour = dto.quietEndHour;

    if (Object.keys(set).length > 0) {
      await this.db
        .update(users)
        .set(withTimestamp(set))
        .where(eq(users.id, userId));
    }

    // Per-category mutes (P0-5). Upsert per key so a user can flip a single
    // category back to false without writing the other three. The category
    // is typed by the DTO so we can iterate the keys statically — no
    // user-supplied SQL ever touches the table.
    if (dto.categoryMutes) {
      const m = dto.categoryMutes;
      const pairs: { category: 'match' | 'chat' | 'promo' | 'system'; muted: boolean }[] = [];
      if (m.match !== undefined) pairs.push({ category: 'match', muted: m.match });
      if (m.chat !== undefined) pairs.push({ category: 'chat', muted: m.chat });
      if (m.promo !== undefined) pairs.push({ category: 'promo', muted: m.promo });
      if (m.system !== undefined) pairs.push({ category: 'system', muted: m.system });
      for (const { category, muted } of pairs) {
        await this.db
          .insert(user_notification_prefs)
          .values({ user_id: userId, category, muted })
          .onConflictDoUpdate({
            target: [user_notification_prefs.user_id, user_notification_prefs.category],
            set: withTimestamp({ muted }),
          });
      }
    }

    return this.getPushPreferences(userId);
  }

  /**
   * Read the authenticated user's full push preferences (P1-20 + P0-5).
   * Always returns the 4 category keys; missing rows default to `muted: false`
   * (the unmuted default — a brand-new user hasn't chosen yet).
   */
  async getPushPreferences(userId: string) {
    const [prefs] = await this.db
      .select({
        push_muted: users.push_muted,
        email_muted: users.email_muted,
        quiet_hours_enabled: users.quiet_hours_enabled,
        quiet_start_hour: users.quiet_start_hour,
        quiet_end_hour: users.quiet_end_hour,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!prefs) {
      throw new NotFoundException('User not found.');
    }

    const stored = await this.db
      .select({
        category: user_notification_prefs.category,
        muted: user_notification_prefs.muted,
      })
      .from(user_notification_prefs)
      .where(eq(user_notification_prefs.user_id, userId));

    const storedByCat: Record<string, boolean> = {};
    for (const row of stored) storedByCat[row.category] = row.muted;

    const categoryMutes = {
      match: storedByCat['match'] ?? false,
      chat: storedByCat['chat'] ?? false,
      promo: storedByCat['promo'] ?? false,
      system: storedByCat['system'] ?? false,
    };

    return { ...prefs, category_mutes: categoryMutes };
  }

  /**
   * Get a public user profile by ID — visible to any authenticated user.
   */
  async getPublicProfile(userId: string, currentUserId?: string) {
    const [user] = await this.db
      .select({
        id: users.id,
        full_name: users.full_name,
        handle: users.handle,
        avatar_url: users.avatar_url,
        preferred_position: users.preferred_position,
        // P1-39 (run #34): reputation visibility — the no-show count is already
        // tracked and admin-visible; expose it on the public profile so hosts
        // can screen joiners. Screening/penalties remain a product decision.
        no_show_count: users.no_show_count,
      })
      .from(users)
      .where(
        // P1-35 (run #31): a soft-deleted user's public profile must 404.
        // Migration 0031's contract says deleted users vanish from search
        // AND public profile; searchUsers got the filter in run #29, this
        // call site was missed (Reviewer A run #31, CRITICAL C2).
        and(eq(users.id, userId), isNull(users.deleted_at)),
      )
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    const pom_count = await this.getPomCount(userId);

    // Same completed-games-only rule as getStats (owner directive 2026-09-10):
    // a game counts as played ONLY when matches.status = 'Completed'. Matches
    // that were never played, were cancelled, or get cancelled at any later
    // point (e.g. via an admin-resolved not-played report) never count —
    // the count is computed live from status, so nothing to backfill.
    const [{ games_played, no_show_count }] = await this.db
      .select({
        games_played: sql<number>`COUNT(*)::int`,
        // Same query, second aggregate: completed-game no-shows for this user
        // (P1-39 reputation visibility). The completed-only join also makes
        // this match its documented contract — no-shows inside cancelled or
        // never-played matches no longer pollute the count.
        no_show_count: sql<number>`COUNT(*) FILTER (WHERE ${match_players.no_show} = true)::int`,
      })
      .from(match_players)
      .innerJoin(matches, eq(matches.id, match_players.match_id))
      .where(and(eq(match_players.user_id, userId), eq(matches.status, 'Completed')));

    const [counts] = (await this.db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM ${follows} WHERE following_id = ${userId}::text) AS followers_count,
        (SELECT COUNT(*)::int FROM ${follows} WHERE follower_id = ${userId}::text) AS following_count
    `)) as unknown as Array<{ followers_count: number; following_count: number }>;

    let isFollowing = false;
    if (currentUserId) {
      const [followRow] = await this.db
        .select({ id: follows.id })
        .from(follows)
        .where(and(eq(follows.follower_id, currentUserId), eq(follows.following_id, userId)))
        .limit(1);
      isFollowing = !!followRow;
    }

    return {
      id: user.id,
      full_name: user.full_name,
      handle: user.handle,
      avatar_url: user.avatar_url,
      preferred_position: user.preferred_position,
      pom_count,
      games_played,
      no_show_count: no_show_count ?? 0,
      isFollowing,
      followersCount: counts?.followers_count ?? 0,
      followingCount: counts?.following_count ?? 0,
    };
  }

  /**
   * Search users by name or handle.
   * P0-6 (run #29): also filter out soft-deleted and banned users.
   * Soft-deleted accounts must not appear in search results; banned
   * accounts (P2-14 prior bug) must not either.
   */
  async searchUsers(query: string) {
    if (!query || query.trim().length < 2) {
      return [];
    }

    const q = '%' + escapeLikePattern(query.trim()) + '%';
    return this.db
      .select({
        id: users.id,
        full_name: users.full_name,
        handle: users.handle,
        avatar_url: users.avatar_url,
        preferred_position: users.preferred_position,
      })
      .from(users)
      .where(
        and(
          isNull(users.deleted_at),
          isNull(users.banned_at),
          sql`(${users.full_name} ILIKE ${q} ESCAPE '\\' OR ${users.handle} ILIKE ${q} ESCAPE '\\')`,
        ),
      )
      .limit(20);
  }

  // ────────────────────────────────────────────────────────────────────
  // P0-6 (run #29): PDPL account-delete + restore + data-export.
  // ────────────────────────────────────────────────────────────────────

  /**
   * Soft-delete the authenticated user. Idempotent (a second call returns
   * the existing deleted_at). Effects:
   *   - `users.deleted_at` set to now()
   *   - `push_subscriptions` rows dropped (push can't reach a deactivated
   *     user; the FK is CASCADE so this is automatic — explicit
   *     `delete()` here is just defense-in-depth)
   *   - Issues a `purpose: 'restore'` JWT the PWA can present to
   *     /users/me/restore inside the 30-day grace window. Returned in
   *     `restore_token` for the client to persist (Zustand + localStorage).
   *   - All other rows (transactions, activities, reports, disputes)
   *     are RETAINED — the financial audit trail must survive per PDPL.
   */
  async softDelete(userId: string) {
    const [existing] = await this.db
      .select({
        id: users.id,
        phone: users.phone,
        role: users.role,
        deleted_at: users.deleted_at,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('User not found.');
    }

    // Idempotent: a second call returns the existing deleted_at.
    if (existing.deleted_at) {
      // A-I4 (run #31, Reviewer A): anchor the re-signed token's expiry to
      // purge_at, NOT to now — a second DELETE on day 29 previously minted
      // a fresh 31-day token that outlived the purge deadline by 30 days.
      // The strategy's signed-`iat` window check remains the outer bound;
      // this JWT exp is the tighter one.
      const purgeAt = new Date(existing.deleted_at.getTime() + PDPL_GRACE_DAYS * 86_400_000);
      const remainingSec = Math.floor((purgeAt.getTime() - Date.now()) / 1000);
      const restore_token = this.jwt.sign(
        {
          sub: existing.id,
          phone: existing.phone,
          role: existing.role,
          purpose: 'restore',
        },
        // Never negative (jwt.sign throws): a floor of 1h is harmless —
        // the strategy window check rejects expired-window restores anyway.
        { expiresIn: Math.max(remainingSec, 3600) },
      );
      return {
        deleted_at: existing.deleted_at,
        purge_at: purgeAt,
        restore_token,
      };
    }

    const [updated] = await this.db
      .update(users)
      .set(
        withTimestamp({
          deleted_at: new Date(),
          // D-20261208-02 (run #261): the subscribe-feed capability dies with
          // the account — a deactivated user's calendar app must start 404ing.
          calendar_token: null,
        }),
      )
      .where(eq(users.id, userId))
      .returning({ deleted_at: users.deleted_at });

    if (!updated || !updated.deleted_at) {
      throw new NotFoundException('User not found.');
    }

    // Defense in depth: the push_subscriptions FK is CASCADE so the row
    // is removed automatically when the user is hard-purged, but a soft
    // delete doesn't trigger CASCADE. We delete explicitly so a deactivated
    // user stops receiving pushes immediately.
    await this.db.delete(push_subscriptions).where(eq(push_subscriptions.user_id, userId));

    // P1-41 (run #35): PDPL deletion-confirmation email (E15). Best-effort
    // fire-and-forget; the mailer's suppression skips users without a
    // verified email (ghosts can never be addressed — purge nulls it).
    if (this.mailer) {
      this.mailer
        .sendToUsers([userId], 'account_deletion')
        // P2-169 (run #115): logged + Sentry'd, not swallowed.
        .catch((err: unknown) =>
          reportFanOutError('users.deletion-email', err),
        );
    }

    const restore_token = this.jwt.sign(
      {
        sub: existing.id,
        phone: existing.phone,
        role: existing.role,
        purpose: 'restore',
      },
      { expiresIn: `${PDPL_GRACE_DAYS + 1}d` },
    );

    return {
      deleted_at: updated.deleted_at,
      purge_at: new Date(updated.deleted_at.getTime() + PDPL_GRACE_DAYS * 86_400_000),
      restore_token,
    };
  }

  /**
   * Restore a soft-deleted user inside the 30-day grace window.
   * Idempotent: calling on an active user is a no-op (returns the
   * current profile). Calling past the grace window throws
   * GoneException (410) — the user is permanently anonymized.
   *
   * The restore token has `purpose: 'restore'` which the JWT strategy
   * accepts even when the user is soft-deleted. Once we null
   * `deleted_at`, the next regular call passes normally.
   */
  async restoreUser(userId: string) {
    const [existing] = await this.db
      .select({
        id: users.id,
        deleted_at: users.deleted_at,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!existing) {
      throw new NotFoundException('User not found.');
    }

    if (!existing.deleted_at) {
      // Idempotent no-op — the user is already active.
      return this.getProfile(userId);
    }

    const ageMs = Date.now() - existing.deleted_at.getTime();
    if (ageMs > PDPL_GRACE_DAYS * 86_400_000) {
      throw new BadRequestException(
        'Restore window expired. The account is permanently scheduled for deletion.',
      );
    }

    // Run #181 (Reviewer A I-1): the age check above runs on an UNLOCKED read —
    // a concurrent deleteMyAccount() between that read and this UPDATE could
    // resurrect an account that just re-entered the deletion window. The clear
    // is therefore a guarded conditional write (same status-predicate discipline
    // as every other lifecycle transition in this codebase): it only fires while
    // the row is STILL deleted. 0 rows = the race happened → re-read and map.
    const restored = await this.db
      .update(users)
      .set(withTimestamp({ deleted_at: null }))
      .where(and(eq(users.id, userId), isNotNull(users.deleted_at)))
      .returning({ deleted_at: users.deleted_at });

    if (!restored.length) {
      // Someone cleared (or never had) deleted_at after our read — or the row
      // was deleted again in between. Distinguish idempotent no-op from a
      // genuine re-deletion race.
      const [current] = await this.db
        .select({ deleted_at: users.deleted_at })
        .from(users)
        .where(eq(users.id, userId))
        .limit(1);
      if (!current) {
        throw new NotFoundException('User not found.');
      }
      if (!current.deleted_at) {
        // Idempotent no-op — the user is already active.
        return this.getProfile(userId);
      }
      // deleted again mid-restore: recompute the window honestly.
      const reAgeMs = Date.now() - current.deleted_at.getTime();
      if (reAgeMs > PDPL_GRACE_DAYS * 86_400_000) {
        throw new BadRequestException(
          'Restore window expired. The account is permanently scheduled for deletion.',
        );
      }
      throw new ConflictException(
        'Account was deleted again during restore — ask the player to restore once more.',
      );
    }

    // Re-read populated profile OUTSIDE the update (contract §2).
    return this.getProfile(userId);
  }

  /**
   * Export the authenticated user's data as a JSON envelope of the
   * 7 (well, 8) PDPL data groups. Returns:
   *   { exportedAt, profile, matches, wallet, transactions,
   *     disputes, reports, activities, push_subscriptions }
   *
   * Redaction rules:
   *   - profile: drops `verification_status` (admin-internal)
   *   - push_subscriptions: replaces p256dh/auth/endpoint raw crypto
   *     with a metadata-only summary (the PWA may delete its own
   *     subscriptions via the existing DELETE endpoint, but the export
   *     never leaks the device secrets)
   *   - activities: each row carries a resolved `subject` (when the
   *     subject_id points to a match/user, resolve to a label; else
   *     redact to `null` + a `kind` hint)
   *   - transactions: amount + type + reference_type + reference_id
   *     only; idempotency_key dropped (internal implementation detail)
   */
  async exportUserData(userId: string) {
    const [user] = await this.db
      .select({
        id: users.id,
        phone: users.phone,
        full_name: users.full_name,
        handle: users.handle,
        avatar_url: users.avatar_url,
        preferred_location: users.preferred_location,
        preferred_position: users.preferred_position,
        role: users.role,
        home_lat: users.home_lat,
        home_lng: users.home_lng,
        karma_score: users.karma_score,
        no_show_count: users.no_show_count,
        push_muted: users.push_muted,
        email: users.email,
        email_muted: users.email_muted,
        email_verified_at: users.email_verified_at,
        quiet_hours_enabled: users.quiet_hours_enabled,
        quiet_start_hour: users.quiet_start_hour,
        quiet_end_hour: users.quiet_end_hour,
        created_at: users.created_at,
      })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);

    if (!user) {
      throw new NotFoundException('User not found.');
    }

    // Profile (redacted). `verification_status`, `banned_at`,
    // `suspended_until` are admin-internal — not exported to self.
    const profile = {
      id: user.id,
      phone: user.phone,
      full_name: user.full_name,
      handle: user.handle,
      avatar_url: user.avatar_url,
      preferred_location: user.preferred_location,
      preferred_position: user.preferred_position,
      role: user.role,
      home_lat: user.home_lat,
      home_lng: user.home_lng,
      karma_score: user.karma_score,
      no_show_count: user.no_show_count,
      push_muted: user.push_muted,
      email: user.email,
      email_muted: user.email_muted,
      email_verified_at: user.email_verified_at,
      quiet_hours_enabled: user.quiet_hours_enabled,
      quiet_start_hour: user.quiet_start_hour,
      quiet_end_hour: user.quiet_end_hour,
      created_at: user.created_at,
    };

    // Matches (hosting + joined). Same projection as `getMyMatches` for
    // the joined side; add a separate `hosted` slice via the host_id
    // relation so a user sees matches they created but never joined
    // (cancelled/scheduled/etc.).
    //
    // Note: `match_players` has no `joined_at` column (the schema
    // models `created_at` on the table, but the column isn't there in
    // the live DB). Strip it from the SELECT to keep this query
    // additive-only.
    const [joinedRows, hostedRows] = await Promise.all([
      this.db.execute(sql`
        SELECT
          m.id, m.title, m.match_type, m.status, m.scheduled_at,
          m.duration_mins, m.max_players, m.price_per_player::float AS price_per_player,
          m.visibility, p.name AS pitch_name, p.size AS pitch_size, p.surface_type AS pitch_surface,
          v.name AS venue_name, v.city AS venue_city,
          mp.is_host, mp.team
        FROM match_players mp
        INNER JOIN matches m ON m.id = mp.match_id
        INNER JOIN pitches p ON p.id = m.pitch_id
        INNER JOIN venues v ON v.id = p.venue_id
        WHERE mp.user_id = ${userId}
        ORDER BY m.scheduled_at DESC
      `),
      this.db.execute(sql`
        SELECT
          m.id, m.title, m.match_type, m.status, m.scheduled_at,
          m.duration_mins, m.max_players, m.price_per_player::float AS price_per_player,
          m.visibility, p.name AS pitch_name, p.size AS pitch_size, p.surface_type AS pitch_surface,
          v.name AS venue_name, v.city AS venue_city
        FROM matches m
        INNER JOIN pitches p ON p.id = m.pitch_id
        INNER JOIN venues v ON v.id = p.venue_id
        WHERE m.host_id = ${userId}
          AND m.id NOT IN (SELECT match_id FROM match_players WHERE user_id = ${userId})
        ORDER BY m.scheduled_at DESC
      `),
    ]);

    const matches = {
      joined: (joinedRows as unknown as Array<Record<string, unknown>>).map((r) => ({
        id: r.id,
        title: r.title,
        match_type: r.match_type,
        status: r.status,
        scheduled_at: r.scheduled_at,
        duration_mins: r.duration_mins,
        max_players: r.max_players,
        price_per_player: r.price_per_player,
        visibility: r.visibility,
        pitch_name: r.pitch_name,
        pitch_size: r.pitch_size,
        pitch_surface: r.pitch_surface,
        venue_name: r.venue_name,
        venue_city: r.venue_city,
        is_host: r.is_host,
        team: r.team,
      })),
      hosted: (hostedRows as unknown as Array<Record<string, unknown>>).map((r) => ({
        id: r.id,
        title: r.title,
        match_type: r.match_type,
        status: r.status,
        scheduled_at: r.scheduled_at,
        duration_mins: r.duration_mins,
        max_players: r.max_players,
        price_per_player: r.price_per_player,
        visibility: r.visibility,
        pitch_name: r.pitch_name,
        pitch_size: r.pitch_size,
        pitch_surface: r.pitch_surface,
        venue_name: r.venue_name,
        venue_city: r.venue_city,
      })),
    };

    // Wallet (current balance) + transactions (full ledger).
    const [walletRow] = await this.db
      .select({ balance: users.wallet_balance })
      .from(users)
      .where(eq(users.id, userId))
      .limit(1);
    const wallet = { balance: walletRow?.balance ?? '0' };

    const txnRows = await this.db
      .select({
        id: transactions.id,
        type: transactions.type,
        amount: transactions.amount,
        reference_type: transactions.reference_type,
        reference_id: transactions.reference_id,
        status: transactions.status,
        created_at: transactions.created_at,
      })
      .from(transactions)
      .where(eq(transactions.user_id, userId))
      .orderBy(sql`${transactions.created_at} DESC`);

    // Disputes (filed by user) — use `decision` (not `resolution` as on
    // reports). The schema models a decision text — what an admin wrote
    // when they resolved/closed the dispute.
    const disputeRows = await this.db
      .select({
        id: disputes.id,
        match_id: disputes.match_id,
        type: disputes.type,
        status: disputes.status,
        decision: disputes.decision,
        created_at: disputes.created_at,
      })
      .from(disputes)
      .where(eq(disputes.reporter_id, userId))
      .orderBy(sql`${disputes.created_at} DESC`);

    // Reports (filed by user) — `resolution` + `resolved_at` available.
    const reportRows = await this.db
      .select({
        id: reports.id,
        subject_type: reports.subject_type,
        subject_id: reports.subject_id,
        reason: reports.reason,
        status: reports.status,
        resolution: reports.resolution,
        resolved_at: reports.resolved_at,
        created_at: reports.created_at,
      })
      .from(reports)
      .where(eq(reports.reporter_id, userId))
      .orderBy(sql`${reports.created_at} DESC`);

    // Activities (verbs involving the user) — `actor_id` only (no
    // `target_user_id` column exists). Redact opaque subject_id refs:
    // a subject_id is a varchar(36) that could point to a match OR
    // another user; resolve when possible.
    const activityRows = await this.db
      .select({
        id: activities.id,
        verb: activities.verb,
        match_id: activities.match_id,
        subject_id: activities.subject_id,
        created_at: activities.created_at,
      })
      .from(activities)
      .where(eq(activities.actor_id, userId))
      .orderBy(sql`${activities.created_at} DESC`);

    // Push subscriptions — redacted (no device crypto).
    const pushRows = await this.db
      .select({
        id: push_subscriptions.id,
        locale: push_subscriptions.locale,
        user_agent: push_subscriptions.user_agent,
        created_at: push_subscriptions.created_at,
        updated_at: push_subscriptions.updated_at,
      })
      .from(push_subscriptions)
      .where(eq(push_subscriptions.user_id, userId));

    // D-20261204-03: the privacy notice promises the user's OWN authored
    // content in the export — their match-lobby messages, personal (DM)
    // messages and venue reviews. Scope is deliberately own-authored only:
    // other players' messages inside the same lobbies/conversations are
    // third-party personal data and stay out of the file.
    const matchMessageRows = await this.db
      .select({
        id: match_messages.id,
        match_id: match_messages.match_id,
        content: match_messages.content,
        created_at: match_messages.created_at,
      })
      .from(match_messages)
      .where(eq(match_messages.user_id, userId))
      // Sanity cap (PR-Agent #347 r2 MINOR): a PDPL export is one user's OWN
      // messages — 5k rows ≈ a few MB of JSON at the extreme; a bound keeps
      // the response well-behaved without breaking rights compliance.
      .orderBy(sql`${match_messages.created_at} DESC`)
      .limit(5000);

    const personalMessageRows = await this.db
      .select({
        id: personal_messages.id,
        conversation_id: personal_messages.conversation_id,
        content: personal_messages.content,
        created_at: personal_messages.created_at,
      })
      .from(personal_messages)
      .where(eq(personal_messages.sender_id, userId))
      .orderBy(sql`${personal_messages.created_at} DESC`)
      .limit(5000);

    const venueReviewRows = await this.db
      .select({
        id: venue_reviews.id,
        venue_id: venue_reviews.venue_id,
        match_id: venue_reviews.match_id,
        rating: venue_reviews.rating,
        comment: venue_reviews.comment,
        hidden_at: venue_reviews.hidden_at,
        created_at: venue_reviews.created_at,
      })
      .from(venue_reviews)
      .where(eq(venue_reviews.user_id, userId))
      .orderBy(sql`${venue_reviews.created_at} DESC`)
      .limit(1000);

    return {
      exportedAt: new Date().toISOString(),
      schemaVersion: 2,
      profile,
      matches,
      match_messages: matchMessageRows,
      personal_messages: personalMessageRows,
      venue_reviews: venueReviewRows,
      wallet,
      transactions: txnRows,
      disputes: disputeRows,
      reports: reportRows,
      activities: activityRows,
      push_subscriptions: pushRows,
    };
  }

  /**
   * P0-6 (run #30): hard-purge users past their 30-day PDPL grace window.
   *
   * Anonymizes the user row in place (does NOT DELETE the row — the
   * transactions FK is RESTRICT per migration 0031, so a hard DELETE
   * would break the financial audit trail).
   *
   * - phone → 'purged-<short-id>' (a deterministic but unique placeholder
   *   that fits the varchar(20) column; the last 12 chars of the UUID are
   *   enough to keep the unique-phone constraint satisfied).
   * - full_name → 'Deleted User'
   * - handle → NULL
   * - avatar_url → NULL
   * - home_lat/home_lng → NULL
   * - preferred_location/position → NULL
   * - banned_at/suspended_until → NULL
   * - verification_status → 'pending' (the only safe default)
   * - deleted_at → NOW() (refresh so a re-trigger doesn't fire on the
   *   same row again — the WHERE clause matches `deleted_at < NOW() - 30d`,
   *   so a freshly-refreshed deleted_at is excluded from the next tick)
   *
   * Returns the count of anonymized rows.
   *
   * Idempotent: a row already anonymized has phone='purged-...' and
   * `deleted_at < now() - 30d` still matches → re-purging it sets
   * deleted_at=NOW() (idempotent), name='Deleted User' (idempotent), etc.
   * Side effects are minimal.
   */
  async purgeExpiredAccounts(): Promise<number> {
    // Run #31 resume hardening (Reviewer A I3 follow-up): the anonymizing
    // UPDATE and the push-subscription DELETE are one atomic unit. Before
    // this wrap, a crash between the two statements left push subscriptions
    // permanently pointing at an ANONYMIZED user row (the UPDATE had already
    // committed; the retry's WHERE `deleted_at < NOW() - 30d` never re-matches
    // because deleted_at was refreshed) — the ghost would keep receiving
    // pushes forever, violating migration 0031's erasure promise.
    //
    // D-20261204-03: the privacy notice promises the avatar FILE is deleted
    // too — metadata-only deletion left the object in storage forever. The
    // pre-update SELECT snapshots the managed avatar paths (inside the tx,
    // BEFORE the UPDATE nulls avatar_url), and the objects are deleted
    // best-effort AFTER the tx commits (storage I/O must not extend the DB
    // tx; StorageService.deleteAvatar is already no-op-safe when storage env
    // is incomplete and swallows object errors — a failed delete degrades to
    // the old behavior plus a warning log, never fails the purge).
    const txResult = await this.db.transaction(async (tx) => {
      const candidates = await tx
        .select({ id: users.id, avatar_url: users.avatar_url })
        .from(users)
        .where(
          and(
            isNotNull(users.deleted_at),
            lt(users.deleted_at, sql`NOW() - INTERVAL '${sql.raw(String(PDPL_GRACE_DAYS))} days'`),
          ),
        );

      const purged = await tx
        .update(users)
        .set({
          phone: sql`('purged-' || RIGHT(${users.id}, 12))`,
          full_name: 'Deleted User',
          handle: null,
          avatar_url: null,
          home_lat: null,
          home_lng: null,
          preferred_location: null,
          preferred_position: null,
          banned_at: null,
          suspended_until: null,
          // D-20261208-02 (run #261): erasure also kills the calendar-feed
          // capability — a purged ghost's token must never resolve again.
          calendar_token: null,
          // P1-41 (run #35): the email columns ARE PII — erase them with the
          // rest of the identity so a purged ghost can never be addressed.
          email: null,
          email_verified_at: null,
          verification_status: 'pending',
          deleted_at: sql`NOW()`,
          updated_at: new Date(),
        })
        .where(
          and(
            isNotNull(users.deleted_at),
            lt(users.deleted_at, sql`NOW() - INTERVAL '${sql.raw(String(PDPL_GRACE_DAYS))} days'`),
          ),
        )
        .returning({ id: users.id });

      // I3 (Reviewer A run #31): push subscriptions re-created during the
      // grace window survive the users-row anonymization — CASCADE never
      // fires because the user row is only anonymized, never deleted (the
      // transactions FK is RESTRICT per migration 0031). Delete them in the
      // SAME tx so the anonymized ghost receives no further pushes, as
      // migration 0031's docs promise ("we DELETE the push_subscriptions
      // row in the purge job").
      if (purged.length > 0) {
        await tx
          .delete(push_subscriptions)
          .where(inArray(push_subscriptions.user_id, purged.map((p) => p.id)));
      }

      return { purged, candidates };
    });

    // After commit: delete the stored avatar objects for the users the UPDATE
    // ACTUALLY purged (intersection with `purged` — PR-Agent #347 r2
    // IMPORTANT: deriving from the `candidates` snapshot alone races a
    // concurrent deleted_at refresh committed between the two statements
    // under READ COMMITTED, which could delete the file of a RESTORED user.
    // Deletions ⊆ purged ids makes that impossible; a user who became
    // eligible mid-window keeps their file until the next tick — acceptable,
    // the 30-day grace dwarfs the 5h scheduler period).
    // Own-path guard mirrors MediaService's upload cleanup (`/media/avatars/
    // <userId>/` prefix + the shared managed-path charset/no-dot-dot rule —
    // StorageService.deleteAvatar also rejects '..' keys: caller-side
    // defense-in-depth).
    if (this.storage) {
      const purgedIds = new Set(txResult.purged.map((p) => p.id));
      for (const c of txResult.candidates) {
        if (!purgedIds.has(c.id)) continue;
        if (!c.avatar_url) continue;
        if (!c.avatar_url.startsWith(`/media/avatars/${c.id}/`)) continue;
        if (!this.storage.isManagedAvatarPath(c.avatar_url)) continue;
        try {
          await this.storage.deleteAvatar(c.avatar_url);
        } catch (err) {
          this.logger.warn(
            `purge avatar delete failed (best-effort) userId=${c.id}: ${(err as Error).message}`,
          );
        }
      }
    }

    return txResult.purged.length;
  }
}
