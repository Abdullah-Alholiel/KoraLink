import type { CookieOptions, Response } from 'express';
import type { ConfigService } from '@nestjs/config';

import { isCookieSecure } from '../../common/utils/env-flags';

// ─────────────────────────────────────────────────────────────────────────────
// Single source of truth for the `access_token` auth-cookie attributes.
//
// t_fab64da1 (owner, 2026-12-02): "Log out" did not end the session because
// the API set the cookie in THREE places (phone verify-otp, email verify-otp,
// dev-login) with hand-copied option literals and had NO logout route — the
// HttpOnly cookie survived the client-side sign-out for its full 7-day life.
//
// Express requires `clearCookie` to receive the SAME attributes used to set
// the cookie (name, path, domain, secure, sameSite, httpOnly) for the browser
// to reliably overwrite/delete it. Deriving set-flags and clear-flags from
// THIS ONE function is what keeps the pair honest — a future flag change on
// the set side can never drift from the clear side.
// ─────────────────────────────────────────────────────────────────────────────

/** The HttpOnly session cookie name shared by every auth surface. */
export const AUTH_COOKIE_NAME = 'access_token';

/**
 * SameSite axis, exactly as verify-otp has derived it since PR #216 (r2):
 * NODE_ENV-derived and INDEPENDENT of COOKIE_SECURE — an explicit
 * COOKIE_SECURE=true on staging must not silently flip SameSite to strict.
 */
export function authCookieSameSite(config: ConfigService): 'strict' | 'lax' {
  return config.get<string>('NODE_ENV') === 'production' ? 'strict' : 'lax';
}

/**
 * The attributes every auth cookie is set with (minus maxAge, which is the
 * caller's session-length decision). No `domain`: the cookie is host-only,
 * so the matching clear must also pass no domain.
 */
export function authCookieOptions(config: ConfigService): CookieOptions {
  return {
    httpOnly: true,
    secure: isCookieSecure(config),
    sameSite: authCookieSameSite(config),
    path: '/',
  };
}

/**
 * Shared logout body for BOTH auth surfaces (t_fab64da1, owner 2026-12-02):
 * phone `POST /auth/logout` and email `POST /auth/email/logout` alias this —
 * ONE implementation, zero drift.
 *
 * What the two Set-Cookie headers actually guarantee (r1 #5): browsers
 * identify a cookie by (name, domain, path) only — secure/sameSite/httpOnly
 * do NOT participate in matching. Every set-site derives path:'/' and no
 * domain from authCookieOptions(), so BOTH statements (the maxAge-0
 * overwrite and the clearCookie) match any cookie any surface ever set,
 * in every environment (prod/staging, COOKIE_SECURE set or unset;
 * dev-login's sameSite difference is irrelevant to matching). The two
 * headers are applied in order and both expire the cookie — belt and
 * suspenders against a future attribute drift, not against attribute
 * mismatch today.
 *
 * No token inspection happens here: logout must succeed for an expired,
 * malformed, or missing token — the cookie is dead regardless.
 */
export function clearSessionCookie(
  config: ConfigService,
  res: Response,
): void {
  const options = authCookieOptions(config);
  res.cookie(AUTH_COOKIE_NAME, '', { ...options, maxAge: 0 });
  res.clearCookie(AUTH_COOKIE_NAME, options);
}
