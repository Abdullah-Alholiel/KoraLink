import { ConfigService } from '@nestjs/config';

// ─────────────────────────────────────────────────────────────────────────────
// Explicit environment flags for security posture (P1-72, run #188)
//
// Strix run-#183 MEDIUM: cookie `secure`/`sameSite` and Swagger exposure were
// derived from `NODE_ENV === 'production'` string compares. Staging runs
// NODE_ENV=staging, so its access cookies shipped secure:false and the OpenAPI
// document was public. NODE_ENV itself is load-bearing on this VPS (turbo build
// mode), so hardening must come from EXPLICIT flags — the house posture used by
// AVATAR_UPLOAD_ENABLED / WALLET_TOPUP_ENABLED / the P0-7 opt-in flags.
//
// Contract for both helpers:
//   'true'  → force ON
//   'false' → force OFF
//   unset / any other value → legacy NODE_ENV derivation (zero-change default)
// ─────────────────────────────────────────────────────────────────────────────

/** True when auth cookies must carry `secure` (HTTPS-only). */
export function isCookieSecure(config: ConfigService): boolean {
  const explicit = config.get<string | undefined>('COOKIE_SECURE');
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  return config.get<string>('NODE_ENV') === 'production';
}

/** True when the OpenAPI document + Swagger UI should be served at /api/docs. */
export function isSwaggerEnabled(config: ConfigService): boolean {
  const explicit = config.get<string | undefined>('SWAGGER_ENABLED');
  if (explicit === 'true') return true;
  if (explicit === 'false') return false;
  return config.get<string>('NODE_ENV') !== 'production';
}

/**
 * Prod-like posture for DELIVERY FAIL-CLOSED gates (2026-11-16 owner P0).
 *
 * `NODE_ENV === 'production'` alone is not enough on this stack: staging runs
 * NODE_ENV=staging but is public-facing (`:10000` funnel + `:8443` API), so
 * "fake success" behaviors that are tolerable on a laptop are NOT tolerable
 * there. Render prod is production; VPS prod runs production; staging and
 * local dev stay non-prod-like.
 */
export function isProdLike(config: ConfigService): boolean {
  const nodeEnv = config.get<string>('NODE_ENV');
  return nodeEnv === 'production' || nodeEnv === 'staging';
}

// PR-Agent r1 on PR #216 (run #188): silent fallthrough on typo'd values
// (`COOKIE_SECURE=True` — capital T — would quietly keep cookies insecure) and
// no guard against COOKIE_SECURE=false in production, which would violate the
// P2-241 invariant (prod auth cookies must never ride an insecure connection).
// Fail LOUD at boot instead — same posture as assertBootstrapSecrets (P0-3).
export function assertEnvFlags(config: ConfigService): void {
  for (const name of ['COOKIE_SECURE', 'SWAGGER_ENABLED', 'DEV_LOGIN_ENABLED'] as const) {
    const v = config.get<string | undefined>(name);
    if (v === undefined || v === 'true' || v === 'false') continue;
    throw new Error(
      `${name}=${v} is invalid — allowed values: true | false (or unset for the legacy NODE_ENV derivation)`,
    );
  }
  if (
    config.get<string>('NODE_ENV') === 'production' &&
    isCookieSecure(config) === false
  ) {
    throw new Error(
      'COOKIE_SECURE=false is not allowed when NODE_ENV=production — auth cookies must be secure in production',
    );
  }
  // PR-Agent r2 (run #205 Reviewer A): the prod guard above was asymmetric —
  // an explicit SWAGGER_ENABLED=true silently re-exposed /api/docs in
  // production (the exact Strix run-#183 exposure this file exists to close).
  // Mirror the cookie invariant: prod boots with Swagger deliberately enabled
  // must fail loud, never silently serve the OpenAPI document.
  if (
    config.get<string>('NODE_ENV') === 'production' &&
    isSwaggerEnabled(config) === true
  ) {
    throw new Error(
      'SWAGGER_ENABLED=true is not allowed when NODE_ENV=production — the OpenAPI document must not be public in production',
    );
  }
  // D-20261121-01 (run #221): DEV_LOGIN_ENABLED joins the fail-loud family.
  // prod gate: DEV_LOGIN_ENABLED=true + NODE_ENV=production throws at boot —
  // an OTP bypass that mints valid 7-day sessions must never boot in prod
  // (launch condition 1; the cutover checklist pins the prod flip). Deliberately
  // NODE_ENV=production-scoped, NOT isProdLike(): staging runs DEV_LOGIN_ENABLED=true
  // ON PURPOSE (dev-login bar + the P2-371 Playwright harness authenticate
  // through dev-login); gating on isProdLike() would boot-loop staging.
  if (
    config.get<string>('NODE_ENV') === 'production' &&
    config.get<string>('DEV_LOGIN_ENABLED') === 'true'
  ) {
    throw new Error(
      'DEV_LOGIN_ENABLED=true is not allowed when NODE_ENV=production — dev-login must be off in production (set DEV_LOGIN_ENABLED=false)',
    );
  }
  // P2-423 (run #248): the Admin-mint second flag joins the same fail-loud
  // family — DEV_LOGIN_ADMIN_ENABLED=true + NODE_ENV=production throws at
  // boot (defense in depth on top of the dev-login gate above; an Admin
  // OTP-bypass must never boot in prod even if DEV_LOGIN_ENABLED drifts).
  if (
    config.get<string>('NODE_ENV') === 'production' &&
    config.get<string>('DEV_LOGIN_ADMIN_ENABLED') === 'true'
  ) {
    throw new Error(
      'DEV_LOGIN_ADMIN_ENABLED=true is not allowed when NODE_ENV=production — Admin dev-login must be off in production (set DEV_LOGIN_ADMIN_ENABLED=false)',
    );
  }
}
