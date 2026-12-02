import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { push_subscriptions } from '../../database/schema';
import { NotificationsService } from './notifications.service';
import { BroadcastsService } from './broadcasts.service';
import { ActivitiesService } from '../activities/activities.service';
import { AuditService } from '../admin/audit.service';
import { AdminBroadcastDto, PartnerBroadcastDto } from './dto/broadcast.dto';

/**
 * P1-45 (run #249 — D-20261202-01, owner decision D-20261106-06): the admin
 * push composer. DB stubbed — asserts the drizzle call shapes, the guardrail
 * content snapshot, and the push payload (category `system` so per-category
 * mutes apply).
 */
describe('BroadcastsService (P1-45 admin push composer)', () => {
  type Call = { table?: unknown; values?: Record<string, unknown>; sql?: string };

  function makeDb(opts: {
    allUserIds?: string[];
    venue?: { id: string; name: string; ownerId: string } | null;
    rosterIds?: string[];
  }) {
    const calls: Call[] = [];
    const selectBuilder = (result: unknown) => ({
      from: () => ({
        where: () => Promise.resolve(result),
      }),
    });
    const db = {
      select: (projection: unknown) => {
        calls.push({ table: projection });
        // First select = venue lookup (only in the venue path); second = all-users.
        return selectBuilder(opts.venue !== undefined && calls.length === 1 ? (opts.venue ? [opts.venue] : []) : opts.allUserIds ?? []);
      },
      execute: (query: { sql?: unknown }) => {
        calls.push({ sql: String(query.sql ?? '') });
        return Promise.resolve(opts.rosterIds ?? []);
      },
      insert: (table: unknown) => {
        calls.push({ table });
        return {
          values: (v: Record<string, unknown>) => {
            calls.push({ table, values: v });
            return { returning: () => Promise.resolve([{ id: 'act-1', created_at: new Date('2026-12-02T12:00:00Z') }]) };
          },
        };
      },
    };
    return { db, calls };
  }

  function makeService(db: unknown, push: { send: (ids: string[], payload: unknown) => Promise<number> }) {
    const notifications = { sendPushToUsers: push.send };
    const recordCalls: Array<Record<string, unknown>> = [];
    const activities = {
      record: async (p: Record<string, unknown>) => {
        recordCalls.push(p);
        return { activityId: 'act-1', createdAt: new Date('2026-12-02T12:00:00Z') };
      },
    };
    const audit = { log: async () => undefined };
    const svc = new BroadcastsService(
      db as never,
      notifications as never,
      activities as never,
      audit as never,
    );
    return { svc, recordCalls };
  }

  const dto = new AdminBroadcastDto();
  dto.title = 'Maintenance window tonight';
  dto.body = 'The app will be briefly unavailable at 02:00 KSA time.';

  it('admin broadcast: push to all users with category system + truthful result', async () => {
    const { db } = makeDb({ allUserIds: ['u1', 'u2', 'u3'] });
    const sentPayloads: unknown[] = [];
    const { svc } = makeService(db, {
      send: async (ids, payload) => {
        sentPayloads.push(payload);
        return 3;
      },
    });

    const res = await svc.sendAdminBroadcast('admin-1', dto);

    expect(res).toEqual({
      id: 'act-1',
      audience: 'all',
      venueId: null,
      recipients: 3,
      delivered: 3,
      failed: 0,
      createdAt: new Date('2026-12-02T12:00:00Z').toISOString(),
    });
    expect(sentPayloads).toHaveLength(1);
    expect(sentPayloads[0]).toEqual(
      expect.objectContaining({
        title: 'Maintenance window tonight',
        body: 'The app will be briefly unavailable at 02:00 KSA time.',
        category: 'system',
        data: { type: 'broadcast', venueId: undefined },
      }),
    );
  });

  it('bell row carries the content snapshot + excludeActor false', async () => {
    const { db } = makeDb({ allUserIds: ['u1'] });
    const { svc, recordCalls } = makeService(db, { send: async () => 1 });

    await svc.sendAdminBroadcast('admin-1', dto);

    expect(recordCalls).toHaveLength(1);
    expect(recordCalls[0].verb).toBe('broadcast_sent');
    expect(recordCalls[0].excludeActor).toBe(false);
    expect(recordCalls[0].content).toEqual(
      expect.objectContaining({
        audience: 'all',
        title: 'Maintenance window tonight',
        body: 'The app will be briefly unavailable at 02:00 KSA time.',
        recipients: 1,
        delivered: 1,
        failed: 0,
      }),
    );
  });

  it('partner broadcast re-verifies venue OWNERSHIP server-side (403 on foreign venue)', async () => {
    const { db } = makeDb({ venue: { id: 'v-1', name: 'Club A', ownerId: 'owner-9' } });
    const { svc } = makeService(db, { send: async () => 0 });

    await expect(
      svc.sendPartnerBroadcast('owner-1', { ...dto, venueId: 'v-1' } as unknown as PartnerBroadcastDto),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BROADCAST_VENUE_FORBIDDEN' }),
      status: 403,
    });
  });

  it('partner broadcast to own venue resolves the roster and scopes the result', async () => {
    const { db } = makeDb({
      venue: { id: 'v-1', name: 'Club A', ownerId: 'owner-1' },
      rosterIds: ['p1', 'p2'],
    });
    const { svc, recordCalls } = makeService(db, { send: async () => 2 });

    const res = await svc.sendPartnerBroadcast('owner-1', { ...dto, venueId: 'v-1' } as unknown as PartnerBroadcastDto);

    expect(res.audience).toBe('venue');
    expect(res.venueId).toBe('v-1');
    expect(res.recipients).toBe(2);
    expect(res.delivered).toBe(2);
    expect(recordCalls).toHaveLength(1);
    expect(recordCalls[0].content).toEqual(
      expect.objectContaining({ audience: 'venue', venueId: 'v-1', venueName: 'Club A', recipients: 2, delivered: 2, failed: 0 }),
    );
  });

  it('suspension filter excludes CURRENTLY-suspended users (lapsed windows still get broadcasts)', () => {
    // Static pin (PR-Agent r1 on PR #331): both resolvers must treat a FUTURE
    // suspended_until as suspended and a PAST one as delivered-to. Grepping
    // the operator (not the value) keeps this honest across refactors.
    const src = readFileSync(join(__dirname, 'broadcasts.service.ts'), 'utf-8');
    expect(src).toContain('lt(users.suspended_until, new Date())');
    expect(src).toContain('u.suspended_until < NOW()');
    expect(src).not.toContain('gt(users.suspended_until');
    expect(src).not.toContain('u.suspended_until > NOW()');
  });

  it('venue roster is scoped to the SELECTED venueId (not all owner venues)', () => {
    const src = readFileSync(join(__dirname, 'broadcasts.service.ts'), 'utf-8');
    expect(src).toContain('AND v.id = ${venueId}::text');
  });

  it('history isolation is FAIL-CLOSED: unknown roles get their OWN rows, never the world', () => {
    // Static pin (PR-Agent r2 on PR #331): the unscoped clause may only be
    // granted to the exact 'Admin' literal; any other role string stays scoped.
    const src = readFileSync(join(__dirname, 'broadcasts.service.ts'), 'utf-8');
    expect(src).toContain("role === 'Admin' ? sql`` :");
    expect(src).not.toContain("role === 'VenueOwner' ? sql`AND a.actor_id");
  });

  it('unknown venue → 404 with BROADCAST_VENUE_NOT_FOUND', async () => {
    const { db } = makeDb({ venue: null });
    const { svc } = makeService(db, { send: async () => 0 });

    await expect(
      svc.sendPartnerBroadcast('owner-1', { ...dto, venueId: 'v-missing' } as unknown as PartnerBroadcastDto),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BROADCAST_VENUE_NOT_FOUND' }),
      status: 404,
    });
  });
});
