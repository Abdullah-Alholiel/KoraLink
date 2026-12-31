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

  function makeService(db: unknown, push: { sendDetailed: (ids: string[], payload: unknown) => Promise<{ usersReached: number; deliveredDevices: number; usersSkipped: number; usersFailed: number }> }) {
    const notifications = { sendPushDetailed: push.sendDetailed };
    const cache = {
      store: {
        client: {
          incr: async () => 1,
          expire: async () => undefined,
          del: async () => undefined,
        },
      },
    };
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
      cache as never,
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
      sendDetailed: async (ids, payload) => {
        sentPayloads.push(payload);
        return { usersReached: 2, deliveredDevices: 3, usersSkipped: 1, usersFailed: 0 };
      },
    });

    const res = await svc.sendAdminBroadcast('admin-1', dto);

    expect(res).toEqual({
      id: 'act-1',
      audience: 'all',
      venueId: null,
      recipients: 3,
      usersReached: 2,
      usersFailed: 0,
      usersSkipped: 1,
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

  it('per-USER stats: a multi-device user counts ONCE, skipped users are NOT "failed" (run #250 regression pin)', async () => {
    const { db } = makeDb({ allUserIds: ['u1', 'u2', 'u3'] });
    // u1 = 2 devices both delivered; u2 = muted (skipped); u3 = 1 device errored.
    const { svc } = makeService(db, {
      sendDetailed: async () => ({ usersReached: 1, deliveredDevices: 2, usersSkipped: 1, usersFailed: 1 }),
    });

    const res = await svc.sendAdminBroadcast('admin-1', dto);

    // OLD BUG this pins: delivered=2 devices → failed = 3-2 = 1 (wrong on
    // both axes — u1 double-counted, u2/u3 conflated). New contract:
    // usersReached 1, usersFailed 1, usersSkipped 1 — never negative.
    expect(res.usersReached).toBe(1);
    expect(res.usersFailed).toBe(1);
    expect(res.usersSkipped).toBe(1);
  });

  it('per-sender rate limit: 6th send within the hour → 429 (atomic INCR, fail-closed)', async () => {
    const { db } = makeDb({ allUserIds: ['u1'] });
    const counters = new Map<string, number>();
    const cache = {
      store: {
        client: {
          incr: async (k: string) => {
            const next = (counters.get(k) ?? 0) + 1;
            counters.set(k, next);
            return next;
          },
          expire: async () => undefined,
          del: async (k: string) => {
            counters.delete(k);
          },
        },
      },
    } as never;
    const { db: db2 } = makeDb({ allUserIds: ['u1'] });
    const svcWithCache = new BroadcastsService(
      db2 as never,
      { sendPushDetailed: async () => ({ usersReached: 1, deliveredDevices: 1, usersSkipped: 0, usersFailed: 0 }) } as never,
      { record: async () => ({ activityId: 'act-1', createdAt: new Date('2026-12-02T12:00:00Z') }) } as never,
      { log: async () => undefined } as never,
      cache,
    );
    for (let i = 0; i < 5; i++) {
      await svcWithCache.sendAdminBroadcast('admin-1', dto);
    }
    await expect(svcWithCache.sendAdminBroadcast('admin-1', dto)).rejects.toMatchObject({ status: 429 });
  });

  it('concurrent sends share the atomic counter (INCR race pin — r6)', async () => {
    const counters = new Map<string, number>();
    const cache = {
      store: {
        client: {
          incr: async (k: string) => {
            const next = (counters.get(k) ?? 0) + 1;
            counters.set(k, next);
            return next;
          },
          expire: async () => undefined,
          del: async (k: string) => {
            counters.delete(k);
          },
        },
      },
    } as never;
    const makeOne = () => {
      const { db } = makeDb({ allUserIds: ['u1'] });
      return new BroadcastsService(
        db as never,
        { sendPushDetailed: async () => ({ usersReached: 1, deliveredDevices: 1, usersSkipped: 0, usersFailed: 0 }) } as never,
        { record: async () => ({ activityId: 'act-1', createdAt: new Date('2026-12-02T12:00:00Z') }) } as never,
        { log: async () => undefined } as never,
        cache,
      );
    };
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => makeOne().sendAdminBroadcast('admin-1', dto)));
    const ok = results.filter((r) => r.status === 'fulfilled').length;
    const rejected = results.filter((r) => r.status === 'rejected').length;
    expect(ok).toBe(5); // exactly RATE_LIMIT pass — no stale-read duplication
    expect(rejected).toBe(3);
    expect(counters.get('broadcast:rate:admin-1')).toBe(8);
  });

  it('rate limiter with NO cache injected → 503 REFUSAL, never fail-open (PR-Agent r5 pin)', async () => {
    const { db } = makeDb({ allUserIds: ['u1'] });
    const pushes = jest.fn();
    const svcNoCache = new BroadcastsService(
      db as never,
      { sendPushDetailed: pushes } as never,
      { record: async () => ({ activityId: 'act-1', createdAt: new Date() }) } as never,
      { log: async () => undefined } as never,
      undefined, // cache deliberately absent
    );
    await expect(svcNoCache.sendAdminBroadcast('admin-1', dto)).rejects.toMatchObject({ status: 503 });
    expect(pushes).not.toHaveBeenCalled();
  });

  it('bell row carries the content snapshot + excludeActor false', async () => {
    const { db } = makeDb({ allUserIds: ['u1'] });
    const { svc, recordCalls } = makeService(db, { sendDetailed: async () => ({ usersReached: 1, deliveredDevices: 1, usersSkipped: 0, usersFailed: 0 }) });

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
        usersReached: 1,
        usersFailed: 0,
        usersSkipped: 0,
      }),
    );
  });

  it('partner broadcast re-verifies venue OWNERSHIP server-side (403 on foreign venue)', async () => {
    const { db } = makeDb({ venue: { id: 'v-1', name: 'Club A', ownerId: 'owner-9' } });
    const { svc } = makeService(db, { sendDetailed: async () => ({ usersReached: 0, deliveredDevices: 0, usersSkipped: 0, usersFailed: 0 }) });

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
    const { svc, recordCalls } = makeService(db, { sendDetailed: async () => ({ usersReached: 2, deliveredDevices: 2, usersSkipped: 0, usersFailed: 0 }) });

    const res = await svc.sendPartnerBroadcast('owner-1', { ...dto, venueId: 'v-1' } as unknown as PartnerBroadcastDto);

    expect(res.audience).toBe('venue');
    expect(res.venueId).toBe('v-1');
    expect(res.recipients).toBe(2);
    expect(res.usersReached).toBe(2);
    expect(recordCalls).toHaveLength(1);
    expect(recordCalls[0].content).toEqual(
      expect.objectContaining({ audience: 'venue', venueId: 'v-1', venueName: 'Club A', recipients: 2, usersReached: 2, usersFailed: 0, usersSkipped: 0 }),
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
    const { svc } = makeService(db, { sendDetailed: async () => ({ usersReached: 0, deliveredDevices: 0, usersSkipped: 0, usersFailed: 0 }) });

    await expect(
      svc.sendPartnerBroadcast('owner-1', { ...dto, venueId: 'v-missing' } as unknown as PartnerBroadcastDto),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'BROADCAST_VENUE_NOT_FOUND' }),
      status: 404,
    });
  });
});

// ─── P2-532 (run #307): drill pagination + truthful envelope ───────────────
describe('BroadcastsService.listBroadcastDeliveries pagination (P2-532)', () => {
  /** Flatten a drizzle `sql` object into its literal text (queryChunks are a
   *  mix of {value:[...]}, nested fragments, and raw params). Used to route
   *  the stub by SQL shape — String(query) yields "[object Object]" and
   *  NEVER the SQL. */
  function sqlText(query: unknown): string {
    const chunks = (query as { queryChunks?: unknown[] }).queryChunks ?? [];
    return chunks
      .map((c) => {
        if (c && typeof c === 'object') {
          if ('value' in c) return String((c as { value: unknown[] }).value.join(''));
          if ('queryChunks' in c) return sqlText(c); // nested sql`` fragment
          return String(c); // raw param (string/number)
        }
        return String(c);
      })
      .join('');
  }

  /** db stub whose execute() routes by SQL shape: the bell pre-check
   *  (SELECT id FROM activities …) answers [{id}], the window SELECT
   *  (carries OFFSET/LIMIT) answers `windowRows`, the COUNT answers `total`.
   *  Call order: bell → window → COUNT. */
  function makeDrillDb(opts: { windowRows?: unknown[]; total?: number } = {}) {
    const sqls: string[] = [];
    const db = {
      execute: async (query: unknown) => {
        const s = sqlText(query);
        sqls.push(s);
        if (s.includes('COUNT(*)')) return [{ total: opts.total ?? 0 }];
        if (s.includes('OFFSET')) return opts.windowRows ?? [];
        return [{ id: 'act-broadcast' }]; // bell pre-check
      },
    };
    return { db, sqls };
  }

  function makeDrillSvc(db: unknown) {
    // The service under test only touches db.execute on this path (bell check
    // + window + COUNT all flow through execute); notifications/activities/
    // audit/cache deps are never reached on reads. Minimal stubs keep DI
    // satisfied (ctor order: db, notifications, activities, audit, cache?).
    return new BroadcastsService(
      db as never,
      { sendPushDetailed: async () => ({ usersReached: 0, deliveredDevices: 0, usersSkipped: 0, usersFailed: 0 }) } as never,
      {} as never,
      { logAdminAction: async () => undefined } as never,
      { store: { client: { incr: async () => 1, expire: async () => undefined, del: async () => undefined } } } as never,
    );
  }

  it('defaults: no params → page 1 / perPage 50 / hasMore truthful on a 120-row set', async () => {
    const { db, sqls } = makeDrillDb({ total: 120, windowRows: [{ user_id: 'u1', status: 'delivered', detail: null, full_name: 'A' }] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast');
    expect(res).toEqual({
      items: [{ userId: 'u1', fullName: 'A', status: 'delivered', detail: null }],
      total: 120,
      page: 1,
      perPage: 50,
      hasMore: true, // 1 * 50 < 120
    });
    // The window query carries OFFSET 0 LIMIT 50; the bell pre-check and the
    // COUNT are separate statements.
    expect(sqls.some((s) => s.includes('OFFSET') && s.includes('50'))).toBe(true);
    expect(sqls.some((s) => s.includes('COUNT(*)'))).toBe(true);
  });

  it('page 2 of the same set: OFFSET 50, hasMore stays true', async () => {
    const { db, sqls } = makeDrillDb({ total: 120, windowRows: [] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast', undefined, 2, 50);
    expect(res.page).toBe(2);
    expect(res.hasMore).toBe(true);
    expect(sqls.some((s) => s.includes('OFFSET') && s.includes('50'))).toBe(true);
  });

  it('last page: hasMore flips false (page*perPage >= total)', async () => {
    const { db } = makeDrillDb({ total: 120, windowRows: [] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast', undefined, 3, 50);
    expect(res.hasMore).toBe(false); // 150 >= 120
  });

  it('perPage clamp: 500 → 100 (walker ceiling), hasMore computed on the CLAMPED value', async () => {
    const { db } = makeDrillDb({ total: 250, windowRows: [] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast', undefined, 1, 500);
    expect(res.perPage).toBe(100);
    expect(res.hasMore).toBe(true); // 1*100 < 250 (clamp BEFORE the math)
  });

  it('service-level belt: junk page/perPage (NaN) fall back to safe defaults', async () => {
    const { db } = makeDrillDb({ total: 5, windowRows: [] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast', undefined, NaN, 0);
    expect(res.page).toBe(1);
    expect(res.perPage).toBe(50);
    expect(res.hasMore).toBe(false); // 50 >= 5
  });

  it('non-broadcast activity id → uniform 404 (unchanged)', async () => {
    const { db } = makeDrillDb({ total: 0, windowRows: [] });
    // Bell check answers empty → the FIRST execute returns [] → 404 before any window query.
    const dbNoBell = {
      execute: async () => [] as Array<Record<string, unknown>>,
    };
    void db;
    const svc = makeDrillSvc(dbNoBell);
    await expect(svc.listBroadcastDeliveries('act-not-a-broadcast')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('status filter rides BOTH the window and the COUNT (same WHERE)', async () => {
    const { db, sqls } = makeDrillDb({ total: 7, windowRows: [] });
    const svc = makeDrillSvc(db);
    const res = await svc.listBroadcastDeliveries('act-broadcast', 'failed', 1, 50);
    expect(res.total).toBe(7);
    const window = sqls.find((s) => s.includes('OFFSET')) ?? '';
    const count = sqls.find((s) => s.includes('COUNT(*)')) ?? '';
    expect(window).toContain('bd.status');
    expect(count).toContain('bd.status');
  });

  it('r1 stable sort: sort=stable orders by user_id ONLY — no mutable bd.status rank', async () => {
    const { db, sqls } = makeDrillDb({ total: 250, windowRows: [] });
    const svc = makeDrillSvc(db);
    await svc.listBroadcastDeliveries('act-broadcast', undefined, 1, 100, 'stable');
    const window = sqls.find((s) => s.includes('OFFSET')) ?? '';
    const orderBy = window.slice(window.indexOf('ORDER BY'));
    expect(orderBy).toContain('ORDER BY bd.user_id');
    expect(orderBy).not.toContain('bd.status'); // mutable rank GONE from the order itself
  });

  it('r1 default sort keeps the failed-first rank (pager view unchanged)', async () => {
    const { db, sqls } = makeDrillDb({ total: 120, windowRows: [] });
    const svc = makeDrillSvc(db);
    await svc.listBroadcastDeliveries('act-broadcast', undefined, 1, 50, 'default');
    const window = sqls.find((s) => s.includes('OFFSET')) ?? '';
    expect(window).toContain("WHEN 'failed' THEN 0");
    expect(window).toContain('bd.user_id'); // tiebreaker still present
  });

  it('r1 controller passes sort=stable through (whitelist; junk → default) (source pins)', () => {
    const src = readFileSync(join(__dirname, 'broadcasts.controller.ts'), 'utf-8');
    expect(src).toContain("sort === 'stable' ? 'stable' : 'default'");
    expect(src).toContain("@Query('sort') sort?: string");
  });

  it('deterministic paging: ORDER BY carries the user_id tiebreaker (source pin)', () => {
    const src = readFileSync(join(__dirname, 'broadcasts.service.ts'), 'utf-8');
    const m = src.match(/ORDER BY CASE bd\.status[\s\S]*?bd\.user_id/);
    expect(m).toBeTruthy();
  });

  it('the 2000-row silent cap is GONE (source pin — no LIMIT 2000 in the drill path)', () => {
    const src = readFileSync(join(__dirname, 'broadcasts.service.ts'), 'utf-8');
    expect(src).not.toContain('LIMIT 2000');
  });

  it('controller guards: junk page/perPage hit parseIntParam defaults + perPage ceiling (source pins)', () => {
    const src = readFileSync(join(__dirname, 'broadcasts.controller.ts'), 'utf-8');
    expect(src).toContain("parseIntParam(page, 1)");
    expect(src).toContain("parseIntParam(perPage, 50)");
    expect(src).toContain('Math.min(100, parseIntParam(perPage, 50))');
  });
});
