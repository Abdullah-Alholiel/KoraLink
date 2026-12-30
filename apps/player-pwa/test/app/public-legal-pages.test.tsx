import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, waitFor, cleanup, screen, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import TermsPage from '@/app/[locale]/terms/page';
import PrivacyPage from '@/app/[locale]/privacy/page';
import ContactPage from '@/app/[locale]/contact/page';
import AuthBootstrap from '@/components/auth/AuthBootstrap';
import InstallLandingGuard from '@/components/pwa/InstallLandingGuard';
import InstallPrompt from '@/components/pwa/InstallPrompt';

// t_8040555a: a signed-out visitor must be able to READ /terms, /privacy and
// /contact (the login screen's consent links). These suites mount the REAL
// pages with the REAL AuthBootstrap + REAL fetcher 401 self-heal wired, in a
// maximally hostile environment (every fetch 401s, a stale token + user in
// state) — the exact cold-visitor-minus-stale-state worst case. Before the
// fix, the bootstrap probe's 401 bounced the reader to /login seconds after
// the text rendered.

// ── module mocks (the canonical shapes) ─────────────────────────────────────
vi.mock('@/env.mjs', () => ({
  env: { NEXT_PUBLIC_API_URL: 'https://api.test.local', NEXT_PUBLIC_POSTHOG_KEY: '' },
}));

// Full store surface: the fetcher (401 self-heal) reads getState(), the
// components read via selectors (useAppStore(selectX)) — export the SAME
// selector shapes slices.ts defines (s => s.x projections).
let mockStoreState: Record<string, unknown> = {};
const logoutSpy = vi.fn();
vi.mock('@/store/useAppStore', () => ({
  selectUser: (s: Record<string, unknown>) => s.user,
  selectIsAuth: (s: Record<string, unknown>) => s.isAuthenticated,
  useAppStore: Object.assign(
    (selector: (s: Record<string, unknown>) => unknown) => selector(mockStoreState),
    { getState: () => mockStoreState },
  ),
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  addBreadcrumb: vi.fn(),
  trackEvent: vi.fn(),
  identifyUser: vi.fn(),
  clearUser: vi.fn(),
  usePostHog: vi.fn(() => ({ capture: vi.fn() })),
  PostHogProvider: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  ANALYTICS_CONSENT_EVENT: 'koralink_analytics_consent',
  readAnalyticsConsent: vi.fn(() => 'denied'),
  writeAnalyticsConsent: vi.fn(),
}));

vi.mock('@/providers/LocationProvider', () => ({
  useLocation: () => ({ coords: null, request: vi.fn(), loading: false }),
}));

// usePathname must reflect the page under test (InstallLandingGuard +
// public-routes consumers read it).
let currentPath = '/en/terms';
vi.mock('next/navigation', () => ({
  usePathname: () => currentPath,
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
}));

const assignSpy = vi.fn();

function seedStore(user: Record<string, unknown> | null) {
  mockStoreState = {
    user,
    isAuthenticated: Boolean(user),
    isHydrated: true,
    login: vi.fn(),
    logout: logoutSpy,
  };
}

function seedLocation(pathname: string) {
  currentPath = pathname;
  Object.defineProperty(window, 'location', {
    writable: true,
    value: { ...window.location, assign: assignSpy, pathname, href: `http://localhost${pathname}` },
  });
}

/** A fetch that ALWAYS 401s: any unstubbed probe/redirect path reveals itself. */
function stubAllUnauthorized() {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: false,
    status: 401,
    clone: () => ({ json: () => Promise.resolve({ message: 'Unauthorized' }) }),
    json: () => Promise.resolve({ message: 'Unauthorized' }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function flushMicrotasks() {
  for (let i = 0; i < 6; i++) await Promise.resolve();
}

function renderPage(ui: React.ReactElement, locale: 'en' | 'ar') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider messages={locale === 'en' ? enMessages : arMessages} locale={locale}>
        {ui}
        <AuthBootstrap />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe('public legal pages render for a signed-out visitor (t_8040555a)', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    logoutSpy.mockClear();
    assignSpy.mockClear();
    localStorage.clear();
    localStorage.setItem('koralink_token', 'stale-jwt'); // worst case: stale session present
    seedStore({ id: 'u_stale', fullName: 'Stale Session' });
    fetchMock = stubAllUnauthorized();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('/en/terms: legal text stays rendered, NO login redirect despite 401-everything', async () => {
    seedLocation('/en/terms');
    const { container } = renderPage(<TermsPage />, 'en');

    await waitFor(() => expect(container.textContent).toContain('Terms of Service'));
    await flushMicrotasks();

    expect(assignSpy).not.toHaveBeenCalled();
    // The probe is SKIPPED outright on public pages — zero network fires.
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Draft'); // draft banner intact
    expect(container.textContent).not.toContain('login');
  });

  it('/en/privacy: legal text stays rendered, NO login redirect despite 401-everything', async () => {
    seedLocation('/en/privacy');
    const { container } = renderPage(<PrivacyPage />, 'en');

    await waitFor(() => expect(container.textContent).toContain('Privacy Policy'));
    await flushMicrotasks();

    expect(assignSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain('Draft');
  });

  it('/en/contact: linked-from-privacy page stays rendered, NO redirect, no fetch', async () => {
    seedLocation('/en/contact');
    const { container } = renderPage(<ContactPage />, 'en');

    await waitFor(() => expect(container.textContent).toContain(enMessages.contact.title));
    await flushMicrotasks();

    expect(assignSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('/ar/terms: Arabic legal text stays rendered, NO redirect (RTL parity)', async () => {
    seedLocation('/ar/terms');
    const { container } = renderPage(<TermsPage />, 'ar');

    await waitFor(() => expect(container.textContent).toContain(arMessages.legal.termsTitle));
    await flushMicrotasks();

    expect(assignSpy).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
    expect(container.textContent).toContain(arMessages.legal.draftBanner);
  });

  it('protected /en/wallet (any session state): still bounces to /en/login', async () => {
    seedLocation('/en/wallet');

    // The wallet page itself needs its data hooks — not under test here.
    // Prove the GUARD seam: the fetcher's 401 self-heal still redirects from
    // a protected surface (the invariant the brief demands kept), for a
    // stale-session visitor AND a fully anonymous one alike.
    const { fetcher } = await import('@/lib/fetcher');
    await expect(fetcher('/wallet/balance')).rejects.toThrow();
    await flushMicrotasks();

    expect(assignSpy).toHaveBeenCalledWith('/en/login');
    expect(logoutSpy).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem('koralink_token')).toBeNull();
  });

  it('protected /en/wallet WITHOUT any session: the redirect is login-only (no loop)', async () => {
    seedLocation('/en/wallet');
    localStorage.removeItem('koralink_token');
    seedStore(null); // cold visitor

    const { fetcher, FetchError } = await import('@/lib/fetcher');
    await expect(fetcher('/wallet/balance')).rejects.toBeInstanceOf(FetchError);
    await flushMicrotasks();

    // Anonymous users still get moved to /login (protection kept), exactly
    // once — never a loop.
    expect(assignSpy).toHaveBeenCalledTimes(1);
    expect(assignSpy).toHaveBeenCalledWith('/en/login');
    expect(localStorage.getItem('koralink_token')).toBeNull();
  });
});

describe('InstallLandingGuard: overlay exempt on legal pages only (t_8040555a)', () => {
  beforeEach(() => {
    assignSpy.mockClear();
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  function renderGuardWith(page: React.ReactElement) {
    return render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <InstallLandingGuard>{page}</InstallLandingGuard>
      </NextIntlClientProvider>,
    );
  }

  it('does NOT cover /en/terms with the install overlay', async () => {
    seedLocation('/en/terms');
    const { container } = renderGuardWith(<TermsPage />);
    await waitFor(() => expect(container.textContent).toContain('Terms of Service'));

    // The page itself is present; the install landing is NOT.
    expect(container.querySelector('h1')?.textContent).toBe('Terms of Service');
    expect(screen.queryByText(enMessages.pwa.landing.kicker)).not.toBeInTheDocument();
  });

  it('does NOT cover /ar/privacy with the install overlay', async () => {
    seedLocation('/ar/privacy');
    const { container } = render(
      <NextIntlClientProvider messages={arMessages} locale="ar">
        <InstallLandingGuard>
          <PrivacyPage />
        </InstallLandingGuard>
      </NextIntlClientProvider>,
    );
    await waitFor(() => expect(container.textContent).toContain(arMessages.legal.privacyTitle));
    expect(container.querySelector('h1')?.textContent).toBe(arMessages.legal.privacyTitle);
    expect(screen.queryByText(arMessages.pwa.landing.kicker)).not.toBeInTheDocument();
  });

  it('control: non-public path KEEPS the install overlay (behavior unchanged)', async () => {
    seedLocation('/en/feed');
    const { container } = renderGuardWith(<div>APP MARKER</div>);
    await waitFor(() => expect(screen.getByText('PWA · Installable app')).toBeInTheDocument());

    // Shell stays mounted beneath the overlay; the overlay is on top.
    expect(container.textContent).toContain('APP MARKER');
    expect(screen.getByText(enMessages.pwa.landing.title)).toBeInTheDocument();
  });
});

describe('InstallPrompt banner: never on legal pages (t_8040555a)', () => {
  function fireBIP() {
    const event = new Event('beforeinstallprompt');
    Object.assign(event, { prompt: vi.fn().mockResolvedValue(undefined), userChoice: Promise.resolve({ outcome: 'accepted' }) });
    window.dispatchEvent(event);
  }

  function renderBanner(pathname: string) {
    seedLocation(pathname);
    return render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <InstallPrompt />
      </NextIntlClientProvider>,
    );
  }

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('legal page: banner NEVER appears even when the browser offers install', async () => {
    vi.useFakeTimers();
    renderBanner('/en/terms');
    fireBIP(); // AFTER mount — the hook's listener is attached post-render

    // Step 1: flush the BIP state updates + effect re-runs (schedules the
    // 2s show-timer); Step 2: move the clock past it.
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });

    // Well past the show-timer: an installable, non-standalone, undismissed
    // visitor — the banner would be visible on any app page. Not here.
    expect(screen.queryByRole('dialog', { name: enMessages.pwa.install.title })).not.toBeInTheDocument();
  });

  it('control app page: banner appears after the 2s settle delay (unchanged)', async () => {
    vi.useFakeTimers();
    renderBanner('/en/feed');
    fireBIP(); // AFTER mount, matching usePwaInstall.test.tsx's canonical order

    expect(screen.queryByRole('dialog', { name: enMessages.pwa.install.title })).not.toBeInTheDocument();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(3_000);
    });
    expect(screen.getByRole('dialog', { name: enMessages.pwa.install.title })).toBeInTheDocument();
  });
});

describe('structure pins: the seams consume the shared public list', () => {
  const ROOT = resolve(__dirname, '../..');
  const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf-8');

  it('fetcher 401 self-heal redirects only off-public (no endsWith trio left)', () => {
    const src = read('src/lib/fetcher.ts');
    expect(src).toContain("from '@/lib/public-routes'");
    expect(src).toContain('isPublicPagePathname(window.location.pathname)');
    expect(src).not.toMatch(/endsWith\('\/login'\)/);
    expect(src).not.toContain('onAuthFlow');
  });

  it('AuthBootstrap skips the probe on public pages', () => {
    const src = read('src/components/auth/AuthBootstrap.tsx');
    expect(src).toContain('!isPublicPagePathname(window.location.pathname)');
  });

  it('InstallLandingGuard exempts exactly the LEGAL subset (login funnel intact)', () => {
    const src = read('src/components/pwa/InstallLandingGuard.tsx');
    expect(src).toContain('isLegalPagePathname(pathname)');
    expect(src).not.toContain('isPublicPagePathname');
  });

  it('InstallPrompt banner is gated off legal pages (show timer AND render)', () => {
    const src = read('src/components/pwa/InstallPrompt.tsx');
    expect(src).toContain('isLegalPagePathname(pathname)');
    expect(src).toContain('if (!shouldShowBanner || onLegalPage) return;');
    expect(src).toContain('if (!visible || onLegalPage) return null;');
  });

  it('the login screen still links the (now readable) consent pages', () => {
    const src = read('src/app/[locale]/(auth)/login/page.tsx');
    expect(src).toContain('/${locale}/terms');
    expect(src).toContain('/${locale}/privacy');
  });
});
