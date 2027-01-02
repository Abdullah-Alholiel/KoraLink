import { Injectable, Inject, BadRequestException, Optional, forwardRef } from '@nestjs/common';
import { eq, and, sql } from 'drizzle-orm';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import * as schema from '../../database/schema';
import { follows, users } from '../../database/schema';
import { ActivitiesService } from '../activities/activities.service';
import { NotificationsService } from '../notifications/notifications.service';
import { reportFanOutError } from '../../common/utils/fanout';

type DB = PostgresJsDatabase<typeof schema>;

export interface UserSummary {
  id: string;
  full_name: string | null;
  handle: string | null;
  avatar_url: string | null;
  preferred_position: string | null;
}

export interface FollowState {
  following: boolean;
  followersCount: number;
  followingCount: number;
}

@Injectable()
export class FollowsService {
  constructor(
    @Inject('DB_CONNECTION') private readonly db: DB,
    private readonly activitiesService: ActivitiesService,
    // P2-537 (run #310): the follow push — best-effort, never fails the
    // follow. Resolved via forwardRef + root-level NotificationsModule
    // (NO module import here: an import closed an indirect cycle through
    // Gateway and crashed boot — see wallet.module.ts).
    @Optional()
    @Inject(forwardRef(() => NotificationsService))
    private readonly notificationsService?: NotificationsService,
  ) {}

  async follow(currentUserId: string, targetUserId: string): Promise<FollowState> {
    if (currentUserId === targetUserId) {
      throw new BadRequestException('You cannot follow yourself.');
    }

    const insertResult = await this.db
      .insert(follows)
      .values({ follower_id: currentUserId, following_id: targetUserId })
      .onConflictDoNothing({ target: [follows.follower_id, follows.following_id] })
      .returning({ follower_id: follows.follower_id, following_id: follows.following_id });

    // Fan out a "followed" activity to the followee (fire-and-forget).
    this.activitiesService
      .record({
        actorId: currentUserId,
        verb: 'followed',
        subjectId: targetUserId,
        recipients: [targetUserId],
      })
      // P2-169 (run #115): logged + Sentry'd, not swallowed.
      .catch((err: unknown) =>
        reportFanOutError('follows.followed-activity', err),
      );

    // P2-537 (run #310): the push voice — a new follower previously reached
    // the followee only as a feed row. Best-effort, same fire-and-forget
    // posture as the activity above (logged + Sentry'd via reportFanOutError,
    // never fails the follow response). The follower's name comes from a
    // light read — a miss renders the catalog's neutral fallback title.
    //
    // PR-Agent r3 gate (follow-up run #310): the push fires ONLY when the
    // insert created a NEW edge (returning() yielded the row). A re-follow
    // no-op (onConflictDoNothing inserted nothing) stays silent — follow /
    // unfollow cycling must never become a lock-screen spam channel. The
    // gate is race-safe: the UNIQUE (follower, following) pair means exactly
    // ONE concurrent insert returns a row. The feed activity above keeps the
    // v1 record-on-every-call behavior (feed rows are in-app, dedupable).
    const [newEdge] = insertResult;
    if (newEdge && this.notificationsService) {
      const [follower] = await this.db
        .select({ full_name: users.full_name })
        .from(users)
        .where(eq(users.id, currentUserId))
        .limit(1);
      this.notificationsService
        .sendPushToUsers([targetUserId], {
          key: 'followed',
          vars: { followerName: follower?.full_name ?? undefined },
          data: { type: 'followed' },
        })
        .catch((err: unknown) => reportFanOutError('follows.followed-push', err));
    }

    return this.followState(currentUserId, targetUserId);
  }

  async unfollow(currentUserId: string, targetUserId: string): Promise<FollowState> {
    await this.db
      .delete(follows)
      .where(
        and(
          eq(follows.follower_id, currentUserId),
          eq(follows.following_id, targetUserId),
        ),
      );

    return this.followState(currentUserId, targetUserId);
  }

  async getFollowers(userId: string): Promise<{ users: UserSummary[]; total: number }> {
    const rows = (await this.db.execute(sql`
      SELECT
        u.id, u.full_name, u.handle, u.avatar_url, u.preferred_position
      FROM ${follows} f
      INNER JOIN ${users} u ON u.id = f.follower_id
      WHERE f.following_id = ${userId}::text
      ORDER BY f.created_at DESC
      LIMIT 100
    `)) as unknown as UserSummary[];

    return { users: rows, total: rows.length };
  }

  async getFollowing(userId: string): Promise<{ users: UserSummary[]; total: number }> {
    const rows = (await this.db.execute(sql`
      SELECT
        u.id, u.full_name, u.handle, u.avatar_url, u.preferred_position
      FROM ${follows} f
      INNER JOIN ${users} u ON u.id = f.following_id
      WHERE f.follower_id = ${userId}::text
      ORDER BY f.created_at DESC
      LIMIT 100
    `)) as unknown as UserSummary[];

    return { users: rows, total: rows.length };
  }

  async getCounts(userId: string): Promise<{ followersCount: number; followingCount: number }> {
    const [counts] = (await this.db.execute(sql`
      SELECT
        (SELECT COUNT(*)::int FROM ${follows} WHERE following_id = ${userId}::text) AS followers_count,
        (SELECT COUNT(*)::int FROM ${follows} WHERE follower_id = ${userId}::text) AS following_count
    `)) as unknown as Array<{ followers_count: number; following_count: number }>;

    return {
      followersCount: counts?.followers_count ?? 0,
      followingCount: counts?.following_count ?? 0,
    };
  }

  async isFollowing(followerId: string, followingId: string): Promise<boolean> {
    const [row] = await this.db
      .select({ id: follows.id })
      .from(follows)
      .where(
        and(
          eq(follows.follower_id, followerId),
          eq(follows.following_id, followingId),
        ),
      )
      .limit(1);

    return !!row;
  }

  private async followState(
    followerId: string,
    followingId: string,
  ): Promise<FollowState> {
    const following = await this.isFollowing(followerId, followingId);
    const counts = await this.getCounts(followingId);
    return { following, ...counts };
  }
}
