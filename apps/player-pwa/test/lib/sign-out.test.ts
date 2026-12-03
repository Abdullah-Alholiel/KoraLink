import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
  serverLogout,
  retryPendingServerLogout,
  isLogoutRetryPending,
} from '@/lib/sign-out';

// t_fab64da1 (owner, 2026-12-02): sign-out must END the server session (the
// HttpOnly access_token cookie), not just wipe localStorage. The helper is a
// cookie-only keepalive POST that NEVER blocks local sign-out and arms a
// one-shot boot retry when the network drops the call.

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_API_URL: 'https://api.test.local' },
}));

type FetchCall = { url: string; init?: RequestInit };

function stubFetch(
  respond: (url: string, init?: RequestInit) => Response | undefined,
): { calls: FetchCall[] } {
  const calls: FetchCall[] = [];
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      calls.push({ url, init });
      const custom = respond(url, init);
      if (custom) return custom;
      return new Response(null, { status: 204 });
    }),
  );
  return { calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('serverLogout (t_fab64da1)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('POSTs cookie-only to /auth/logout with credentials + keepalive', async () => {
    const { calls } = stubFetch(() => undefined);
    const ok = await serverLogout();
    expect(ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe('https://api.test.local/auth/logout');
    expect(calls[0].init?.method).toBe('POST');
    expect(calls[0].init?.credentials).toBe('include');
    expect(calls[0].init?.keepalive).toBe(true);
    // Cookie IS the session here — no Authorization header, no body.
    const headers = (calls[0].init?.headers ?? {}) as Record<string, string>;
    expect(headers['Authorization']).toBeUndefined();
    expect(calls[0].init?.body).toBeUndefined();
  });

  it('network failure does NOT throw and arms the boot retry flag', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    }));
    const ok = await serverLogout();
    expect(ok).toBe(false);
    expect(localStorage.getItem('koralink_logout_retry')).toBe('1');
    expect(isLogoutRetryPending()).toBe(true);
  });

  it('a 204 disarms the retry flag', async () => {
    localStorage.setItem('koralink_logout_retry', '1');
    stubFetch(() => undefined);
    await serverLogout();
    expect(localStorage.getItem('koralink_logout_retry')).toBeNull();
  });

  it('a 401 still counts as reached (proves no usable session) and disarms', async () => {
    localStorage.setItem('koralink_logout_retry', '1');
    stubFetch(() => new Response(JSON.stringify({ message: 'Unauthorized' }), { status: 401 }));
    const ok = await serverLogout();
    expect(ok).toBe(true);
    expect(localStorage.getItem('koralink_logout_retry')).toBeNull();
  });

  it('a 429 (throttled) did NOT confirm the clear — flag stays armed', async () => {
    stubFetch(() => new Response(JSON.stringify({ message: 'Too Many Requests' }), { status: 429 }));
    const ok = await serverLogout();
    expect(ok).toBe(false);
    expect(localStorage.getItem('koralink_logout_retry')).toBe('1');
  });
});

describe('retryPendingServerLogout (boot-time once-only retry)', () => {
  beforeEach(() => {
    localStorage.clear();
  });

  it('retries when the flag is armed and disarms on success', async () => {
    localStorage.setItem('koralink_logout_retry', '1');
    const { calls } = stubFetch(() => undefined);
    await retryPendingServerLogout();
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toContain('/auth/logout');
    expect(localStorage.getItem('koralink_logout_retry')).toBeNull();
  });

  it('makes NO call when nothing is armed', async () => {
    const { calls } = stubFetch(() => undefined);
    await retryPendingServerLogout();
    expect(calls).toHaveLength(0);
  });
});
