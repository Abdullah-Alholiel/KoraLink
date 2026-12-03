/**
 * POST /auth/logout + POST /auth/email/logout — t_fab64da1 (owner, 2026-12-02).
 *
 * The defect this locks down: "Log out" never ended the session. The API set
 * an HttpOnly `access_token` cookie (phone verify-otp, email verify-otp,
 * dev-login) but had NO logout route and NO clearCookie anywhere — the PWA's
 * sign-out wiped localStorage only, and a cookie-only GET /users/me still
 * returned 200 for the cookie's full 7-day life.
 *
 * What these specs pin:
 *  1. The logout routes EXIST on both surfaces and clear the cookie with
 *     EXACTLY the attributes verify-otp sets it with (Express only deletes a
 *     cookie when the name + attributes match the set — a drifted clear is a
 *     silent no-op).
 *  2. `clearSessionCookie` sends BOTH the shortest-maxAge overwrite (removes
 *     a value even if a legacy cookie's attributes differ) and the matched
 *     clearCookie.
 *  3. The route answers 204 WITHOUT any guard (logout must never fail — an
 *     expired/garbage token is still a logout) and with a route-level
 *     throttle (parity with the other auth routes).
 *  4. The cookie set-sites and the clear derive from ONE shared helper
 *     (authCookieOptions) so the pair cannot drift.
 */
import { AuthController } from './auth.controller';
import { EmailAuthController } from './email-auth.controller';
import { AUTH_COOKIE_NAME, authCookieOptions } from './cookie-options';
import type { Response } from 'express';
import type { ConfigService } from '@nestjs/config';

const METHOD_POST = 1; // RequestMethod.POST (nest constants)
const HTTP_CODE_KEY = '__httpCode__';
const PATH_KEY = 'path';
const METHOD_KEY = 'method';

describe('AuthController — POST /auth/logout (t_fab64da1)', () => {
  const config = {
    get: jest.fn((key: string) =>
      key === 'NODE_ENV' ? 'production' : undefined,
    ),
  } as unknown as ConfigService;

  const service = { verifyOtp: jest.fn() };
  const turnstile = {
    verify: jest.fn(),
    getStatus: jest.fn().mockReturnValue({ enabled: false, siteKey: null }),
  };
  const controller = new AuthController(
    service as never,
    config,
    turnstile as never,
  );

  function makeRes() {
    const calls: Array<{ method: string; name: string; value?: string; options?: unknown }> = [];
    const res = {
      cookie: jest.fn((name: string, value: string, options: unknown) => {
        calls.push({ method: 'cookie', name, value, options });
      }),
      clearCookie: jest.fn((name: string, options: unknown) => {
        calls.push({ method: 'clearCookie', name, options });
      }),
    } as unknown as Response;
    return { res, calls };
  }

  it('clears the cookie with EXACTLY the attributes verify-otp sets it with', async () => {
    const { res, calls } = makeRes();
    await controller.logout(res);

    const expected = authCookieOptions(config);
    const clear = calls.find((c) => c.method === 'clearCookie');
    expect(clear).toBeDefined();
    expect(clear!.name).toBe(AUTH_COOKIE_NAME);
    expect(clear!.options).toEqual(expected);
    // The matched set-and-expire overwrite rode along: same attributes,
    // maxAge 0 — removes a value even if a legacy cookie's attributes drift.
    const overwrite = calls.find((c) => c.method === 'cookie');
    expect(overwrite).toBeDefined();
    expect(overwrite!.value).toBe('');
    expect(overwrite!.options).toEqual({ ...expected, maxAge: 0 });
  });

  it('derives the same options the login cookie is set with (no-drift pin)', () => {
    // NODE_ENV=production above → the shared helper must yield the exact
    // posture verify-otp has shipped since PR #216: httpOnly, secure,
    // sameSite strict, path /.
    expect(authCookieOptions(config)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
    });
  });

  it('is registered as POST /auth/logout and answers 204 (never fails)', () => {
    const proto = AuthController.prototype as unknown as Record<
      string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      any
    >;
    const handler = proto.logout;
    expect(handler).toBeDefined();
    expect(Reflect.getMetadata(PATH_KEY, handler)).toBe('logout');
    expect(Reflect.getMetadata(METHOD_KEY, handler)).toBe(METHOD_POST);
    // 204 No Content — logout of a missing/expired session must still "win".
    expect(Reflect.getMetadata(HTTP_CODE_KEY, handler)).toBe(204);
  });

  it('carries a route-level throttle like the other auth routes', () => {
    const handler = (AuthController.prototype as unknown as Record<
      string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      any
    >).logout;
    // Throttler v6 per-route metadata (`default` named-runner suffix) —
    // same assertion shape the P2-241 verify-otp spec uses.
    expect(Reflect.getMetadata('THROTTLER:LIMITdefault', handler)).toBe(10);
    expect(Reflect.getMetadata('THROTTLER:TTLdefault', handler)).toBe(60_000);
  });

  it('clears the cookie WITHOUT a valid session (no guard, no user needed)', async () => {
    // Logout must never fail: the handler reads nothing from the request
    // and needs no authenticated user — this call carries no token at all.
    const { res, calls } = makeRes();
    await expect(controller.logout(res)).resolves.toBeUndefined();
    expect(calls.find((c) => c.method === 'clearCookie')).toBeDefined();
  });
});

describe('EmailAuthController — POST /auth/email/logout (same session cookie)', () => {
  const config = {
    get: jest.fn((key: string) =>
      key === 'NODE_ENV' ? 'production' : undefined,
    ),
  } as unknown as ConfigService;

  const emailOtpService = { verifyEmailOtp: jest.fn() };
  const turnstile = {
    verify: jest.fn(),
    getStatus: jest.fn().mockReturnValue({ enabled: false, siteKey: null }),
  };
  const controller = new EmailAuthController(
    emailOtpService as never,
    config,
    turnstile as never,
  );

  it('aliases the shared clear (same attributes as its verify-otp set)', async () => {
    const calls: Array<{ method: string; name: string; options?: unknown }> = [];
    const res = {
      cookie: jest.fn((name: string, _value: string, options: unknown) => {
        calls.push({ method: 'cookie', name, options });
      }),
      clearCookie: jest.fn((name: string, options: unknown) => {
        calls.push({ method: 'clearCookie', name, options });
      }),
    } as unknown as Response;

    await expect(controller.logoutEmail(res)).resolves.toBeUndefined();

    const expected = authCookieOptions(config);
    const clear = calls.find((c) => c.method === 'clearCookie');
    expect(clear!.name).toBe(AUTH_COOKIE_NAME);
    expect(clear!.options).toEqual(expected);
    expect(calls.some((c) => c.method === 'cookie')).toBe(true);
  });

  it('is registered as POST logout on the auth/email controller with 204', () => {
    const handler = (EmailAuthController.prototype as unknown as Record<
      string,
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      any
    >).logoutEmail;
    expect(Reflect.getMetadata(PATH_KEY, handler)).toBe('logout');
    expect(Reflect.getMetadata(METHOD_KEY, handler)).toBe(METHOD_POST);
    expect(Reflect.getMetadata(HTTP_CODE_KEY, handler)).toBe(204);
  });
});
