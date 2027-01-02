import { BadRequestException } from '@nestjs/common';
import { FollowsService } from './follows.service';
import { ActivitiesService } from '../activities/activities.service';

/**
 * P2-537 follow-up (run #310, PR-Agent r3 on PR #439) — the push fires only
 * on a NEW follow edge; a re-follow no-op (onConflictDoNothing inserted
 * nothing) stays silent, so follow/unfollow cycling cannot spam the
 * followee's lock screen (the harassment-channel concern).
 *
 * Gate = .returning() on the insert: one round trip, race-safe (the UNIQUE
 * pair constraint decides the winner — exactly one concurrent insert
 * returns a row).
 */

function makeDb(opts: {
  followerRows?: { full_name: string | null }[];
  followingRows?: { id: string }[];
  counts?: { followers_count: number; following_count: number };
  /** Rows the insert .returning() yields — [] = no-op (edge existed). */
  insertReturning?: { follower_id: string; following_id: string }[];
} = {}) {
  const followerRows = opts.followerRows ?? [{ full_name: 'Faisal' }];
  const followingRows = opts.followingRows ?? [{ id: 'edge-1' }];
  const counts = opts.counts ?? { followers_count: 1, following_count: 1 };
  const insertReturning = opts.insertReturning ?? [
    { follower_id: 'follower-1', following_id: 'followee-1' },
  ];
  return {
    select: () => ({
      from: (table: unknown) => ({
        where: () => ({
          limit: async () => {
            const cols = (table as { [key: string]: unknown }) ?? {};
            if ('full_name' in cols) return followerRows;
            return followingRows; // follows.id read (isFollowing)
          },
        }),
      }),
    }),
    insert: () => ({
      values: () => ({
        onConflictDoNothing: () => ({
          returning: async () => insertReturning,
        }),
      }),
    }),
    execute: async () => [counts],
  };
}

function makeService(db: unknown, sendPush: jest.Mock) {
  const activities = {
    record: jest.fn().mockResolvedValue({ activityId: 'a1', createdAt: new Date() }),
  } as unknown as ActivitiesService;
  const notifications = { sendPushToUsers: sendPush } as never;
  return new FollowsService(db as never, activities, notifications);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('P2-537 follow-up — push fires only on a NEW edge (r3 spam gate)', () => {
  it('a NEW edge voices the followee (returning yields the row)', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb(), sendPush);

    await svc.follow('follower-1', 'followee-1');

    expect(sendPush).toHaveBeenCalledTimes(1);
    const [, payload] = sendPush.mock.calls[0] as [string[], Record<string, unknown>];
    expect(payload.key).toBe('followed');
    expect((payload.data as { type?: string }).type).toBe('followed');
  });

  it('a re-follow no-op (edge existed) stays SILENT — no spam channel', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb({ insertReturning: [] }), sendPush);

    const state = await svc.follow('follower-1', 'followee-1');

    expect(state.following).toBe(true);
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('the activity row records on a NEW edge (feed parity unchanged)', async () => {
    const record = jest.fn().mockResolvedValue({ activityId: 'a1', createdAt: new Date() });
    const sendPush = jest.fn().mockResolvedValue(1);
    const db = makeDb();
    const activities = { record } as unknown as ActivitiesService;
    const notifications = { sendPushToUsers: sendPush } as never;
    const svc = new FollowsService(db as never, activities, notifications);

    await svc.follow('follower-1', 'followee-1');

    expect(record).toHaveBeenCalledTimes(1);
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it('the activity row is the v1 behavior — recorded on every follow() call', async () => {
    const record = jest.fn().mockResolvedValue({ activityId: 'a1', createdAt: new Date() });
    const sendPush = jest.fn().mockResolvedValue(1);
    const activities = { record } as unknown as ActivitiesService;
    const notifications = { sendPushToUsers: sendPush } as never;
    const svc = new FollowsService(
      makeDb({ insertReturning: [] }) as never,
      activities,
      notifications,
    );

    await svc.follow('follower-1', 'followee-1');

    // Deliberate v1 scope (design doc): the FEED row still records on a
    // no-op re-follow; only the LOCK-SCREEN push is gated on a new edge.
    expect(record).toHaveBeenCalledTimes(1);
    expect(sendPush).not.toHaveBeenCalled();
  });
});
