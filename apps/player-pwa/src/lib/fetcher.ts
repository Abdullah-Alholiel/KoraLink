import { env } from '@/env.mjs';
import { addBreadcrumb } from '@/providers/ObservabilityProvider';
import { clearUserRuntimeCaches, getLastRuntimeCachePurge } from '@/lib/sw-cache-hygiene';
import { serverLogout } from '@/lib/sign-out';
import { isPublicPagePathname } from '@/lib/public-routes';
// Direct store access for the 401 self-heal — the store imports nothing from
// this module, so no cycle (AuthBootstrap composes both, which is fine).
// sign-out.ts likewise imports nothing from here (env.mjs only) — no cycle.
import { useAppStore } from '@/store/useAppStore';

type FetchOptions = RequestInit & {
  params?: Record<string, string>;
};

export class FetchError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly url: string,
    /** Stable machine code from the API body (`{ message, code }`), if sent. */
    public readonly code?: string,
    /** Seconds the client should wait before retrying (P2-194, 429 cooldown paths). */
    public readonly retryAfter?: number
  ) {
    super(message);
    this.name = 'FetchError';
  }
}

const TOKEN_KEY = 'koralink_token';
const PDPL_RESTORE_TOKEN_KEY = 'koralink_pdpl_restore_token';

/** Store the dev-login JWT so cross-origin fetches can send it as Bearer. */
export function setAuthToken(token: string): void {
  if (typeof window !== 'undefined') {
    localStorage.setItem(TOKEN_KEY, token);
  }
}

/** Clear the stored JWT (logout). */
export function clearAuthToken(): void {
  if (typeof window !== 'undefined') {
    localStorage.removeItem(TOKEN_KEY);
    // P2-121 (run #83): EVERY session-ending path goes through here (profile
    // sheet, 401 auto-logout, verify-page reset, account deletion, auth
    // bootstrap healing) — so the SW runtime caches holding THIS user's
    // chat/match/profile responses are wiped on sign-out regardless of which
    // door was used (shared-device privacy; fire-and-forget by design).
    void clearUserRuntimeCaches();
  }
}

/**
 * P0-6 (run #30): for the restore-account endpoint, fall back to the
 * PDPL restore-token Bearer when the regular session token is absent.
 * After DELETE /users/me the user is signed out (koralink_token cleared),
 * but the `koralink_pdpl_restore_token` is persisted — without this fallback
 * POST /users/me/restore goes out anonymous and the strategy 401s on
 * `deleted_at IS NOT NULL`.
 */
function getBearerForRequest(
  path: string,
  currentToken: string | null
): string | null {
  if (currentToken) return currentToken;
  if (
    typeof window !== 'undefined' &&
    (path === '/users/me/restore' || path.endsWith('/users/me/restore'))
  ) {
    return localStorage.getItem(PDPL_RESTORE_TOKEN_KEY);
  }
  return null;
}

export async function fetcher<T>(
  path: string,
  { params, ...options }: FetchOptions = {}
): Promise<T> {
  let apiBase = env.NEXT_PUBLIC_API_URL;
  if (typeof window !== 'undefined') {
    const hostname = window.location.hostname;
    if (
      (apiBase.includes('localhost:3001') || apiBase.includes('127.0.0.1:3001')) &&
      hostname !== 'localhost' &&
      hostname !== '127.0.0.1'
    ) {
      apiBase = `http://${hostname}:3001/api/v1`;
    }
  }

  const url = new URL(
    path.startsWith('http') ? path : `${apiBase}${path}`
  );

  // P2-278 (run #176, Hunt R4-1): the Bearer token must only ever leave the
  // device for KoraLink's own API origin. Absolute-URL callers pointing at a
  // foreign origin get NO Authorization header — so one compromised/buggy call
  // site can no longer exfiltrate the localStorage JWT cross-origin.
  // `credentials: 'include'` stays unconditional: the browser (not this file)
  // enforces the cookie same-site policy, and prod is cookie-only (P2-240).
  const isApiOrigin = url.origin === new URL(apiBase).origin;

  if (params) {
    Object.entries(params).forEach(([key, value]) =>
      url.searchParams.set(key, value)
    );
  }

  const { headers: customHeaders, ...restOptions } = options;

  // Cross-origin dev via Tailscale: SameSite=Lax cookies are not forwarded,
  // so attach the JWT as a Bearer token when one is stored (dev-login).
  // P2-278: ONLY for requests that target the API origin (see isApiOrigin).
  const sessionToken =
    typeof window !== 'undefined'
      ? localStorage.getItem(TOKEN_KEY)
      : null;
  // P0-6 (run #30): /users/me/restore falls back to the PDPL restore-token
  // Bearer when the session token is absent (after soft-delete logout).
  // The restore path always targets the API, so it passes the origin gate.
  const token = getBearerForRequest(path, sessionToken);

  // P2-50 (run #181): a FormData body is a multipart upload — the browser must
  // set Content-Type itself (it carries the boundary). The default JSON header
  // would corrupt the multipart body, so it is omitted for FormData requests.
  const isFormData =
    typeof restOptions.body !== 'undefined' &&
    typeof FormData !== 'undefined' &&
    restOptions.body instanceof FormData;

  const response = await fetch(url.toString(), {
    credentials: 'include',
    headers: {
      ...(isFormData ? {} : { 'Content-Type': 'application/json' }),
                        ...(token && isApiOrigin
                                ? { Authorization: `Bearer ${token}` }
                                : {}),
      ...customHeaders,
    },
    ...restOptions,
  });

  if (!response.ok) {
    // Surface the API's actual error message so callers can classify it
    // (e.g. "Insufficient wallet balance…" → specific UI). Fall back to the
    // status text when the body isn't JSON or has no message.
    let apiMessage = '';
    let apiCode: string | undefined;
    let retryAfter: number | undefined;
    try {
      const body = await response.clone().json().catch(() => null);
      apiMessage =
        (body && (body.message ?? body.error))?.toString() ?? '';
      // NestJS validation errors return string[] — keep the first entry
      if (Array.isArray(body?.message)) apiMessage = body.message[0] ?? '';
      // P1-47: stable machine code (e.g. ACCOUNT_BANNED) for classification.
      if (body && typeof body.code === 'string') apiCode = body.code;
      // P2-194: cooldown 429s carry retryAfter (seconds) — hoist to the error
      // so rate-limit UIs can show an honest countdown instead of a guess.
      const rawRetry = body?.retryAfter;
      if (typeof rawRetry === 'number' && Number.isFinite(rawRetry) && rawRetry > 0) {
        retryAfter = Math.ceil(rawRetry);
      } else if (
        typeof rawRetry === 'string' &&
        Number.isFinite(Number(rawRetry)) &&
        Number(rawRetry) > 0
      ) {
        retryAfter = Math.ceil(Number(rawRetry));
      }
    } catch {
      apiMessage = '';
    }
    // Sentry breadcrumb for API failures — gives error trails across all pages
    addBreadcrumb(
      `API ${response.status}: ${options.method ?? 'GET'} ${path}`,
      'api',
      response.status >= 500 ? 'error' : 'warning',
      { status: response.status, path, method: options.method ?? 'GET' },
    );
    // ── 401 self-heal (P2-17, run #10) ─────────────────────────────────
    // A stored Bearer (dev-login) or HttpOnly cookie can silently expire or the
    // account can be banned — until now every query just 401'd forever and the
    // user stayed trapped in an authed shell with error states everywhere.
    // Global handler: clear the stale auth state and bounce to /login (the
    // next-intl middleware resolves the locale-prefixed route). Auth endpoints
    // are excluded — login/OTP flows surface their own 401 inline (wrong code),
    // and the AuthBootstrap probe handles /users/me itself.
    //
    // P0-6 (run #30): /users/me/restore is also excluded — its 401 means the
    // PDPL restore-token has expired (past the 30-day grace window) and the
    // fetcher's restore-banner handles the error inline (no global redirect).
    if (response.status === 401 && typeof window !== 'undefined') {
      const isAuthPath = path.startsWith('/auth/');
      const isRestorePath =
        path === '/users/me/restore' || path.endsWith('/users/me/restore');
      if (!isAuthPath && !isRestorePath) {
        // The WHOLE (auth) route group is pre-auth territory: the verify
        // screen runs a background /users/me probe whose 401 used to fire
        // this redirect and FLING the user out of their OTP entry back to
        // login mid-flow (2026-09-11 report: "pages refresh and return me
        // to the phone login page"). Only bounce from authed surfaces.
        // t_8040555a: /terms, /privacy and /contact are ALSO pre-auth
        // territory — the login screen's consent line links to them, and a
        // cold visitor's bootstrap probe 401'd here and bounced the reader
        // to /login seconds after the legal text rendered. One list governs
        // every public surface (lib/public-routes.ts).
        const onPublicPage = isPublicPagePathname(window.location.pathname);
        // t_fab64da1 (r2 #1): only a session that EXISTED needs its cookie
        // killed — a logged-out visitor's 401 probe (cold load, expired
        // everything) must not spend the logout route's 10/min/IP throttle,
        // or a real sign-out behind a shared NAT gets 429'd and its cookie
        // survives until the boot retry.
        const hadSession = Boolean(
          localStorage.getItem(TOKEN_KEY) ||
            useAppStore.getState().user,
        );
        if (hadSession) {
          // Void — the redirect proceeds either way; a network failure arms
          // the sign-out retry (sign-out.ts) for the next app start.
          void serverLogout();
        }
        clearAuthToken();
        useAppStore.getState().logout();
        if (!onPublicPage) {
          // Keep the user's CURRENT URL locale — a bare '/login' lets the
          // middleware locale-detect the (often stale) NEXT_LOCALE cookie and
          // snap an /en user back to Arabic (language-toggle incident).
          const p = window.location.pathname;
          const seg = (p.split('/')[1] || '').toLowerCase();
          const localePrefix = seg === 'en' || seg === 'ar' ? `/${seg}` : '';
          // RUN-#84 (Reviewer A IMPORTANT): await the fire-and-forget cache
          // purge before the hard redirect so it cannot be aborted mid-flight.
          await getLastRuntimeCachePurge();
          window.location.assign(`${localePrefix}/login`);
        }
      }
    }

    throw new FetchError(
      apiMessage || `Request failed with status ${response.status}`,
      response.status,
      url.toString(),
      apiCode,
      retryAfter
    );
  }

  // 204 No Content — return empty (e.g. DELETE /matches/:id/leave)
  if (response.status === 204) return undefined as T;

  return response.json() as Promise<T>;
}