import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';

// t_fab64da1 (owner, 2026-12-02): the console's Log out button must END the
// server session — POST /auth/logout (cookie-only) — before dropping the
// localStorage token. The old flow cleared localStorage only and the
// HttpOnly cookie lived out its 7 days.

type FetchCall = { url: string; init?: RequestInit };

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  usePathname: () => '/dashboard',
}));

const adminJwt =
  'f.' + btoa(JSON.stringify({ role: 'Admin' })) + '.x';

let calls: FetchCall[] = [];

function stubFetch() {
  calls = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.endsWith('/auth/logout')) {
      return new Response(null, { status: 204 });
    }
    return new Response(JSON.stringify({ message: 'ok' }), { status: 200 });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function importSidebar() {
  vi.resetModules();
  return (await import('@/components/Sidebar')).default;
}

describe('admin Sidebar logout ends the server session (t_fab64da1)', () => {
  beforeEach(() => {
    replace.mockClear();
    window.localStorage.clear();
    // Admin role so the sidebar renders its HQ sections + footer logout.
    window.localStorage.setItem('koralink_admin_token', adminJwt);
    stubFetch();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('Log out fires POST /auth/logout (cookie-only) and clears the token', async () => {
    const Sidebar = await importSidebar();
    render(
      <NextIntlClientProvider
        locale="en"
        messages={en}
        onError={(err) => {
          if (err.code !== 'INVALID_KEY') throw err;
        }}
      >
        <Sidebar />
      </NextIntlClientProvider>,
    );

    // The sidebar renders twice (desktop + mobile slide-over) — same handler.
    const btn = screen.getAllByRole('button', { name: /log out/i })[0];
    await act(async () => {
      fireEvent.click(btn);
      // Flush the fire-and-forget logout promise.
      await Promise.resolve();
    });

    const logoutCall = calls.find((c) => c.url.endsWith('/auth/logout'));
    expect(logoutCall).toBeDefined();
    expect(logoutCall!.init?.method).toBe('POST');
    expect(logoutCall!.init?.credentials).toBe('include');
    expect(logoutCall!.init?.keepalive).toBe(true);
    // No Bearer on the logout call — the cookie IS the session.
    const headers = (logoutCall!.init?.headers ?? {}) as Record<string, string>;
    expect(headers['Authorization']).toBeUndefined();
    // Local sign-out still completed.
    expect(window.localStorage.getItem('koralink_admin_token')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/login');
  });

  it('an offline logout still signs the user out locally (never blocks)', async () => {
    calls = [];
    // Real fetch-shape offline failure: a rejected promise (a Response with
    // status 0 cannot be constructed — RangeError — r1 #6).
    vi.stubGlobal(
      'fetch',
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({ url: String(input), init });
        throw new TypeError('Failed to fetch');
      }),
    );
    const Sidebar = await importSidebar();
    render(
      <NextIntlClientProvider
        locale="en"
        messages={en}
        onError={(err) => {
          if (err.code !== 'INVALID_KEY') throw err;
        }}
      >
        <Sidebar />
      </NextIntlClientProvider>,
    );

    await act(async () => {
      fireEvent.click(screen.getAllByRole('button', { name: /log out/i })[0]);
      await Promise.resolve();
    });

    expect(window.localStorage.getItem('koralink_admin_token')).toBeNull();
    expect(replace).toHaveBeenCalledWith('/login');
  });
});
