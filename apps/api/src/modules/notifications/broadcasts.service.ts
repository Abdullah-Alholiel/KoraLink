import { Inject, Injectable, ForbiddenException, Logger, NotFoundException } from '@nestjs/common';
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
  delivered: number;
  failed: number;
  createdAt: string;
}

export interface BroadcastResult {
  id: string | null;
  audience: 'all' | 'venue';
  venueId: string | null;
  recipients: number;
  delivered: number;
  failed: number;
  createdAt: string;
}

interface BroadcastContent {
  audience: 'all' | 'venue';
  venueId: string | null;
  venueName: string | null;
  title: string;
  body: string;
  recipients: number;
  delivered: number;
  failed: number;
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
 * - hard rate limit lives on the controller (@Throttle 5/hour per sender);
 * - every send writes an audit_logs entry (action `broadcast.send`);
 * - bell rows are directed-verb activities (`broadcast_sent`) so they
 *   surface in the bell and respect mark-read; WS live fan-out is skipped
 *   for broadcasts by design (the web push IS the real-time channel —
 *   re-providing ActivitiesService here without GatewayModule keeps the
 *   module graph cycle-free, PartnerModule precedent).
 */
@Injectable()
export class BroadcastsService {
  private readonly logger = new Logger(BroadcastsService.name);

  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly notifications: NotificationsService,
    private readonly activities: ActivitiesService,
    private readonly audit: AuditService,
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

    // Web push: the inline (non-key) form — broadcast copy is composer input,
    // not a catalog key. Category `system` so per-category mutes apply.
    const delivered = await this.notifications.sendPushToUsers(userIds, {
      title: dto.title,
      body: dto.body,
      data: { type: 'broadcast', venueId: opts.venueId },
      category: 'system',
    });

    // Bell row: one activities row + feed_items for EVERY targeted user
    // (bell ≠ push opt-in). record() dedupes and carries the content
    // snapshot. NOTE: one INSERT with 2 params/row — a multi-10k roster
    // would need chunking; staging scale (hundreds) is far below the 65535
    // PG bind ceiling. Revisit with the realtime-scaling lane if needed.
    const bell = await this.activities.record({
      actorId,
      verb: 'broadcast_sent',
      recipients: userIds,
      excludeActor: false,
      content: {
        audience: opts.audience,
        venueId: opts.venueId ?? null,
        venueName,
        title: dto.title,
        body: dto.body,
        recipients: userIds.length,
        delivered,
        failed: userIds.length - delivered,
      } satisfies BroadcastContent,
    });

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
          delivered,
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
      delivered,
      failed: userIds.length - delivered,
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
        delivered: Number(c.delivered ?? 0),
        failed: Number(c.failed ?? 0),
        createdAt: new Date(r.created_at as string).toISOString(),
      };
    });
    // `total` = the WINDOW total (over LIMIT), not the page length — a
    // bounded history view (PR-Agent r1 on PR #331: page length lied once
    // history exceeded the limit).
    return { items, total };
  }
}
