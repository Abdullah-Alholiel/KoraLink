import { BadRequestException, Injectable, Inject, Optional, forwardRef } from '@nestjs/common';
import { eq, inArray, and, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import {
  activities,
  feed_items,
  follows,
  users,
  matches,
  pitches,
  venues,
} from '../../database/schema';
import { RealtimeService } from '../gateway/realtime.service';
import { reportFanOutError } from '../../common/utils/fanout';
import { MailerService } from '../mailer/mailer.service';
import { EMAIL_ACTIVITY_VERBS, MailTemplateKey } from '../mailer/mailer.copy';

type DB = PostgresJsDatabase<typeof schema>;

export type ActivityVerb =
  | 'created_match'
  | 'joined_match'
  | 'followed'
  | 'messaged'
  | 'pom_decided'
  // ── Admin→player (ops console actions) ──
  | 'dispute_resolved'
  | 'dispute_rejected'
  | 'wallet_refunded'
  | 'match_cancelled_admin'
  | 'account_suspended'
  | 'account_banned'
  | 'account_unbanned'
  | 'no_show_marked'
  // ── Underfill protection (system→host / system→players) ──
  | 'host_underfilled_nudge'
  // ── Host moderation ──
  | 'player_removed'
  | 'match_auto_cancelled'
  // ── Moderation closure (system→reporter) ──
  | 'report_resolved'
  // ── Host scheduling ──
  | 'match_rescheduled'
  // ── Waitlist (P1-17) ──
  | 'waitlist_promoted'
  // Run #200 (P2-347): paid-backfill skip tells the evicted head they're out.
  | 'waitlist_removed'
  // ── Admin ownership transfer (admin-ux-overhaul slice 4) ──
  | 'venue_ownership_added'
  | 'venue_ownership_removed'
  // ── Partner money flows (P1-67, run #141): settlement paid → venue owner ──
  | 'payout_paid'
  // ── Ops broadcast (P1-45, run #249 — D-20261202-01 admin push composer) ──
  | 'broadcast_sent';

/** Verbs that appear in the bell (directed notifications), not just the feed. */
const DIRECTED_VERBS = [
  'followed',
  'messaged',
  'pom_decided',
  'dispute_resolved',
  'dispute_rejected',
  'wallet_refunded',
  'match_cancelled_admin',
  'account_suspended',
  'account_banned',
  'account_unbanned',
  'no_show_marked',
  'host_underfilled_nudge',
  'player_removed',
  'match_auto_cancelled',
  'report_resolved',
  'match_rescheduled',
  'waitlist_promoted',
  // Run #201 (P2-348): the eviction bell row (PR #239) was written but never
  // returned — DIRECTED_VERBS gates both bell queries + ranking.
  'waitlist_removed',
  'payout_paid',
  // ── Ops broadcast (P1-45, run #249): composer bell rows are directed ──
  'broadcast_sent',
] as const;

/** Raw SQL list for `verb = ANY(...)` filters below (compile-time constant — no injection). */
const DIRECTED_VERBS_SQL = `ARRAY['${DIRECTED_VERBS.join("','")}']::"ActivityVerb"[]`;

interface RecordParams {
  actorId: string;
  verb: ActivityVerb;
  matchId?: string;
  subjectId?: string;
  recipients: string[];
  /** When true (default), the actor is excluded from their own feed item. */
  excludeActor?: boolean;
  /**
   * P1-45 (run #249): optional payload snapshot stored on the activities row
   * (broadcasts: {audience, venueId?, title, body, recipients, delivered,
   * failed}); every other verb omits it (column stays NULL).
   */
  content?: Record<string, unknown>;
}

export interface FeedItem {
  id: string;
  verb: ActivityVerb;
  actor: { id: string; name: string; handle: string | null; avatarUrl: string | null };
  match: { id: string; title: string; venueName: string | null; scheduledAt: Date | null } | null;
  subjectUserId: string | null;
  isRead: boolean;
  createdAt: Date;
  /** P1-45 (run #249): broadcast payload snapshot — broadcast_sent rows only. */
  content?: { title?: string; body?: string; audience?: string } | null;
}

/** Fan-out write chunk (run #250): keeps each INSERT far under PG's 65,535 bind ceiling. */
const FEED_CHUNK = 5000;
/** Unread-count read chunk (run #250): bounds the per-chunk inArray size. */
const UNREAD_CHUNK = 1000;

@Injectable()
export class ActivitiesService {
  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    @Optional() @Inject(forwardRef(() => RealtimeService))
    private readonly realtime?: RealtimeService,
    @Optional() @Inject(forwardRef(() => MailerService))
    private readonly mailer?: MailerService,
  ) {}

  /**
   * Single choke point for recording an activity and fanning it out to
   * recipients' feed items (fan-out on write — fast reads at scale).
   * Deduplicates recipients and excludes the actor. No-ops when empty.
   * Also emits a `notification` WS event to each recipient's personal room.
   */
  async record(params: RecordParams): Promise<{ activityId: string; createdAt: Date } | null> {
    const { excludeActor = true } = params;
    let recipients = [...new Set(params.recipients)].filter(
      (r) => r && (excludeActor ? r !== params.actorId : true),
    );
    // HARD RULE: a host who marks a player no-show never receives the
    // "you were marked" notification himself — even when the marked target IS
    // the host (self-mark). This choke-point guards every call site.
    if (params.verb === 'no_show_marked') {
      recipients = recipients.filter((r) => r !== params.actorId);
    }
    if (recipients.length === 0) return null;

    const [activity] = await this.db
      .insert(activities)
      .values({
        actor_id: params.actorId,
        verb: params.verb,
        match_id: params.matchId ?? null,
        subject_id: params.subjectId ?? null,
        // P1-45 (run #249): broadcasts snapshot {title, body, audience,
        // delivery stats} here; every other verb leaves it NULL.
        content: params.content ?? null,
      })
      .returning({ id: activities.id, created_at: activities.created_at });

    // Chunked fan-out write (run #250, PR #331 review): one INSERT with
    // 2 bind params/row hits PG's 65,535-param ceiling at ~32.7k recipients
    // (broadcast "all users") — the push would already be out and the API
    // would 500, inviting a duplicate re-send. Batches of 5,000 rows keep
    // every statement at ~10k binds; small verbs (join/leave) take ONE batch.
    for (let i = 0; i < recipients.length; i += FEED_CHUNK) {
      await this.db.insert(feed_items).values(
        recipients.slice(i, i + FEED_CHUNK).map((recipientId) => ({
          recipient_id: recipientId,
          activity_id: activity.id,
        })),
      );
    }

    // Real-time fan-out: push a notification event to each recipient.
    // Fire-and-forget — delivery failure never breaks the recording.
    try {
      await this.emitNotifications(recipients, {
        id: activity.id,
        verb: params.verb,
        createdAt: activity.created_at,
        actorId: params.actorId,
        matchId: params.matchId ?? null,
      });
    } catch {
      // swallow — WS is best-effort
    }

    // P1-41 (run #35): transactional email mirror. Fire-and-forget (never
    // awaits, never throws into the caller) to exactly the recipients whose
    // verb is transactional — chat/social verbs (messaged, created_match,
    // joined_match, followed) deliberately do NOT email. Suppression
    // (verified/muted/ghost) is resolved inside the mailer. Even a HUNG
    // transport cannot block record(): the whole loop is deferred + caught.
    if (EMAIL_ACTIVITY_VERBS.has(params.verb) && this.mailer) {
      const mailer = this.mailer;
      queueMicrotask(() => {
        mailer
          .sendToUsers(recipients, params.verb as MailTemplateKey, {}, {
            matchId: params.matchId ?? undefined,
          })
          // P2-169 (run #115): logged + Sentry'd, not swallowed.
          .catch((err: unknown) =>
            reportFanOutError('activities.queue-email', err),
          );
      });
    }

    return { activityId: activity.id, createdAt: activity.created_at };
  }

  /** Push `notification` + authoritative unread count to user rooms. */
  private async emitNotifications(
    recipients: string[],
    base: { id: string; verb: ActivityVerb; createdAt: Date; actorId: string; matchId: string | null },
  ): Promise<void> {
    if (!this.realtime) return;

    const [actor] = await this.db
      .select({
        id: users.id,
        full_name: users.full_name,
        avatar_url: users.avatar_url,
      })
      .from(users)
      .where(eq(users.id, base.actorId))
      .limit(1);

    // Chunked unread-count read (run #250): inArray over EVERY recipient of
    // a broadcast-sized fan-out is one unbounded query; per-chunk reads
    // bound it (union'd into the same map).
    const byUser = new Map<string, number>();
    for (let i = 0; i < recipients.length; i += UNREAD_CHUNK) {
      const part = recipients.slice(i, i + UNREAD_CHUNK);
      const unreadCounts = await this.db
        .select({
          recipient_id: feed_items.recipient_id,
          count: sql<number>`COUNT(*)::int`,
        })
        .from(feed_items)
        .where(
          and(
            inArray(feed_items.recipient_id, part),
            eq(feed_items.is_read, false),
          ),
        )
        .groupBy(feed_items.recipient_id);
      for (const r of unreadCounts) byUser.set(r.recipient_id, r.count);
    }
    for (const userId of recipients) {
      this.realtime.emitToUser(userId, 'notification', {
        id: base.id,
        verb: base.verb,
        createdAt: base.createdAt,
        actor: actor
          ? { id: actor.id, name: actor.full_name, avatarUrl: actor.avatar_url }
          : null,
        matchId: base.matchId,
        unreadCount: byUser.get(userId) ?? 0,
      });
    }
  }

  /** Unread DIRECTED notification count (drives the bell badge). */
  async getUnreadNotificationCount(userId: string): Promise<number> {
    const [row] = (await this.db.execute(sql`
      SELECT COUNT(*)::int AS n
      FROM ${feed_items} fi
      INNER JOIN ${activities} a ON a.id = fi.activity_id
      LEFT JOIN ${matches} m ON m.id = a.match_id
      WHERE fi.recipient_id = ${userId}::text
        AND fi.is_read = FALSE
        AND (
          a.verb = ANY(${sql.raw(DIRECTED_VERBS_SQL)})
          OR (a.verb = 'joined_match' AND m.host_id = ${userId}::text)
        )
    `)) as unknown as Array<{ n: number }>;
    return row?.n ?? 0;
  }

  async getFeed(userId: string, page = 1, perPage = 20) {
    return this.queryFeed(userId, 'all', page, perPage);
  }

  async getNotifications(
    userId: string,
    page = 1,
    perPage = 20,
    /** P2-455 (run #262): 'broadcast' narrows the directed feed to announcements. */
    verbFilter?: 'broadcast',
  ) {
    if (verbFilter !== undefined && verbFilter !== 'broadcast') {
      // Whitelist guard (mirrors the controller check — the service is also
      // called internally; never let an unknown value widen the query).
      throw new BadRequestException('Unsupported verb filter. Supported: broadcast.');
    }
    return this.queryFeed(userId, 'directed', page, perPage, verbFilter);
  }

  private async queryFeed(
    userId: string,
    filter: 'all' | 'directed',
    page: number,
    perPage: number,
    verbFilter?: 'broadcast',
  ) {
    const offset = (Math.max(1, page) - 1) * Math.min(100, Math.max(1, perPage));

    const directedClause =
      filter === 'directed'
        ? sql`AND (
            a.verb = ANY(${sql.raw(DIRECTED_VERBS_SQL)})
            OR (a.verb = 'joined_match' AND m.host_id = ${userId}::text)
          )`
        : sql``;

    // P2-455 (run #262): additive predicate — announcements = the
    // broadcast_sent subset of the directed feed. ANDed, never a
    // short-circuit of the directed/status clauses (venue-feed rule).
    const verbClause =
      verbFilter === 'broadcast' ? sql`AND a.verb = 'broadcast_sent'` : sql``;

    const rows = await this.db.execute(sql`
      SELECT
        fi.id,
        fi.is_read,
        a.id      AS activity_id,
        a.verb,
        a.match_id,
        a.subject_id,
        a.created_at,
        u.id      AS actor_id,
        u.full_name   AS actor_name,
        u.handle      AS actor_handle,
        u.avatar_url  AS actor_avatar,
        m.id      AS m_match_id,
        m.title   AS match_title,
        m.scheduled_at AS match_scheduled_at,
        v.name    AS match_venue_name,
        a.content AS content
      FROM ${feed_items} fi
      INNER JOIN ${activities} a ON a.id = fi.activity_id
      INNER JOIN ${users} u ON u.id = a.actor_id
      LEFT JOIN ${matches} m ON m.id = a.match_id
      LEFT JOIN ${pitches} p ON p.id = m.pitch_id
      LEFT JOIN ${venues} v ON v.id = p.venue_id
      WHERE fi.recipient_id = ${userId}::text
        ${directedClause}
        ${verbClause}
      ORDER BY
        (
          3.0 * exp(-1.0 * EXTRACT(EPOCH FROM (NOW() - a.created_at)) / 86400.0)
          + CASE
              WHEN a.verb = ANY(${sql.raw(DIRECTED_VERBS_SQL)}) THEN 3.0
              WHEN a.verb = 'joined_match' AND m.host_id = ${userId}::text THEN 3.0
              WHEN EXISTS (
                SELECT 1 FROM ${follows} f
                WHERE f.follower_id = ${userId}::text AND f.following_id = a.actor_id
              ) THEN 2.0
              ELSE 1.0
            END
        ) DESC,
        a.created_at DESC
      LIMIT ${Math.min(100, Math.max(1, perPage))} OFFSET ${offset}
    `);

    const [countRow] = (await this.db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM ${feed_items} fi
      INNER JOIN ${activities} a ON a.id = fi.activity_id
      LEFT JOIN ${matches} m ON m.id = a.match_id
      WHERE fi.recipient_id = ${userId}::text
        ${directedClause}
        ${verbClause}
    `)) as unknown as Array<{ total: number }>;

    const items = (rows as unknown as RawFeedRow[]).map((r) => this.mapRow(r));
    const total = countRow?.total ?? 0;

    return { items, total, hasMore: offset + items.length < total };
  }

  async markRead(userId: string, ids?: string[]): Promise<{ updated: number }> {
    const base = ids && ids.length > 0
      ? and(eq(feed_items.recipient_id, userId), inArray(feed_items.id, ids))
      : eq(feed_items.recipient_id, userId);

    const rows = await this.db
      .update(feed_items)
      .set({ is_read: true })
      .where(base)
      .returning({ id: feed_items.id });

    // Converge badges on every connected device of this user.
    const unreadCount = await this.getUnreadNotificationCount(userId);
    this.realtime?.emitToUser(userId, 'badge-sync', { unreadCount });

    return { updated: rows.length };
  }

  private mapRow(r: RawFeedRow): FeedItem {
    return {
      id: r.id,
      verb: r.verb,
      actor: {
        id: r.actor_id,
        name: r.actor_name ?? 'Unknown',
        handle: r.actor_handle,
        avatarUrl: r.actor_avatar,
      },
      match: r.m_match_id
        ? {
            id: r.m_match_id,
            title: r.match_title ?? '',
            venueName: r.match_venue_name,
            scheduledAt: r.match_scheduled_at,
          }
        : null,
      subjectUserId: r.subject_id,
      isRead: r.is_read,
      createdAt: r.created_at,
      content: (r.content as FeedItem['content']) ?? null,
    };
  }
}

interface RawFeedRow {
  id: string;
  is_read: boolean;
  activity_id: string;
  verb: ActivityVerb;
  match_id: string | null;
  subject_id: string | null;
  created_at: Date;
  actor_id: string;
  actor_name: string | null;
  actor_handle: string | null;
  actor_avatar: string | null;
  m_match_id: string | null;
  match_title: string | null;
  match_scheduled_at: Date | null;
  match_venue_name: string | null;
  /** P1-45 (run #249): raw activities.content json (broadcast rows only). */
  content: unknown;
}
