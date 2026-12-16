// t_fab64da1 (owner, 2026-12-02): "Log out" never ended the server session —
// the client only wiped localStorage while the API's HttpOnly `access_token`
// cookie stayed valid for its full 7-day life (cookie-only GET /users/me was
// still 200 after sign-out). EVERY session-ending path now calls the API's
// logout route FIRST (fire-and-forget keepalive POST with the session cookie;
// credentials: 'include'), THEN does its local clears.
//
// Contract (tier C review r1, PR #337):
//  - Best-effort AND bounded: the call carries a hard AbortSignal timeout so
//    a captive portal / stalled connection holds sign-out for seconds, never
//    minutes. A timeout or network failure must NEVER block or scare the
//    user — the local sign-out always completes.
//  - A failed server call leaves the HttpOnly cookie alive on a device the
//    user is trying to end the session on (shared/lost phone). The failure
//    arms `koralink_logout_retry` in localStorage; AuthBootstrap retries the
//    call once on the next app start and disarms on success.
//  - A successful LOGIN disarms a stale retry flag (disarmLogoutRetryOnLogin,
//    called by verify-otp / dev-login success paths) — otherwise a retry
//    armed by an offline sign-out could kill the FRESH cookie after the
//    user has already signed in again.
//  - Concurrent callers share ONE in-flight POST (an expiry storm fires N
//    401 self-heals at once; each must not spend its own throttle slot).
//
// The cookie is HttpOnly — JS cannot read or delete it, which is exactly why
// the server call is the only way the session actually ends.

import { env } from '@/env.mjs';

const LOGOUT_RETRY_KEY = 'koralink_logout_retry';
const LOGOUT_TIMEOUT_MS = 3000;

/**
 * r2 #2 (PR #337): bump on every login success. A logout POST still in
 * flight when the user logs back in must NOT arm the retry flag after the
 * disarm — the generation check in performLogoutCall suppresses that late
 * arm, so the fresh cookie can never be killed on the next boot.
 */
let loginGeneration = 0;

/** True when a previous sign-out could not reach the server. */
export function isLogoutRetryPending(): boolean {
  if (typeof window === 'undefined') return false;
  return window.localStorage.getItem(LOGOUT_RETRY_KEY) === '1';
}

function armLogoutRetry(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.setItem(LOGOUT_RETRY_KEY, '1');
  }
}

function disarmLogoutRetry(): void {
  if (typeof window !== 'undefined') {
    window.localStorage.removeItem(LOGOUT_RETRY_KEY);
  }
}

/**
 * A login just succeeded — any retry flag armed by an earlier offline
 * sign-out is STALE (the user re-authenticated; the armed retry would
 * delete their fresh cookie on the next boot). Call from every login
 * success path (verify-otp, dev-login).
 */
export function disarmLogoutRetryOnLogin(): void {
  loginGeneration += 1;
  disarmLogoutRetry();
}

/**
 * r2 #3 (PR #337): AbortSignal.timeout needs iOS 15-/older evergreen
 * fallback — feature-detect and degrade to AbortController + setTimeout.
 */
function abortAfter(ms: number): AbortSignal {
  if (
    typeof AbortSignal !== 'undefined' &&
    typeof (AbortSignal as unknown as { timeout?: (m: number) => AbortSignal })
      .timeout === 'function'
  ) {
    return AbortSignal.timeout(ms);
  }
  const controller = new AbortController();
  setTimeout(() => controller.abort(), ms);
  return controller.signal;
}

async function performLogoutCall(): Promise<boolean> {
  const generationAtStart = loginGeneration;
  try {
    // Raw fetch, not the fetcher: the fetcher's 401 self-heal would fire a
    // login redirect out of this fire-and-forget call, and logout has no
    // business carrying a Bearer header — the cookie IS the session here.
    const res = await fetch(`${env.NEXT_PUBLIC_API_URL}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
      keepalive: true,
      // r1 #3: bounded wait — a stalled connection resolves (into catch →
      // retry armed) in seconds instead of hanging the awaited sign-out.
      signal: abortAfter(LOGOUT_TIMEOUT_MS),
    });
    if (res.ok || res.status === 401) {
      // 204 = cleared; 401 = reached the route with no usable session —
      // both prove the session is dead server-side.
      disarmLogoutRetry();
      return true;
    }
    // Unexpected (429 throttle, 5xx): the server did NOT confirm the clear.
    if (generationAtStart === loginGeneration) armLogoutRetry();
    return false;
  } catch {
    // Offline / timeout / aborted: arm the boot retry — UNLESS a login
    // happened while this call was in flight (r2 #2: the flag would be
    // stale and would kill the fresh cookie on the next boot).
    if (generationAtStart === loginGeneration) armLogoutRetry();
    return false;
  }
}

let inFlight: Promise<boolean> | null = null;

/**
 * Tell the API to kill the `access_token` session cookie. Never throws.
 * Concurrent callers share one POST (r1 #4: an expiry storm runs several
 * 401 self-heals at once — one throttle spend, not N). Resolves true when
 * the server answered authoritatively, false when it did not.
 */
export function serverLogout(): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);
  if (!inFlight) {
    inFlight = performLogoutCall().finally(() => {
      inFlight = null;
    });
  }
  return inFlight;
}

/** One boot-time retry of a sign-out the network dropped (AuthBootstrap). */
export async function retryPendingServerLogout(): Promise<void> {
  if (isLogoutRetryPending()) {
    await serverLogout();
  }
}
