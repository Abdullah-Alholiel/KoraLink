/**
 * P2-446 (run #260): ICS subscribe-feed capability token + feed builder.
 * Real UsersService (house convention — real-service pins, no mock shells).
 */
import { UsersService } from './users.service';
import { CalendarFeedController } from './calendar-feed.controller';
import { ConfigService } from '@nestjs/config';
import { NotFoundException } from '@nestjs/common';

describe('UsersService calendar feed (P2-446)', () => {
  const OWNER = 'owner-1';

  function makeDb(opts: {
    existingToken?: string | null;
    ensureUpdateReturns?: boolean;
    revokeReturns?: boolean;
    ownerFound?: boolean;
    feedRows?: Array<Record<string, unknown>>;
  }) {
    const updateSetCols: Array<string | null> = [];
    const db = {
      select: (projection: unknown) => ({
        from: (table: unknown) => ({
          where: () => ({
            limit: () => {
              // Both selects resolve single rows; the owner lookup uses
              // eq(users.calendar_token, ...) — the caller distinguishes by
              // opts, tests assert shape below.
              void table;
              void projection;
              if (opts.ownerFound === false && opts.existingToken === undefined) return Promise.resolve([]);
              if (opts.existingToken !== undefined) {
                const tok = opts.existingToken as string | null;
                return Promise.resolve([{ calendar_token: tok }]);
              }
              return Promise.resolve(opts.ownerFound === false ? [] : [{ id: OWNER }]);
            },
          }),
        }),
      }),
      update: () => ({
        set: (vals: Record<string, unknown>) => ({
          where: () => ({
            returning: () => {
              const setTok = (vals.calendar_token ?? null) as string | null;
              updateSetCols.push(setTok);
              if (setTok === null) {
                return Promise.resolve(opts.revokeReturns ? [{ id: OWNER }] : []);
              }
              return Promise.resolve(
                opts.ensureUpdateReturns === false ? [] : [{ calendar_token: setTok }],
              );
            },
          }),
        }),
      }),
      execute: () => Promise.resolve(opts.feedRows ?? []),
    };
    return { db, updateSetCols };
  }

  function makeSvc(db: unknown) {
    return new UsersService(db as never, {} as never, {} as never, {} as never, {} as never, {} as never, {} as never);
  }

  it('ensureCalendarToken returns the existing token without an UPDATE', async () => {
    const { db, updateSetCols } = makeDb({ existingToken: 'existing-tok' });
    const svc = makeSvc(db);
    const res = await svc.ensureCalendarToken(OWNER);
    expect(res.token).toBe('existing-tok');
    expect(updateSetCols).toHaveLength(0);
  });

  it('ensureCalendarToken mints a 43-char base64url token when absent', async () => {
    const { db, updateSetCols } = makeDb({ existingToken: null, ensureUpdateReturns: true });
    const svc = makeSvc(db);
    const res = await svc.ensureCalendarToken(OWNER);
    expect(res.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(updateSetCols).toEqual([res.token]);
  });

  it('ensureCalendarToken re-reads the winner token on a concurrent-ensure race', async () => {
    const dbRaw = makeDb({ existingToken: null, ensureUpdateReturns: false });
    // After the losing UPDATE, the re-read must see the winner's token —
    // model it by flipping existingToken for the second select.
    const calls: number[] = [];
    const db = {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () => {
              calls.push(1);
              // first call = pre-check (no token), second = post-race re-read
              return Promise.resolve(
                calls.length === 1 ? [{ calendar_token: null }] : [{ calendar_token: 'winner-tok' }],
              );
            },
          }),
        }),
      }),
      update: () => ({
        set: () => ({
          where: () => ({ returning: () => Promise.resolve([]) }),
        }),
      }),
    };
    void dbRaw;
    const svc = makeSvc(db);
    const res = await svc.ensureCalendarToken(OWNER);
    expect(res.token).toBe('winner-tok');
  });

  it('revokeCalendarToken 404s when nothing was active', async () => {
    const { db } = makeDb({ revokeReturns: false });
    const svc = makeSvc(db);
    await expect(svc.revokeCalendarToken(OWNER)).rejects.toMatchObject({ status: 404 });
  });

  it('revokeCalendarToken nulls the token when a feed was active', async () => {
    const { db, updateSetCols } = makeDb({ revokeReturns: true });
    const svc = makeSvc(db);
    await expect(svc.revokeCalendarToken(OWNER)).resolves.toBeUndefined();
    expect(updateSetCols).toEqual([null]);
  });

  it('getCalendarFeed returns [] for an unknown token (no throw)', async () => {
    const { db } = makeDb({ ownerFound: false });
    const svc = makeSvc(db);
    await expect(svc.getCalendarFeed('x'.repeat(43))).resolves.toEqual([]);
  });

  it('getCalendarFeed maps roster rows for a known token', async () => {
    const { db } = makeDb({
      ownerFound: true,
      feedRows: [
        {
          id: 'm1',
          title: 'Tuesday Padel',
          match_type: 'Casual',
          gender_rule: 'men only',
          scheduled_at: '2026-12-10T18:00:00.000Z',
          duration_mins: 90,
          venue_name: 'Riyadh Arena',
          venue_address: 'Gate 4',
        },
      ],
    });
    const svc = makeSvc(db);
    const rows = await svc.getCalendarFeed('y'.repeat(43));
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      id: 'm1',
      title: 'Tuesday Padel',
      duration_mins: 90,
      venue_name: 'Riyadh Arena',
    });
  });
});

describe('CalendarFeedController (P2-446)', () => {
  function makeController(events: Array<Record<string, unknown>> | 'EMPTY') {
    const svc = {
      getCalendarFeed: jest.fn().mockResolvedValue(events === 'EMPTY' ? [] : events),
      getCalendarFeedOwner: jest.fn().mockResolvedValue({ id: 'owner-1' }),
    };
    const config = { get: (k: string, d?: unknown) => (k === 'PLAYER_URL' ? 'https://pwa.example' : d) };
    const res = {
      headers: {} as Record<string, string>,
      body: '' as string,
      setHeader(k: string, v: string) {
        this.headers[k] = v;
      },
      send(b: string) {
        this.body = b;
        return this;
      },
    };
    const ctrl = new CalendarFeedController(svc as never, config as unknown as ConfigService);
    return { ctrl, svc, res };
  }

  const EV = {
    id: 'm1',
    title: 'Cup "Final" \n injected',
    match_type: 'Casual',
    gender_rule: 'men only',
    scheduled_at: '2026-12-10T18:00:00.000Z',
    duration_mins: 90,
    venue_name: 'Riyadh Arena',
    venue_address: 'Gate 4',
  };

  it('bad token shapes 404 without a service call (44 chars / dots / path)', async () => {
    const { ctrl, svc } = makeController([]);
    for (const bad of ['a'.repeat(44), 'x'.repeat(43) + '.', '../etc/passwd'.padEnd(43, 'a')]) {
      await expect(ctrl.getCalendarFeed(bad, {} as never)).rejects.toMatchObject({ status: 404 });
    }
    expect(svc.getCalendarFeed).not.toHaveBeenCalled();
  });

  it('empty/revoked token renders a uniform 404 (no existence leak)', async () => {
    // Owner lookup resolves null for unknown AND revoked tokens (PR-Agent
    // #360 r1 fix: the EMPTY-ROSTER case is NOT here anymore — a valid token
    // renders an empty VCALENDAR so the first post-subscribe fetch succeeds).
    const { ctrl, svc } = makeController('EMPTY');
    (svc.getCalendarFeedOwner as jest.Mock).mockResolvedValue(null);
    await expect(ctrl.getCalendarFeed('y'.repeat(43), {} as never)).rejects.toMatchObject({
      status: 404,
    });
    expect(svc.getCalendarFeed).not.toHaveBeenCalled();
  });

  it('valid token with an empty roster renders an empty VCALENDAR (200) — PR-Agent #360 r1 pin', async () => {
    // A user who subscribes before having upcoming matches must NOT get a
    // failing first fetch — some calendar clients surface "subscription
    // failed" or drop the subscription on it.
    const { ctrl, res, svc } = makeController('EMPTY');
    (svc.getCalendarFeedOwner as jest.Mock).mockResolvedValue({ id: 'owner-1' });
    await ctrl.getCalendarFeed('y'.repeat(43), res as never);
    expect(res.headers['Content-Type']).toContain('text/calendar');
    expect(res.body).toContain('BEGIN:VCALENDAR');
    expect(res.body).toContain('END:VCALENDAR');
    expect(res.body).not.toContain('BEGIN:VEVENT');
  });

  it('renders a VCALENDAR with escaped text, stable UID and player URL', async () => {
    const { ctrl, res } = makeController([EV]);
    await ctrl.getCalendarFeed('z'.repeat(43), res as never);
    expect(res.headers['Content-Type']).toContain('text/calendar');
    const body = res.body;
    expect(body).toContain('BEGIN:VCALENDAR');
    expect(body).toContain('UID:m1@koralink');
    // RFC 5545 §3.3.11: `;` `,` `\` and newlines are escaped (quotes pass
    // through — not in the escape set); newline split neutralized as literal \n
    expect(body).toContain('SUMMARY:Cup "Final" \\n injected');
    expect(body).toContain('LOCATION:Riyadh Arena\\, Gate 4');
    expect(body).toContain('URL:https://pwa.example/match/m1');
    expect(body).toContain('DTSTART:20261210T180000Z');
    expect(body).toContain('DTEND:20261210T193000Z');
    expect(body.split('\r\n').length).toBeGreaterThan(10);
  });

  it('omits LOCATION when the venue join resolves nothing', async () => {
    const { ctrl, res } = makeController([{ ...EV, venue_name: null, venue_address: null }]);
    await ctrl.getCalendarFeed('z'.repeat(43), res as never);
    expect(res.body).not.toContain('LOCATION:');
    expect(res.body).toContain('SUMMARY:');
  });

  it('throwing NotFoundException is the NotFoundException class', async () => {
    expect(new NotFoundException('Calendar feed not found.').getStatus()).toBe(404);
  });
});
