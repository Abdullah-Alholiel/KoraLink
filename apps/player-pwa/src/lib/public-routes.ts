// t_8040555a (owner P1, 2026-12-17): a visitor who is not signed in must be
// able to READ the Terms and the Privacy Policy — the login screen asks them
// to agree to both before they can sign in, but the fetcher's global 401
// self-heal bounced every unauthenticated visitor of /terms and /privacy to
// /login a few seconds after load (AuthBootstrap's background /users/me probe
// 401s on a cold visitor, and the redirect only exempted the auth-flow trio).
//
// This module is the SINGLE source of truth for "pages a signed-out visitor
// may open" and for the legal subset. Consumers:
//   1. lib/fetcher.ts      — the 401 self-heal must not bounce from a public
//                            page (PUBLIC_PAGE_SEGMENTS via isPublicPagePathname).
//   2. AuthBootstrap       — skip the pointless /users/me probe there (the
//                            probe can only 401 for a signed-out visitor;
//                            the `enabled` gate uses isPublicPagePathname).
//   3. InstallLandingGuard — the full-viewport install overlay must not cover
//                            the legal text (zero-interaction read); it uses
//                            the LEGAL subset only, so the login/verify
//                            acquisition funnel keeps its existing behavior.
// Keep every OTHER route protected exactly as before: the (main) route group
// stays behind AuthGuard and the fetcher still redirects from authed shells.
//
// Segment semantics: next-intl middleware forces the /{locale}/ prefix
// (localePrefix: 'always'), so pathname[1] is the locale and pathname[2] is
// the page segment. Locale-prefix-agnostic by construction.

/** Legal/contact pages: readable by ANY visitor, overlay-free, never bounce. */
export const LEGAL_PAGE_SEGMENTS = ['terms', 'privacy', 'contact'] as const;

/** The auth-flow trio (previously hard-coded endsWith checks in the fetcher),
 * folded here so the whole public list lives in one place. */
const AUTH_FLOW_SEGMENTS = ['login', 'verify', 'complete-profile'] as const;

/** Every page a signed-out visitor may open without being redirected. */
export const PUBLIC_PAGE_SEGMENTS = [
  ...LEGAL_PAGE_SEGMENTS,
  ...AUTH_FLOW_SEGMENTS,
] as const;

function pathSegmentIsIn(pathname: string | null | undefined, segments: readonly string[]): boolean {
  if (typeof pathname !== 'string') return false;
  const segment = pathname.split('/')[2]?.toLowerCase() ?? '';
  return segments.includes(segment);
}

/**
 * True when the given pathname is a public surface (no auth, no redirect).
 * Null-safe for the Next.js 15 `usePathname() | null` contract; anything that
 * is not a locale-prefixed public segment is treated as protected (fail-closed).
 */
export function isPublicPagePathname(pathname: string | null | undefined): boolean {
  return pathSegmentIsIn(pathname, PUBLIC_PAGE_SEGMENTS);
}

/** Legal/contact subset — used where ONLY the readable pages matter (the
 * install overlay), not the auth flow. */
export function isLegalPagePathname(pathname: string | null | undefined): boolean {
  return pathSegmentIsIn(pathname, LEGAL_PAGE_SEGMENTS);
}
