/**
 * D-20261208-02 (run #261): calendar-feed privacy guards.
 *
 * The subscribe-feed capability token must not outlive the account:
 *   1. getCalendarFeedOwner resolves ONLY live owners — the WHERE carries
 *      `deleted_at is NULL` AND `banned_at is NULL` next to the token match,
 *      so a deleted/banned owner's feed URL joins unknown/revoked tokens in
 *      the uniform 404 (no enumeration).
 *   2. softDelete clears calendar_token in the SAME update that stamps
 *      deleted_at (the calendar app starts 404ing immediately).
 *   3. purgeExpiredAccounts clears calendar_token in the anonymizing update
 *      (a purged ghost's token never resolves again).
 *
 * Real UsersService (house convention — real-service pins, no mock shells).
 * WHERE guards are asserted against the REAL rendered SQL via PgDialect —
 * not against captured drizzle fragment objects (a spy on `.where()` would
 * pass even if the guards were never wired into the query).
 */
import { UsersService } from './users.service';
import { PgDialect } from 'drizzle-orm/pg-core';

describe('UsersService calendar-feed privacy guards (D-20261208-02)', () => {
  const TOKEN = 'tok'.repeat(14) + 'a'; // 43 chars, matches production shape

  function makeSvc(db: unknown, extra?: { jwtSign?: () => string }) {
    const jwt = { sign: extra?.jwtSign ?? (() => 'restore-token') };
    return new UsersService(
      db as never,
      jwt as never,
      {} as never,
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
    );
  }

  it('getCalendarFeedOwner WHERE guards on live accounts only (real SQL pin)', async () => {
    let rendered = '';
    const db = {
      select: () => ({
        from: () => ({
          where: (expr: unknown) => ({
            limit: () => {
              rendered = new PgDialect().sqlToQuery(expr as never).sql;
              return Promise.resolve([]); // no live owner → null (feed 404s)
            },
          }),
        }),
      }),
    };
    const svc = makeSvc(db);
    const owner = await svc.getCalendarFeedOwner(TOKEN);
    expect(owner).toBeNull();
    // The guard tripwire: token match + BOTH liveness predicates.
    expect(rendered).toContain('"users"."calendar_token" = $1');
    expect(rendered).toContain('"users"."deleted_at" is null');
    expect(rendered).toContain('"users"."banned_at" is null');
  });

  it('getCalendarFeedOwner still resolves a LIVE owner (no over-blocking)', async () => {
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => Promise.resolve([{ id: 'owner-live' }]),
          }),
        }),
      }),
    };
    const svc = makeSvc(db);
    const owner = await svc.getCalendarFeedOwner(TOKEN);
    expect(owner).toEqual({ id: 'owner-live' });
  });

  it('softDelete clears calendar_token in the SAME update as deleted_at', async () => {
    const setCalls: Array<Record<string, unknown>> = [];
    const deletedAt = new Date('2026-12-08T12:00:00Z');
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve([
                { id: 'u1', phone: '+966500000001', role: 'Player', deleted_at: null },
              ]),
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          setCalls.push(vals);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ deleted_at: deletedAt }]),
            }),
          };
        },
      }),
      delete: () => ({
        where: () => ({ execute: () => Promise.resolve() }),
      }),
    };
    const svc = makeSvc(db);
    const res = await svc.softDelete('u1');
    expect(res.deleted_at).toBe(deletedAt);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].calendar_token).toBeNull();
    expect(setCalls[0].deleted_at).toBeInstanceOf(Date);
    // updated_at rides withTimestamp (P2-445-era convention).
    expect(setCalls[0].updated_at).toBeInstanceOf(Date);
  });

  it('purgeExpiredAccounts clears calendar_token in the anonymizing update', async () => {
    const setCalls: Array<Record<string, unknown>> = [];
    const tx = {
      select: () => ({
        from: () => ({
          where: () =>
            Promise.resolve([{ id: 'ghost-1', avatar_url: null }]),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => {
          setCalls.push(vals);
          return {
            where: () => ({
              returning: () => Promise.resolve([{ id: 'ghost-1' }]),
            }),
          };
        },
      }),
      delete: () => ({
        where: () => ({ execute: () => Promise.resolve() }),
      }),
    };
    const db = {
      transaction: (fn: (t: unknown) => Promise<unknown>) => fn(tx),
    };
    const svc = makeSvc(db);
    const count = await svc.purgeExpiredAccounts();
    expect(count).toBe(1);
    expect(setCalls).toHaveLength(1);
    expect(setCalls[0].calendar_token).toBeNull();
    // Erasure invariants already pinned by users.export-v2.spec.ts remain:
    // identity columns still null; the ghost's phone is anonymized (the
    // set value is a drizzle sql`` fragment — render it to assert).
    expect(setCalls[0].email).toBeNull();
    const phoneSql = new PgDialect().sqlToQuery(setCalls[0].phone as never).sql;
    expect(phoneSql).toContain('purged-');
  });
});
