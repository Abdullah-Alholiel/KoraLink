import { Inject, Injectable, Optional, ForbiddenException, HttpException, Logger, NotFoundException } from '@nestjs/common';
import { CACHE_MANAGER } from '@nestjs/cache-manager';
import type { Cache } from 'cache-manager';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { and, eq, isNull, lt, or, sql } from 'drizzle-orm';
import * as schema from '../../database/schema';
import { matches, match_players, pitches, users, venues } from '../../database/schema';
import { NotificationsService } from './notifications.service';
import { ActivitiesService } from '../activities/activities.service';
import { AuditService } from '../admin/audit.service';
import type { AdminBroadcastDto, PartnerBroadcastDto } from './dto/broadcast.dto';

type DB = PostgresJsDatabase<typeof schema>;

/** History row of `GET /admin/broadcasts` + `GET /partner/broadcasts`. */
export interface BroadcastHistoryItem {
  id: string | null;
  audience: 'all' | 'venue';
  venueId: string | null;
  venueName: string | null;
  title: string;
  body: string;
  recipients: number;
  /** Per-USER stats (run #250): ≥1 device accepted / all attempts errored / skipped (muted, quiet hours, no subscription). */
  usersReached: number;
  usersFailed: number;
  usersSkipped: number;
  createdAt: string;
}

/** One drill-down row of `GET /admin/broadcasts/:activityId/deliveries` (P2-433). */
export interface BroadcastDeliveryRow {
  userId: string;
  fullName: string;
  status: 'delivered' | 'failed' | 'skipped';
  detail: string | null;
}

export interface BroadcastResult {
  id: string | null;
  audience: 'all' | 'venue';
  venueId: string | null;
  recipients: number;
  /** Per-USER stats (run #250): ≥1 device accepted / all attempts errored / skipped (muted, quiet hours, no subscription). */
  usersReached: number;
  usersFailed: number;
  usersSkipped: number;
  createdAt: string;
}

interface BroadcastContent extends Record<string, unknown> {
  audience: 'all' | 'venue';
  venueId: string | null;
  venueName: string | null;
  title: string;
  body: string;
  recipients: number;
  /** Per-USER stats (run #250): ≥1 device accepted / all attempts errored / skipped (muted, quiet hours, no subscription). */
  usersReached: number;
  usersFailed: number;
  usersSkipped: number;
}

/**
 * P1-45 (run #249 — D-20261202-01, owner decision D-20261106-06): the ops
 * push composer. Admin broadcasts reach every opted-in user; venue owners
 * are scoped to THEIR venue roster (players with a match engagement at one
 * of their venues).
 *
 * Guardrails (all factory-decidable mechanics — the SCOPE was the owner's):
 * - delivery honors every existing per-user gate in sendPushToUsers
 *   (push_muted, quiet hours, per-category mute on `system`);
 * - hard rate limit is ENFORCED PER SENDER in the service (run #250:
 *   @Throttle keys on IP via the global guard — useless behind shared NAT;
 *   the redis counter `broadcast:rate:<sub>` is the real gate, 5/hour);
 * - every send writes an audit_logs entry (action `broadcast.send`);
 * - bell rows are directed-verb activities (`broadcast_sent`) so they
 *   surface in the bell and respect mark-read; the WS `notification` event
 *   (ActivitiesService → GatewayModule) fires too but drives only the live
 *   toast + badge — no PWA consumer reads broadcast content over WS today,
 *   so the payload carries no content (documented follow-up, run #250).
 */
@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly notifications: NotificationsService,
    private readonly activities: ActivitiesService,
    private readonly audit: AuditService,
    @Optional() @Inject(CACHE_MANAGER) private readonly cache?: Cache,
  ) {}

  /** All non-banned, non-suspended users (any role — ops notices target the whole app). */
  private async resolveAllUserIds(): Promise<string[]> {
    const rows = await this.db
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          isNull(users.banned_at),
          // NOT currently suspended: NULL (never) or the window already LAPSED
          // (suspended_until in the past). PR-Agent r1 on PR #331 caught the
          // inverted first draft (which targeted actively-suspended users).
          or(isNull(users.suspended_until), lt(users.suspended_until, new Date())),
        ),
      );
    return rows.map((r) => r.id);
  }

  /**
   * Venue roster = users with a match engagement (any match_players row) at
   * THIS owner's SELECTED venue. Ownership + the venue scoping are part of
   * the same WHERE — no check-then-act window on either (PR-Agent r1: the
   * roster used to match ALL of the owner's venues, ignoring venueId).
   */
  private async resolveVenueRoster(ownerId: string, venueId: string): Promise<string[]> {
    const rows = await this.db.execute(sql`
      SELECT DISTINCT u.id
      FROM ${users} u
      INNER JOIN ${match_players} mp ON mp.user_id = u.id
      INNER JOIN ${matches} m ON m.id = mp.match_id
      INNER JOIN ${pitches} p ON p.id = m.pitch_id
      INNER JOIN ${venues} v ON v.id = p.venue_id
      WHERE v.owner_id = ${ownerId}::text
        AND v.id = ${venueId}::text
        AND u.banned_at IS NULL
        AND (u.suspended_until IS NULL OR u.suspended_until < NOW())
    `);
    return (rows as unknown as Array<{ id: string }>).map((r) => r.id);
  }

  async sendAdminBroadcast(actorId: string, dto: AdminBroadcastDto): Promise<BroadcastResult> {
    return this.send(actorId, dto, { audience: 'all' });
  }

  async sendPartnerBroadcast(actorId: string, dto: PartnerBroadcastDto): Promise<BroadcastResult> {
    return this.send(actorId, dto, { audience: 'venue', venueId: dto.venueId });
  }

  private async send(
    actorId: string,
    dto: AdminBroadcastDto,
    opts: { audience: 'all' | 'venue'; venueId?: string },
  ): Promise<BroadcastResult> {
    let venueName: string | null = null;

    if (opts.audience === 'venue') {
      const [venue] = await this.db
        .select({ id: venues.id, name: venues.name, ownerId: venues.owner_id })
        .from(venues)
        .where(eq(venues.id, opts.venueId as string));
      if (!venue) {
        throw new NotFoundException({ message: 'Venue not found.', code: 'BROADCAST_VENUE_NOT_FOUND' });
      }
      if (venue.ownerId !== actorId) {
        // The venue id in the payload is NOT an authorization — ownership is
        // enforced here, server-side, on every send.
        throw new ForbiddenException({
          message: 'Broadcast to this venue is not allowed.',
          code: 'BROADCAST_VENUE_FORBIDDEN',
        });
      }
      venueName = venue.name;
    }

    const userIds =
      opts.audience === 'all'
        ? await this.resolveAllUserIds()
        : await this.resolveVenueRoster(actorId, opts.venueId as string);

    // ATOMIC per-sender rate limit (run #250, PR-Agent r5+r6): the
    // @Throttle decorator keys on IP through the global ThrottlerGuard —
    // useless behind shared NAT. This is the REAL gate: Redis INCR (+ a
    // first-writer EXPIRE) is atomic, so N concurrent sends from ONE
    // account can never share a stale counter read (the r5 get-then-set
    // draft allowed exactly that burst). No cache / no raw client / any
    // cache error = REFUSE (fail-closed — a moderation gate must never be
    // silently bought with missing infrastructure).
    const RATE_LIMIT = 5;
    const rateKey = `broadcast:rate:${actorId}`;
    const client = (
      this.cache?.store as unknown as {
        client?: {
          incr(key: string): Promise<number>;
          expire(key: string, seconds: number): Promise<void>;
          del(key: string): Promise<void>;
        };
      }
    )?.client;
    if (!client || typeof client.incr !== 'function') {
      throw new HttpException(
        'Broadcast rate limiter unavailable — send refused (fail-closed).',
        503,
      );
    }
    let count: number;
    try {
      count = await client.incr(rateKey);
    } catch (err) {
      throw new HttpException(
        `Broadcast rate limiter unavailable — send refused (fail-closed): ${(err as Error).message}`,
        503,
      );
    }
    if (count === 1) {
      try {
        await client.expire(rateKey, 3_600);
      } catch (err) {
        // A counter without a TTL would lock the sender out FOREVER after
        // 5 sends — drop the key and refuse; the next send re-increments.
        await client.del(rateKey).catch(() => undefined);
        throw new HttpException(
          `Broadcast rate limiter unavailable — send refused (fail-closed): ${(err as Error).message}`,
          503,
        );
      }
    }
    if (count > RATE_LIMIT) {
      throw new HttpException(
        'Too many broadcasts from this account in the last hour (limit 5).',
        429,
      );
    }

    // Bell row is written BEFORE the push (run #250 ordering fix): a failed
    // bell write after a successful push used to 500 the request AFTER
    // everyone was notified — inviting a duplicate re-send. Now the durable
    // record lands first; a push failure after it is a logged partial
    // delivery (truthful stats below), not an error response.
    const content: BroadcastContent = {
      audience: opts.audience,
      venueId: opts.venueId ?? null,
      venueName,
      title: dto.title,
      body: dto.body,
      recipients: userIds.length,
      usersReached: 0,
      usersFailed: 0,
      usersSkipped: 0,
    };
    const bell = await this.activities.record({
      actorId,
      verb: 'broadcast_sent',
      recipients: userIds,
      excludeActor: false,
      content,
    });
    if (!bell) {
      // Empty roster: nothing to push either — return the zero result.
      return {
        id: null,
        audience: opts.audience,
        venueId: opts.venueId ?? null,
        recipients: 0,
        usersReached: 0,
        usersFailed: 0,
        usersSkipped: 0,
        createdAt: new Date().toISOString(),
      };
    }

    // Web push: the inline (non-key) form — broadcast copy is composer input,
    // not a catalog key. Category `system` so per-category mutes apply.
    // Per-USER stats (run #250): deliveredDevices counts DEVICES and would
    // double-count multi-device users; usersReached counts people.
    // P2-433 (run #259): ledger the per-user outcomes onto this bell row —
    // the drill-down behind the aggregate stats above ("which users failed,
    // why"). The bell row exists (bell-first ordering), so the FK holds.
    const pushStats = await this.notifications.sendPushDetailed(
      userIds,
      {
        title: dto.title,
        body: dto.body,
        data: { type: 'broadcast', venueId: opts.venueId },
        category: 'system',
      },
      { activityId: bell.activityId },
    );
    content.usersReached = pushStats.usersReached;
    content.usersFailed = pushStats.usersFailed;
    content.usersSkipped = pushStats.usersSkipped;
    // Persist the real stats onto the bell row (the pre-push write carried
    // zeros — this single-row UPDATE closes the gap). Best-effort like the
    // audit write below (PR-Agent r6): a transient failure here must NOT
    // 500 the request AFTER every push went out — that would recreate the
    // duplicate-resend scenario the bell-first ordering fixed. Logged, so
    // stats drift is visible; history falls back to the zeros.
    try {
      await this.db.execute(sql`
        UPDATE activities SET content = ${JSON.stringify(content)}::jsonb
        WHERE id = ${bell.activityId}::text
      `);
    } catch (err) {
      this.logger.error(
        `broadcast stats persist failed (activity ${bell.activityId}): ${(err as Error).message}`,
      );
    }

    // Append-only audit trail (admin mutation convention). Standalone write —
    // the broadcast is already committed; an audit failure must not roll the
    // send back. It IS logged (Logger) — an empty swallow would lose rows
    // silently (PR-Agent r1 on PR #331).
    try {
      await this.audit.log({
        adminId: actorId,
        action: 'broadcast.send',
        entityType: 'broadcast',
        entityId: bell?.activityId ?? null,
        after: {
          audience: opts.audience,
          venueId: opts.venueId ?? null,
          title: dto.title,
          recipients: userIds.length,
          usersReached: pushStats.usersReached,
        },
      });
    } catch (err) {
      this.logger.error(
        `broadcast.send audit write failed (actor ${actorId}, audience ${opts.audience}): ${(err as Error).message}`,
      );
    }

    return {
      id: bell?.activityId ?? null,
      audience: opts.audience,
      venueId: opts.venueId ?? null,
      recipients: userIds.length,
      usersReached: pushStats.usersReached,
      usersFailed: pushStats.usersFailed,
      usersSkipped: pushStats.usersSkipped,
      createdAt: (bell?.createdAt ?? new Date()).toISOString(),
    };
  }

  /** Admin sees ALL broadcasts; venue owners see their own sends only. */
  async listBroadcasts(actorId: string, role: string): Promise<{ items: BroadcastHistoryItem[]; total: number }> {
    // FAIL-CLOSED tenant isolation (PR-Agent r2 on PR #331): history is
    // scoped to the caller by DEFAULT — only the exact 'Admin' role gets the
    // unscoped view. An unexpected/renamed role string can never widen it.
    const scopeClause =
      role === 'Admin' ? sql`` : sql`AND a.actor_id = ${actorId}::text`;
    const rows = await this.db.execute(sql`
      SELECT a.id, a.actor_id, a.content, a.created_at, u.full_name AS actor_name
      FROM activities a
      INNER JOIN users u ON u.id = a.actor_id
      WHERE a.verb = 'broadcast_sent' ${scopeClause}
      ORDER BY a.created_at DESC
      LIMIT 20
    `);
    const [countRow] = (await this.db.execute(sql`
      SELECT COUNT(*)::int AS total
      FROM activities a
      WHERE a.verb = 'broadcast_sent' ${scopeClause}
    `)) as unknown as Array<{ total: number }>;
    const total = countRow?.total ?? 0;

    const items = (rows as unknown as Array<Record<string, unknown>>).map((r) => {
      const c = (r.content ?? {}) as Partial<BroadcastContent>;
      return {
        id: (r.id as string) ?? null,
        audience: (c.audience ?? 'all') as 'all' | 'venue',
        venueId: c.venueId ?? null,
        venueName: c.venueName ?? null,
        title: c.title ?? '',
        body: c.body ?? '',
        recipients: Number(c.recipients ?? 0),
        usersReached: Number(c.usersReached ?? 0),
        usersFailed: Number(c.usersFailed ?? 0),
        usersSkipped: Number(c.usersSkipped ?? 0),
        createdAt: new Date(r.created_at as string).toISOString(),
      };
    });
    // `total` = the WINDOW total (over LIMIT), not the page length — a
    // bounded history view (PR-Agent r1 on PR #331: page length lied once
    // history exceeded the limit).
    return { items, total };
  }

  /**
   * P2-433 (run #259): per-delivery drill-down for ONE broadcast. Admin-only
   * (the route guards it). Uniform 404 when the activity is not a broadcast
   * bell row — never an existence leak for arbitrary activity ids. Optional
   * status filter (delivered|failed|skipped) for the ops view.
   *
   * P2-532 (run #307): paginated. page (default 1) + perPage (default 50,
   * clamp 1..100 in the controller) drive OFFSET/FETCH; the envelope adds
   * page/perPage/hasMore additively (old consumers read items+total). The
   * 2000-row hard cap is GONE — total (unchanged COUNT) is now reachable by
   * paging, and the CSV export walks the same endpoint. Sort gains a
   * user_id tiebreaker so OFFSET pages are deterministic when names collide.
   *
   * PR-Agent r1 (run #307): the DEFAULT order ranks by bd.status, which is
   * MUTABLE (skipped→delivered flips move rows between ranks mid-delivery)
   * — fine for the pager view, but the CSV export walk pages the endpoint
   * in separate queries, so a mutable key can skip/duplicate rows between
   * page fetches. `sort=stable` orders by bd.user_id ALONE (immutable and
   * unique per delivery row within the activity) — the export walker MUST
   * pass it; the interactive pager keeps the failed-first view.
   */
  async listBroadcastDeliveries(
    activityId: string,
    statusFilter?: 'delivered' | 'failed' | 'skipped',
    page = 1,
    perPage = 50,
    sort: 'default' | 'stable' = 'default',
  ): Promise<{
    items: BroadcastDeliveryRow[];
    total: number;
    page: number;
    perPage: number;
    hasMore: boolean;
  }> {
    // Must be a broadcast_sent bell row (is-a check, not just existence).
    const [bell] = (await this.db.execute(sql`
      SELECT id FROM activities
      WHERE id = ${activityId}::text AND verb = 'broadcast_sent'
      LIMIT 1
    `)) as unknown as Array<{ id: string }>;
    if (!bell?.id) {
      throw new NotFoundException('Broadcast not found.');
    }

    const filterClause = statusFilter
      ? sql` AND bd.status = ${statusFilter}`
      : sql``;
    // Page window is clamped server-side too (belt for direct service callers).
    const safePage = Math.max(1, Math.floor(page) || 1);
    const safePerPage = Math.min(100, Math.max(1, Math.floor(perPage) || 50));
    // PR-Agent r1 (run #307): `stable` = ORDER BY user_id ONLY (immutable,
    // unique per delivery row) so a paged export walk cannot skip/duplicate
    // rows when bd.status flips mid-delivery. Default keeps failed-first.
    const orderClause =
      sort === 'stable'
        ? sql` ORDER BY bd.user_id`
        : sql` ORDER BY CASE bd.status WHEN 'failed' THEN 0 WHEN 'delivered' THEN 1 ELSE 2 END,
               u.full_name,
               bd.user_id`;
    const rows = await this.db.execute(sql`
      SELECT bd.user_id, bd.status, bd.detail, u.full_name
      FROM broadcast_deliveries bd
      INNER JOIN users u ON u.id = bd.user_id
      WHERE bd.activity_id = ${activityId}::text${filterClause}${orderClause}
      OFFSET ${Math.max(0, (safePage - 1) * safePerPage)}
      LIMIT ${safePerPage}
    `);

    const [countRow] = (await this.db.execute(sql`
      SELECT COUNT(*)::int AS total FROM broadcast_deliveries bd
      WHERE bd.activity_id = ${activityId}::text${filterClause}
    `)) as unknown as Array<{ total: number }>;

    const total = countRow?.total ?? 0;
    const items = (rows as unknown as Array<Record<string, unknown>>).map((r) => ({
      userId: r.user_id as string,
      fullName: (r.full_name as string) ?? '',
      status: r.status as BroadcastDeliveryRow['status'],
      detail: (r.detail as string | null) ?? null,
    }));
    return {
      items,
      total,
      page: safePage,
      perPage: safePerPage,
      hasMore: safePage * safePerPage < total,
    };
  }
}
