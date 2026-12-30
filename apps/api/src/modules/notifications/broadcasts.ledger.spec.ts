import { BroadcastsService } from './broadcasts.service';
import { NotificationsService } from './notifications.service';
import { ConfigService } from '@nestjs/config';
import { ActivitiesService } from '../activities/activities.service';
import { AuditService } from '../admin/audit.service';
import { PgDialect } from 'drizzle-orm/pg-core';

jest.mock('web-push', () => ({
  setVapidDetails: jest.fn(),
  sendNotification: jest.fn(),
}));

/**
 * P2-433 (run #259): the broadcast per-delivery ledger. Real
 * NotificationsService (no mocks of the unit under test) driven by a stub DB;
 * asserts the ledger write SHAPE and the derivation rules:
 *   delivered = ANY device accepted; failed = all errored (detail = first
 * error); skipped = muted/quiet/no-sub (detail = reason); the ledger failure
 * is swallowed (logged), never thrown.
 */
describe('BroadcastsService — P2-433 per-delivery ledger (real NotificationsService)', () => {
  type InsertCall = { table: unknown; values: Array<Record<string, unknown>>; conflict?: boolean };

  function makeDb(opts: {
    allUserIds: string[];
    /** push_subscriptions rows returned by the fan-out select. */
    subs: Array<{
      user_id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
      locale: string;
      push_muted: boolean | null;
      quiet_enabled: boolean | null;
      quiet_start_hour: number | null;
      quiet_end_hour: number | null;
    }>;
    ledgerInsertShouldFail?: boolean;
    /** P2-513: user_ids the unique index already holds — returning() omits them. */
    ledgerInsertConflicts?: string[];
    /** Return a broadcast bell row for the drill-down is-a check (run #260 pin). */
    isBroadcast?: boolean;
  }) {
    const insertCalls: InsertCall[] = [];
    const selectCalls: unknown[] = [];
    const db = {
      select: (projection: unknown) => {
        selectCalls.push(projection);
        const isSubsQuery =
          projection !== undefined &&
          typeof projection === 'object' &&
          projection !== null &&
          'endpoint' in (projection as Record<string, unknown>);
        return {
          from: () => ({
            innerJoin: () => ({
              where: () => Promise.resolve(isSubsQuery ? opts.subs : undefined),
            }),
            where: () =>
              Promise.resolve(
                isSubsQuery ? opts.subs : opts.allUserIds.map((id) => ({ id })),
              ),
          }),
        };
      },
      execute: (query: unknown) => {
        // Render the REAL SQL text (house pattern: audit-list.actor.spec.ts).
        // `query.sql` does not exist on drizzle sql`` objects — String() of it
        // was always '[object Object]', so guards below key on actual text.
        const q = new PgDialect().sqlToQuery(query as never).sql;
        // Gate-0 contract (run #260, live-500 regression tripwire): BOTH
        // drill-down queries alias the table `bd` — the COUNT query shares the
        // `filterClause` fragment (`AND bd.status = $n`), so an unaliased
        // `FROM broadcast_deliveries` 500s the ?status= filter (missing
        // FROM-clause entry). Any execute SQL containing `bd.` must declare
        // the alias.
        if (q.includes('bd.') && !q.includes('broadcast_deliveries bd')) {
          return Promise.reject(
            new Error('missing FROM-clause entry for table "bd" (unaliased drill-down query)'),
          );
        }
        if (opts.isBroadcast && q.includes("verb = 'broadcast_sent'")) {
          return Promise.resolve([{ id: 'bell-1' }]);
        }
        return Promise.resolve(opts.allUserIds);
      },
      insert: (table: unknown) => ({
        values: (v: Array<Record<string, unknown>>) => {
          const call: InsertCall = { table, values: v };
          insertCalls.push(call);
          return {
            onConflictDoNothing: () => {
              call.conflict = true;
              if (opts.ledgerInsertShouldFail) {
                // Mirror drizzle: builder methods never reject early — the
                // rejection surfaces at the awaited terminal (.returning).
                // A bare rejected Promise here would leave the chain's
                // `.returning` access undefined AND orphan the rejection
                // (unhandled-rejection crash — hit live, run #305).
                return {
                  returning: () => Promise.reject(new Error('ledger down')),
                };
              }
              // P2-513 (run #305): the real chain ends in `.returning(...)`,
              // so the stub must accept it — a bare promise here would crash
              // the unit under test (`returning is not a function`) and hide
              // the counter semantics from every ledger test.
              return {
                returning: () =>
                  Promise.resolve(
                    call.values
                      .filter(
                        (v) => !(opts.ledgerInsertConflicts ?? []).includes(String(v.user_id)),
                      )
                      .map((v) => ({ userId: v.user_id })),
                  ),
              };
            },
          };
        },
      }),
    };
    return { db, insertCalls, selectCalls };
  }

  function makeConfig(vapid: boolean) {
    return {
      get: (key: string, d?: unknown) => {
        if (key === 'VAPID_PUBLIC_KEY') return vapid ? 'BpkkTestPublicKey_' + 'x'.repeat(60) : undefined;
        if (key === 'VAPID_PRIVATE_KEY') return vapid ? 'test-private-key'.repeat(4) : undefined;
        if (key === 'VAPID_SUBJECT') return 'mailto:test@koralink.test';
        if (key === 'ADMIN_PUSH_HOST_ALLOWLIST') return '';
        return d;
      },
    } as unknown as ConfigService;
  }

  function makeBroadcastSvc(db: unknown) {
    const notifications = new NotificationsService(db as never, makeConfig(true));
    const activities = { record: async () => ({ activityId: 'bell-1', createdAt: new Date() }) };
    const audit = { log: async () => undefined };
    const cache = {
      store: {
        client: { incr: async () => 1, expire: async () => undefined, del: async () => undefined },
      },
    };
    return new BroadcastsService(
      db as never,
      notifications as never,
      activities as never,
      audit as never,
      cache as never,
    );
  }

  function webpushMock(): { sendNotification: jest.Mock } {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const wp = require('web-push') as { sendNotification: jest.Mock };
    return wp;
  }

  const SUB = (userId: string, muted = false) => ({
    user_id: userId,
    // Real FCM endpoint — the fan-out's SSRF re-validation rejects anything
    // outside the push-host allowlist (P0-8) and would ledger 'skipped:
    // invalid stored endpoint' instead of attempting the send.
    endpoint: `https://fcm.googleapis.com/fcm/send/${userId}`,
    p256dh: 'k',
    auth: 'a',
    locale: 'en',
    push_muted: muted,
    quiet_enabled: false,
    quiet_start_hour: null,
    quiet_end_hour: null,
  });

  it('writes delivered rows for users whose device accepted the push', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db, insertCalls } = makeDb({
      allUserIds: ['u1', 'u2'],
      subs: [SUB('u1'), SUB('u2')],
    });
    const svc = makeBroadcastSvc(db);
    await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    const ledger = insertCalls.find((c) => c.values.length === 2);
    expect(ledger).toBeDefined();
    expect(ledger!.conflict).toBe(true);
    const statuses = Object.fromEntries(ledger!.values.map((v) => [v.user_id, v.status]));
    expect(statuses).toEqual({ u1: 'delivered', u2: 'delivered' });
    expect(insertCalls.every((c) => c.values.every((v) => v.detail === null || v.status === 'skipped' || typeof v.detail === 'string'))).toBe(true);
  });

  it('marks failed with the first error message when every device errors', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockRejectedValue(Object.assign(new Error('endpoint 500 boom'), { statusCode: 500 }));
    const { db, insertCalls } = makeDb({ allUserIds: ['u1'], subs: [SUB('u1')] });
    const svc = makeBroadcastSvc(db);
    await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    const ledger = insertCalls.find((c) => c.values.length >= 1);
    expect(ledger).toBeDefined();
    expect(ledger!.values[0]).toMatchObject({ user_id: 'u1', status: 'failed' });
    expect(String(ledger!.values[0].detail)).toContain('endpoint 500 boom');
  });

  it('records skipped with the reason for muted users and no-subscription users', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db, insertCalls } = makeDb({
      allUserIds: ['u1', 'u2'],
      subs: [SUB('u1', true)], // u2 has NO subscription row
    });
    const svc = makeBroadcastSvc(db);
    await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    const ledger = insertCalls.find((c) => c.values.length === 2);
    expect(ledger).toBeDefined();
    const rows = Object.fromEntries(ledger!.values.map((v) => [v.user_id, v]));
    expect(rows.u1).toMatchObject({ status: 'skipped' });
    expect(String(rows.u1.detail)).toContain('muted');
    expect(rows.u2).toMatchObject({ status: 'skipped', detail: 'no subscription' });
  });

  it('P2-513: written counts only rows the ledger actually inserted (conflict-skipped rows excluded)', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    // u2's (activity,user) row already exists (a replayed send) — the real
    // INSERT ... ON CONFLICT DO NOTHING ... RETURNING omits it, so the
    // truthful counter must report written=1 (u1) and NOT credit u2.
    const { db, insertCalls } = makeDb({
      allUserIds: ['u1', 'u2'],
      subs: [SUB('u1'), SUB('u2')],
      ledgerInsertConflicts: ['u2'],
    });
    const svc = makeBroadcastSvc(db);
    // PR-Agent r1 (PR #433) MINOR — REAL: the counters are only observable
    // through the journal line, so assert the VALUES there, not just the
    // source shape (the source tripwire in the next test stays as
    // belt-and-braces but is refactor-brittle on its own).
    const notifications = (
      svc as unknown as {
        notifications: { logger: { log: jest.Mock; error: jest.Mock } };
      }
    ).notifications;
    const logSpy = jest.spyOn(notifications.logger, 'log');
    const errorSpy = jest.spyOn(notifications.logger, 'error');
    const res = await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    // The send itself still succeeds for both users (the ledger is best-effort).
    expect(res.usersReached).toBe(2);
    const ledger = insertCalls.find((c) => c.values.length === 2);
    expect(ledger).toBeDefined();
    expect(ledger!.conflict).toBe(true);
    // The behavioral pin: written=1 (u1 inserted), skipped=1 (u2 conflicted),
    // zero failures — the replayed row is excluded from `written`.
    expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('written=1 skipped=1'));
    expect(errorSpy).not.toHaveBeenCalled();
  });

  it('P2-513: the ledger insert chain ends in .returning({userId}) (counter-source tripwire)', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db, insertCalls } = makeDb({
      allUserIds: ['u1'],
      subs: [SUB('u1')],
      ledgerInsertConflicts: ['u1'],
    });
    const svc = makeBroadcastSvc(db);
    await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    const ledger = insertCalls.find((c) => c.values.length === 1);
    expect(ledger).toBeDefined();
    // The stub's returning() omits conflicted user_ids; writeDeliveryLedger's
    // truthful counter consumes THAT array. If a regression reverts to
    // `written += chunk.length`, this spec still passes shape-wise — the
    // source tripwire below pins the implementation instead.
    expect(ledger!.values[0]).toMatchObject({ user_id: 'u1', status: 'delivered' });
    // SOURCE tripwire: the counter must be fed from the returning() rows,
    // never from the chunk size. Grep the real source (spec-level guard so
    // the semantics cannot silently regress).
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const fs = require('fs');
    const path = require('path');
    const src = fs.readFileSync(
      path.join(__dirname, 'notifications.service.ts'),
      'utf8',
    );
    expect(src).toContain('written += inserted.length');
    expect(src).toContain('skipped += chunk.length - inserted.length');
    expect(src).toContain('.returning({ userId: broadcast_deliveries.user_id })');
    expect(src).not.toContain('written += Math.min(2000');
  });

  it('a ledger write failure never fails the send (logged, swallowed)', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db, insertCalls } = makeDb({
      allUserIds: ['u1'],
      subs: [SUB('u1')],
      ledgerInsertShouldFail: true,
    });
    const svc = makeBroadcastSvc(db);
    const res = await svc.sendAdminBroadcast('admin-1', { title: 'T', body: 'B' } as never);
    expect(res.usersReached).toBe(1); // the push DID go out
  });

  it('the drill-down endpoint shape: listBroadcastDeliveries 404s a non-broadcast activity', async () => {
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db } = makeDb({ allUserIds: ['u1'], subs: [SUB('u1')] });
    const svc = makeBroadcastSvc(db);
    // execute returns [] for the is-a check → NotFoundException
    await expect(svc.listBroadcastDeliveries('nope')).rejects.toMatchObject({
      status: 404,
    });
  });

  it('the ?status= filter resolves — the COUNT query aliases broadcast_deliveries (run #260 live-500 pin)', async () => {
    // Regression: the COUNT query shares `filterClause` (`AND bd.status = $n`)
    // with the rows query. Pre-fix it read `FROM broadcast_deliveries` with NO
    // `bd` alias → PG "missing FROM-clause entry for table bd" → the admin
    // drill-down's filter chips 500ed on staging (caught live, run #260 E2E).
    // The makeDb execute guard above rejects any unaliased `bd.` query, so a
    // regression flips this from resolves → rejects.
    const wp = webpushMock();
    wp.sendNotification.mockResolvedValue(undefined);
    const { db } = makeDb({ allUserIds: ['u1'], subs: [SUB('u1')], isBroadcast: true });
    const svc = makeBroadcastSvc(db);
    await expect(svc.listBroadcastDeliveries('u1', 'skipped')).resolves.toMatchObject({
      total: expect.any(Number),
      items: expect.any(Array),
    });
    await expect(svc.listBroadcastDeliveries('u1', 'delivered')).resolves.toMatchObject({
      total: expect.any(Number),
    });
  });
});
