/**
 * P2-455 (run #262): player announcements — verb-filtered notifications.
 *
 * GET /users/me/notifications?verb=broadcast narrows the SAME directed feed
 * to the ops/venue announcement subset (broadcast_sent) — additive predicate
 * on BOTH the rows query and the COUNT query (a filter that paginates rows
 * but not the count lies about hasMore). Unknown verb values are rejected
 * (whitelist: only 'broadcast' is supported) — a silent ignore would serve
 * the unfiltered feed under a filter the UI believes is active.
 *
 * Real ActivitiesService (house convention — real-service pins, no mock
 * shells). WHERE guards are asserted against the REAL rendered SQL via
 * PgDialect — not against captured drizzle fragment objects.
 */
import { ActivitiesService } from './activities.service';
import { PgDialect } from 'drizzle-orm/pg-core';
import { BadRequestException } from '@nestjs/common';

describe('ActivitiesService notifications verb filter (P2-455)', () => {
  const USER = 'user-123';

  /** Captures the rendered SQL of each db.execute call, in order. */
  function makeDb() {
    const rendered: string[] = [];
    const db = {
      execute: (frag: unknown) => {
        rendered.push(new PgDialect().sqlToQuery(frag as never).sql);
        return Promise.resolve([] as unknown[]);
      },
    };
    return { db, rendered };
  }

  function makeSvc(db: unknown) {
    return new ActivitiesService(db as never, undefined, undefined);
  }

  it('verb=broadcast adds the broadcast_sent predicate to the ROWS query (real SQL pin)', async () => {
    const { db, rendered } = makeDb();
    const svc = makeSvc(db);
    await svc.getNotifications(USER, 1, 20, 'broadcast');
    expect(rendered.length).toBeGreaterThanOrEqual(1);
    // The filter predicate is present…
    expect(rendered[0]).toContain("a.verb = 'broadcast_sent'");
    // …AND the directed-feed clause stays — announcements are a SUBSET of
    // the directed feed, never a replacement (additive AND, not a
    // short-circuit of the feed clause; the verb LIST names broadcast_sent
    // because it IS a directed verb, so assert on the filter form, which
    // only exists when the filter is wired).
    expect(rendered[0]).toContain('ANY(ARRAY[');
    expect(rendered[0]).toContain('fi.recipient_id = $1');
  });

  it('verb=broadcast adds the SAME predicate to the COUNT query (hasMore stays truthful)', async () => {
    const { db, rendered } = makeDb();
    const svc = makeSvc(db);
    const res = await svc.getNotifications(USER, 1, 20, 'broadcast');
    expect(res).toEqual({ items: [], total: 0, hasMore: false });
    // execute call #2 = the COUNT query — the filter MUST be present there.
    expect(rendered.length).toBeGreaterThanOrEqual(2);
    expect(rendered[1]).toContain('COUNT(*)');
    expect(rendered[1]).toContain("a.verb = 'broadcast_sent'");
  });

  it('no verb filter → rendered SQL carries NO broadcast FILTER predicate (all feed unchanged)', async () => {
    const { db, rendered } = makeDb();
    const svc = makeSvc(db);
    await svc.getNotifications(USER, 1, 20);
    for (const sql of rendered) {
      // The VERB-LIST array may name broadcast_sent (it is a directed verb);
      // the standalone filter predicate must NOT be present.
      expect(sql).not.toContain("a.verb = 'broadcast_sent'");
    }
    // And the directed clause is still there (bell behavior untouched).
    expect(rendered[0]).toContain('ANY(ARRAY[');
  });

  it('unknown verb value → BadRequestException (whitelist, no silent widening)', async () => {
    const { db } = makeDb();
    const svc = makeSvc(db);
    await expect(
      svc.getNotifications(USER, 1, 20, 'messaged' as never),
    ).rejects.toBeInstanceOf(BadRequestException);
    await expect(
      svc.getNotifications(USER, 1, 20, 'broadcast_sent' as never),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
