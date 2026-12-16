import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';

// t_fab64da1 (owner, 2026-12-02): a sign-out whose server call failed
// (offline) arms `koralink_logout_retry` — AuthBootstrap retries it once on
// the next app start so the HttpOnly cookie dies even though the user was
// offline at the moment they signed out.

let usersMeResult: () => Promise<unknown> = async () => {
  throw Object.assign(new Error('Unauthorized'), { status: 401 });
};
vi.mock('@/lib/fetcher', () => ({
  fetcher: vi.fn(() => usersMeResult()),
  clearAuthToken: vi.fn(),
}));

const loginSpy = vi.fn();
const logoutSpy = vi.fn();
let mockUser: Record<string, unknown> | null = null;
vi.mock('@/store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector: (s: unknown) => unknown) =>
      selector({ user: mockUser, isHydrated: true, login: loginSpy }),
    ),
    { getState: () => ({ logout: logoutSpy }) },
  ),
  selectUser: (s: { user: unknown }) => s.user,
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  identifyUser: vi.fn(),
  clearUser: vi.fn(),
}));

vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_API_URL: 'https://api.test.local' },
}));

let logoutCalls: Array<{ url: string; init?: RequestInit }> = [];
let logoutShouldFail = false;

vi.mock('@/lib/sign-out', async () => {
  const actual = await vi.importActual<typeof import('@/lib/sign-out')>(
    '@/lib/sign-out',
  );
  const serverLogout = vi.fn(async () => {
    if (logoutShouldFail) throw new TypeError('Failed to fetch');
    logoutCalls.push({ url: 'https://api.test.local/auth/logout' });
    // Mirror the real helper's contract: success disarms the flag.
    window.localStorage.removeItem('koralink_logout_retry');
    return true;
  });
  return {
    ...actual,
    serverLogout,
    // Route the retry through the SAME mocked serverLogout (the real
    // retryPendingServerLogout closes over the real one, so a partial
    // spread alone would bypass this mock).
    retryPendingServerLogout: vi.fn(async () => {
      if (
        typeof window !== 'undefined' &&
        window.localStorage.getItem('koralink_logout_retry') === '1'
      ) {
        await serverLogout();
      }
    }),
  };
});

import AuthBootstrap from '@/components/auth/AuthBootstrap';

function renderBootstrap() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <AuthBootstrap />
    </QueryClientProvider>,
  );
}

describe('AuthBootstrap retries an armed server logout (t_fab64da1)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    sessionStorage.clear();
    localStorage.clear();
    mockUser = null;
    usersMeResult = async () => {
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    };
    logoutCalls = [];
    logoutShouldFail = false;
  });

  it('armed flag → fires the retry POST on mount and disarms it', async () => {
    localStorage.setItem('koralink_logout_retry', '1');
    renderBootstrap();

    await waitFor(() => expect(logoutCalls).toHaveLength(1));
    expect(localStorage.getItem('koralink_logout_retry')).toBeNull();
  });

  it('nothing armed → no retry call', async () => {
    renderBootstrap();
    await new Promise((r) => setTimeout(r, 25));
    expect(logoutCalls).toHaveLength(0);
  });

  it('a failed retry does not crash the component (survives; re-arm covered in sign-out.test.ts)', async () => {
    logoutShouldFail = true;
    localStorage.setItem('koralink_logout_retry', '1');
    renderBootstrap();
    // serverLogout's real implementation arms the flag on failure; the mock
    // throws, so assert the component survived (no crash) and the flag
    // handling stays with sign-out.ts (covered by sign-out.test.ts).
    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
