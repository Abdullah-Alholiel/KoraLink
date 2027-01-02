import { BadRequestException } from '@nestjs/common';
import { FollowsService } from './follows.service';
import { ActivitiesService } from '../activities/activities.service';

/**
 * P2-537 (run #310) — the follow push voice.
 *
 * follow() previously reached the followee ONLY as a feed row (activities
 * fire-and-forget; the module never imported NotificationsService — Reviewer
 * B run #309). These pins cover: the push composition (key + follower name
 * vars + data.type), the best-effort failure swallow (reportFanOutError
 * posture — never fails the follow), the name-miss fallback path, and the
 * self-follow refusal (no push before the guard throws).
 *
 * DB stub routes by table discriminator (follows carries follower_id, users
 * carries full_name) so the same stub serves the name read + isFollowing;
 * getCounts rides the raw execute() stub. ActivitiesService +
 * NotificationsService are jest mocks (no network, no DB).
 */

function makeDb(opts: {
  followerRows?: { full_name: string | null }[];
  followingRows?: { id: string }[];
  counts?: { followers_count: number; following_count: number };
} = {}) {
  const followerRows = opts.followerRows ?? [{ full_name: 'Faisal' }];
  const followingRows = opts.followingRows ?? [{ id: 'edge-1' }];
  const counts = opts.counts ?? { followers_count: 1, following_count: 1 };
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
          // P2-537 gate (r3): returning() decides new-edge vs no-op — the
          // default rig yields the row (new edge → push fires).
          returning: async () => [{ follower_id: 'follower-1', following_id: 'followee-1' }],
        }),
      }),
    }),
    execute: async () => [counts],
  };
}

function makeService(
  db: unknown,
  sendPush: jest.Mock,
  record: jest.Mock = jest.fn().mockResolvedValue({ activityId: 'a1', createdAt: new Date() }),
) {
  const activities = { record } as unknown as ActivitiesService;
  const notifications = { sendPushToUsers: sendPush } as never;
  return new FollowsService(db as never, activities, notifications);
}

beforeEach(() => {
  jest.clearAllMocks();
});

describe('P2-537 — followed push voice', () => {
  it('a follow voices the followee: followed key, follower name, followed type', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb(), sendPush);

    await svc.follow('follower-1', 'followee-1');

    expect(sendPush).toHaveBeenCalledTimes(1);
    const [userIds, payload] = sendPush.mock.calls[0] as [string[], Record<string, unknown>];
    expect(userIds).toEqual(['followee-1']);
    expect(payload.key).toBe('followed');
    expect((payload.vars as { followerName?: string }).followerName).toBe('Faisal');
    expect((payload.data as { type?: string }).type).toBe('followed');
  });

  it('a push failure never fails the follow (best-effort, reportFanOutError posture)', async () => {
    const sendPush = jest.fn().mockRejectedValue(new Error('webpush down'));
    const svc = makeService(makeDb(), sendPush);

    const state = await svc.follow('follower-1', 'followee-1');

    expect(state.following).toBe(true);
    expect(state.followersCount).toBe(1);
    expect(sendPush).toHaveBeenCalledTimes(1);
  });

  it('a missing follower row renders the catalog fallback (undefined name var)', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb({ followerRows: [] }), sendPush);

    await svc.follow('follower-1', 'followee-1');

    const payload = sendPush.mock.calls[0]?.[1] as { vars: { followerName?: string } };
    expect(payload.vars.followerName).toBeUndefined();
  });

  it('self-follow throws before any push', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const svc = makeService(makeDb(), sendPush);

    await expect(svc.follow('same-1', 'same-1')).rejects.toBeInstanceOf(
      BadRequestException,
    );
    expect(sendPush).not.toHaveBeenCalled();
  });

  it('the activity fan-out still fires alongside the push (both channels)', async () => {
    const sendPush = jest.fn().mockResolvedValue(1);
    const record = jest.fn().mockResolvedValue({ activityId: 'a1', createdAt: new Date() });
    const svc = makeService(makeDb(), sendPush, record);

    await svc.follow('follower-1', 'followee-1');

    expect(record).toHaveBeenCalledTimes(1);
    expect(sendPush).toHaveBeenCalledTimes(1);
  });
});
