import { UsersService } from './users.service';
import type { JwtService } from '@nestjs/jwt';
import type { ConfigService } from '@nestjs/config';

/**
 * D-20261204-03 — PDPL export covers the user's OWN authored content.
 *
 * exportUserData() previously shipped schemaVersion 1 (profile, matches,
 * wallet, transactions, disputes, reports, activities, push metadata) while
 * the privacy notice promised chat/messages/reviews. This spec pins the
 * v2 contract:
 *
 * 1. schemaVersion === 2.
 * 2. match_messages / personal_messages / venue_reviews are present, queried
 *    by the USER'S OWN authorship (user_id / sender_id / user_id) — other
 *    players' content in shared lobbies is third-party data and stays out.
 * 3. The response includes every v1 section (no regression).
 *
 * The DB is stubbed (purge-spec pattern); queries are asserted by SQL text.
 */
describe('UsersService exportUserData v2 (D-20261204-03)', () => {
  const UID = 'aaaa1111-0000-4000-8000-000000000001';

  /** Stub DB: each select().from().where() records the table + SQL. The
   *  FIRST select (profile read) returns a user row; the rest return []. */
  function makeDb() {
    const selects: { sql: string }[] = [];
    let selectCount = 0;
    const db = {
      select: () => ({
        from: (table: unknown) => ({
          where: (clause: unknown) => {
            const { PgDialect } = require('drizzle-orm/pg-core') as typeof import('drizzle-orm/pg-core');
            selects.push({ sql: new PgDialect().sqlToQuery(clause as never).sql });
            selectCount += 1;
            const rows = selectCount === 1 ? [{ id: UID }] : [];
            const after = {
              limit: () => Promise.resolve(selectCount === 1 ? [{ id: UID }] : []),
              orderBy: () => {
                const orderThen = {
                  limit: () => Promise.resolve(rows),
                };
                return Object.assign(Promise.resolve(rows), orderThen);
              },
            };
            return Object.assign(Promise.resolve(rows), after);
          },
          orderBy: () => Promise.resolve([]),
        }),
      }),
      execute: () => Promise.resolve([]),
      query: {},
      transaction: async (cb: (tx: unknown) => unknown) => cb(db),
    };
    return { db, selects };
  }

  it('export includes own chat, DMs and reviews with schemaVersion 2', async () => {
    const { db, selects } = makeDb();
    const svc = new UsersService(db as never, {} as JwtService, {} as ConfigService);
    const out = (await svc.exportUserData(UID)) as Record<string, unknown>;

    expect(out.schemaVersion).toBe(2);
    // v1 sections all still present.
    for (const key of ['profile', 'matches', 'wallet', 'transactions', 'disputes', 'reports', 'activities', 'push_subscriptions']) {
      expect(out[key]).toBeDefined();
    }
    // v2 sections present (arrays even when empty).
    expect(Array.isArray(out.match_messages)).toBe(true);
    expect(Array.isArray(out.personal_messages)).toBe(true);
    expect(Array.isArray(out.venue_reviews)).toBe(true);

    // Own-authorship scoping: the WHERE clauses must bind OUR id on the
    // author column — not a conversation/lobby membership predicate that
    // would pull in other players' content.
    const sqls = selects.map((s) => s.sql);
    expect(sqls.some((s) => s.includes('"match_messages"."user_id"') && s.includes('$1'))).toBe(true);
    expect(sqls.some((s) => s.includes('"personal_messages"."sender_id"') && s.includes('$1'))).toBe(true);
    expect(sqls.some((s) => s.includes('"venue_reviews"."user_id"') && s.includes('$1'))).toBe(true);
  });
});
