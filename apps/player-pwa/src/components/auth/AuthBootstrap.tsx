'use client';

import { useEffect } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fetcher, clearAuthToken } from '@/lib/fetcher';
import { retryPendingServerLogout } from '@/lib/sign-out';
import { useAppStore, selectUser } from '@/store/useAppStore';
import { identifyUser, clearUser } from '@/providers/ObservabilityProvider';
import { isPublicPagePathname } from '@/lib/public-routes';
import type { UserProfileApi } from '@/hooks/useUser';

/**
 * One probe per browser session for persisted users. A persisted Zustand user
 * may be stale (JWT expired, account banned) — if we never verify it, the
 * whole shell renders error states forever. The sessionStorage flag makes the
 * probe run once per tab session (success keeps it set for the session; a
 * failed probe clears auth, so a fresh session starts clean).
 */
const BOOTSTRAP_FLAG = 'koralink_bootstrap_run';

/**
 * No-UI component that populates Zustand auth state on cold page loads.
 *
 * Runs once on mount. If Zustand `user` is null and hydration is complete,
 * calls GET /users/me and populates the store via login().
 *
 * Also identifies the user in Sentry + PostHog for session correlation.
 *
 * Renders nothing — purely a side-effect component.
 */
export default function AuthBootstrap() {
  const user = useAppStore(selectUser);
  const isHydrated = useAppStore((s) => s.isHydrated);
  const login = useAppStore((s) => s.login);

  // Sync user identity to observability providers
  useEffect(() => {
    if (user?.id) {
      identifyUser(user.id, {
        full_name: user.fullName,
        handle: user.handle,
      });
    } else {
      clearUser();
    }
  }, [user?.id, user?.fullName, user?.handle]);

  // t_fab64da1: a sign-out whose server call failed (offline) armed a retry —
  // fire it once per mount, best-effort. The cookie is dead on the server if
  // this succeeds; the local flag is disarmed inside serverLogout().
  useEffect(() => {
    void retryPendingServerLogout();
  }, []);

  useQuery({
    queryKey: ['auth', 'bootstrap'],
    queryFn: async () => {
      try {
        const profile = await fetcher<UserProfileApi>('/users/me');
        login(
          {
            id: profile.id,
            fullName: profile.full_name ?? '',
            handle: profile.handle ?? '',
            avatarUrl: profile.avatar_url ?? '',
            phone: profile.phone,
            preferredLocation: profile.preferred_location ?? '',
            preferredPosition: profile.preferred_position ?? '',
            // The URL IS the user's chosen locale (persisted by LocaleSync on
            // every view); never hardcode one here — it silently flipped the
            // store back to 'en' for Arabic users (language-toggle incident).
            locale: ((): 'ar' | 'en' => {
              if (typeof window === 'undefined') return 'ar';
              const seg = window.location.pathname.split('/')[1]?.toLowerCase();
              return seg === 'en' ? 'en' : 'ar';
            })(),
          },
          '', // No new token — cookie already valid
        );
        // Verified this session — don't re-probe on in-app navigation remounts.
        if (typeof window !== 'undefined') {
          sessionStorage.setItem(BOOTSTRAP_FLAG, '1');
        }
        return profile;
      } catch {
        // Probe failed with a persisted user → auth is stale (401 expired /
        // banned, 404 deleted). Clear the local token + store (the fetcher's
        // global 401 handler already redirected to /login for the 401 case;
        // this catch covers 403/404 and non-window contexts).
        if (typeof window !== 'undefined') {
          sessionStorage.removeItem(BOOTSTRAP_FLAG);
          clearAuthToken();
        }
        useAppStore.getState().logout();
        return null;
      }
    },
    // Bootstrap whenever we might have a session: a stored Bearer token OR the
    // HttpOnly cookie set by the real OTP flow (which never writes localStorage).
    //
    // Stale-user self-heal (P2-17, run #10): previously skipped entirely when a
    // persisted user existed (`!user` short-circuit) — an expired JWT or banned
    // account left the shell authed-looking but 401ing on every query. Now a
    // persisted user gets exactly ONE /users/me probe per browser session; a
    // failure logs them out cleanly instead of trapping them in error states.
    //
    // t_8040555a: SKIP the probe on public pages (login flow + terms/privacy/
    // contact). A signed-out visitor of the legal pages has no cookie and no
    // token — the probe can only ever 401, and (before the fetcher's fix) that
    // 401 bounced them to /login seconds into reading. There is nothing to
    // populate here: when a signed-in user navigates into the app shell, the
    // (main) pages mount their own /users/me consumers, so skipping the probe
    // on public surfaces heals nothing less.
    enabled:
      isHydrated &&
      typeof window !== 'undefined' &&
      !isPublicPagePathname(window.location.pathname) &&
      (!user || !sessionStorage.getItem(BOOTSTRAP_FLAG)),
    staleTime: 60_000,
    retry: false, // Do not retry 401 — user is unauthenticated
  });

  return null;
}
