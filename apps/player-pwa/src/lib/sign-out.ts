// t_fab64da1 (owner, 2026-12-02): "Log out" never ended the server session —
// the client only wiped localStorage while the API's HttpOnly `access_token`
// cookie stayed valid for its full 7-day life (cookie-only GET /users/me was
// still 200 after sign-out). EVERY session-ending path now calls the API's
// logout route FIRST (fire-and-forget keepalive POST with the session cookie;
// credentials: 'include'), THEN does its local clears.
//
// Contract:
//  - Best-effort: a network failure must NEVER block or scare the user — the
//    local sign-out always completes.
//  - But a failed server call leaves the HttpOnly cookie alive on a device
//    the user is trying to end the session on (shared/lost phone). So the
//    failure arms `koralink_logout_retry` in localStorage; AuthBootstrap
//    retries the call once on the next app start and disarms on success.
//
// The cookie is HttpOnly — JS cannot read or delete it, which is exactly why
// the server call is the only way the session actually ends.

import { env } from '@/env.mjs';

const LOGOUT_RETRY_KEY = 'koralink_logout_retry';

/** True when a previous sign-out could not reach the server. */
export function isLogoutRetryPending(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(LOGOUT_RETRY_KEY) === '1';
}

function disarmLogoutRetry(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(LOGOUT_RETRY_KEY);
  }
}

/**
 * Tell the API to kill the `access_token` session cookie. Never throws.
 * Resolves true when the server answered (any status — a 401/429 still
 * means the route was reached; a 401 already proves no usable session),
 * false when the request never got through (offline, DNS, abort).
 */
export async function serverLogout(): Promise<boolean> {
  if (typeof window === 'undefined') return false;
  try {
    // Raw fetch, not the fetcher: the fetcher's 401 self-heal would fire a
    // login redirect out of this fire-and-forget call, and logout has no
    // business carrying a Bearer header — the cookie IS the session here.
    const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
    });
    if (res.ok || res.status === 401) {
      disarmLogoutRetry();
      return true;
    }
    // Unexpected (429 throttle, 5xx): the server did NOT confirm the clear.
    window.localStorage.setItem(LOGOUT_RETRY_KEY, '1');
    return false;
  } catch {
    window.localStorage.setItem(LOGOUT_RETRY_KEY, '1');
    return false;
  }
}

/** One boot-time retry of a sign-out the network dropped (AuthBootstrap). */
export async function retryPendingServerLogout(): Promise<void> {
  if (isLogoutRetryPending()) {
    await serverLogout();
  }
}
