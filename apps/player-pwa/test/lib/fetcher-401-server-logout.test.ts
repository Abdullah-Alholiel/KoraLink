import { afterEach, describe, expect, it, vi, beforeEach } from 'vitest';
import { fetcher, FetchError } from '@/lib/fetcher';

// t_fab64da1 (owner, 2026-12-02): the fetcher's 401 self-heal is a
// SESSION-ENDING path — besides clearing the localStorage token it must also
// tell the API to kill the HttpOnly access_token cookie (POST /auth/logout),
// best-effort, without delaying or blocking the login redirect.

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_API_URL: 'https://api.test.local' },
}));

const logoutSpy = vi.fn();
vi.mock('@/store/useAppStore', () => ({
  useAppStore: {
    getState: () => ({ logout: logoutSpy, user: null }),
  },
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  addBreadcrumb: vi.fn(),
}));

type FetchCall = { url: string; init?: RequestInit };

let calls: FetchCall[];

function stubSelfHealFetch() {
  calls = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      if (url.endsWith('/auth/logout')) {
        return new Response(null, { status: 204 });
      }
      // The data call that tripped the self-heal.
      return new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }),
  );
}

beforeEach(() => {
  logoutSpy.mockClear();
  localStorage.clear();
  localStorage.setItem('koralink_token', 'stale-jwt');
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('fetcher 401 self-heal also logs out server-side (t_fab64da1)', () => {
  it('fires POST /auth/logout alongside the local clears', async () => {
    stubSelfHealFetch();
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { ...window.location, assign: vi.fn(), pathname: '/en/wallet' },
    });

    await expect(fetcher('/wallet/balance')).rejects.toBeInstanceOf(FetchError);

    const logoutCall = calls.find((c) => c.url.endsWith('/auth/logout'));
    expect(logoutCall).toBeDefined();
    expect(logoutCall!.init?.method).toBe('POST');
    expect(logoutCall!.init?.credentials).toBe('include');
    // Local clears still happened.
    expect(localStorage.getItem('koralink_token')).toBeNull();
    expect(logoutSpy).toHaveBeenCalledTimes(1);
  });

  it('a logout network failure never blocks or throws out of the self-heal', async () => {
    calls = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL) => {
        const url = String(input);
        if (url.endsWith('/auth/logout')) {
          throw new TypeError('Failed to fetch');
        }
        return new Response(JSON.stringify({ message: 'Unauthorized' }), {
          status: 401,
          headers: { 'Content-Type': 'application/json' },
        });
      }),
    );
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { ...window.location, assign: vi.fn(), pathname: '/en/wallet' },
    });

    // The original FetchError still surfaces; no secondary error from the
    // fire-and-forget logout.
    await expect(fetcher('/wallet/balance')).rejects.toThrow('Unauthorized');
    // And the failure armed the boot retry instead of being swallowed.
    expect(localStorage.getItem('koralink_logout_retry')).toBe('1');
  });

  it('a logged-out visitor (no stored token, no store user) does NOT fire the logout POST (r2 #1)', async () => {
    stubSelfHealFetch();
    Object.defineProperty(window, 'location', {
      writable: true,
      value: { ...window.location, assign: vi.fn(), pathname: '/en/wallet' },
    });
    // Anonymous: never had a session (no stored Bearer, no store user).
    localStorage.removeItem('koralink_token');

    await expect(fetcher('/wallet/balance')).rejects.toBeInstanceOf(FetchError);

    // The 401 self-heal still cleared local state…
    expect(localStorage.getItem('koralink_token')).toBeNull();
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    // …but did NOT spend the logout route's 10/min/IP throttle for a
    // visitor whose session never existed (shared-NAT 429 protection,
    // r2 #1: anonymous loads must not starve real sign-outs of the route).
    expect(calls.find((c) => c.url.endsWith('/auth/logout'))).toBeUndefined();
  });
});
