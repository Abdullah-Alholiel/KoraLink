/**
 * P2-457 (run #264): GET /users/me/calendar-token — flag-only status read
 * for the My Games subscribe row.
 *
 * House convention: real UsersService (no mock shells). The contract pins:
 *  1. enabled=true / false track the stored token exactly.
 *  2. The response carries ONLY { enabled } — the capability token itself
 *     is never re-served by a status read (it stays copy-only via POST).
 *  3. An unknown user keeps the uniform 404.
 */
import { UsersService } from './users.service';
import { NotFoundException } from '@nestjs/common';

describe('UsersService.getCalendarTokenStatus (P2-457)', () => {
  const OWNER = 'owner-1';

  function makeSvc(db: unknown) {
    return new UsersService(
      db as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );
  }

  function makeDb(token: string | null, rows?: Array<Record<string, unknown>>) {
    return {
      select: () => ({
        from: () => ({
          where: () => ({
            limit: () =>
              Promise.resolve(rows ?? [{ calendar_token: token }]),
          }),
        }),
      }),
    };
  }

  it('returns { enabled: true } when a token exists — and NEVER leaks the token', async () => {
    const token = 't'.repeat(43);
    const svc = makeSvc(makeDb(token));
    const res = await svc.getCalendarTokenStatus(OWNER);
    expect(res).toEqual({ enabled: true });
    expect(JSON.stringify(res)).not.toContain(token);
    expect(JSON.stringify(res)).not.toMatch(/feedUrl|webcalUrl|token/i);
  });

  it('returns { enabled: false } when no token exists', async () => {
    const svc = makeSvc(makeDb(null));
    const res = await svc.getCalendarTokenStatus(OWNER);
    expect(res).toEqual({ enabled: false });
  });

  it('404s when the user row is absent (uniform with the rest of the module)', async () => {
    const svc = makeSvc(makeDb(null, []));
    await expect(svc.getCalendarTokenStatus(OWNER)).rejects.toThrow(
      NotFoundException,
    );
  });
});
