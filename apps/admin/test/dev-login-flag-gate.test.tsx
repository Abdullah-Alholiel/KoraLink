import { readFileSync } from 'fs';
import { resolve } from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';

// Card 3 (post-cutover brief 2026-11-29): the admin login page's dev-login
// shortcut must disappear from PRODUCTION builds. The gate is the same
// build-time flag the PWA uses (P0-7): NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=true
// baked at build time removes the button and its /auth/dev-login call from
// the bundle; staging builds leave the flag unset and keep dev sign-in.
//
// The page reads the flag at MODULE LOAD time (it is a build-time constant in
// real bundles), so this file imports the page FRESH per flavor:
//   1. flag unset  → button rendered and functional (staging flavor)
//   2. flag 'true' → button not rendered, no dev-login call possible (prod)
// vi.stubEnv sets the real process.env value, so the in-source
// `process.env.NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR === 'true'` read observes it.
const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
}));

function setFlag(value: string) {
  vi.stubEnv('NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR', value);
}

async function importLoginPage() {
  vi.resetModules();
  return (await import('@/app/login/page')).default;
}

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
}

function renderLogin(Page: () => React.ReactElement) {
  return render(
    <NextIntlClientProvider
      locale="en"
      messages={en}
      onError={(err) => {
        // Pre-existing dotted message keys trip INVALID_KEY (app-wide);
        // any MISSING_MESSAGE for the hq keys must still fail the test.
        if (err.code !== 'INVALID_KEY') throw err;
      }}
    >
      <Page />
    </NextIntlClientProvider>,
  );
}

// A dev-login mint would need a decodable JWT payload for defaultRoute();
// OTP endpoints just need any 2xx.
const adminJwt =
  'f.' + btoa(JSON.stringify({ role: 'Admin' })) + '.x';

function stubApiFetch() {
  const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
    if (String(input).includes('/auth/dev-login')) {
      return jsonResponse({ token: adminJwt });
    }
    if (String(input).includes('/health')) {
      // t_2b34eebe: the channel skeleton waits for this — answer the
      // staging flavor (sms on, turnstile off).
      return jsonResponse({ status: 'ok', sms: { enabled: true }, turnstile: { enabled: false, siteKey: null } });
    }
    return jsonResponse({ ok: true });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  setFlag('');
  replace.mockClear();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('login dev-login gate — flag unset (staging flavor)', () => {
  it('dev button is rendered and calls /auth/dev-login; OTP path intact', async () => {
    expect(process.env.NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR).not.toBe('true');
    const LoginPage = await importLoginPage();
    const fetchMock = stubApiFetch();
    renderLogin(LoginPage);
    // t_2b34eebe: the channel skeleton waits for the /health probe before
    // the tabs render.
    await screen.findByRole('tablist');

    const dev = screen.getByRole('button', { name: /sign in \(dev\)/i });
    // t_5b44559a: the OTP send button now reads "Send SMS code" (channel
    // tabs — Phone | Email — distinguish the two send paths).
    expect(screen.getByRole('button', { name: /send sms code/i })).toBeTruthy();

    await act(async () => {
      fireEvent.click(dev);
    });

    // t_5b44559a: the page ALSO probes GET /health (Turnstile enablement) on
    // mount — scope the count to dev-login calls, the probe is a GET to
    // another endpoint.
    const devCalls = fetchMock.mock.calls.filter((c) =>
      String(c[0]).includes('/auth/dev-login'),
    );
    expect(devCalls).toHaveLength(1);
    expect(window.localStorage.getItem('koralink_admin_token')).toBe(adminJwt);
    expect(replace).toHaveBeenCalledWith('/dashboard');
  });
});

describe('login dev-login gate — flag true (production flavor)', () => {
  it('dev button is not rendered; OTP sign-in stays available', async () => {
    setFlag('true');
    expect(process.env.NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR).toBe('true');
    const LoginPage = await importLoginPage();
    const fetchMock = stubApiFetch();
    renderLogin(LoginPage);
    // t_2b34eebe: wait out the channel skeleton (health probe) first.
    await screen.findByRole('tablist');

    expect(screen.queryByRole('button', { name: /sign in \(dev\)/i })).toBeNull();
    expect(screen.getByRole('button', { name: /send sms code/i })).toBeTruthy();

    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send sms code/i }));
    });

    // No call in this session may ever target the dev-login endpoint.
    const urls = fetchMock.mock.calls.map((c) => String(c[0]));
    expect(urls.some((u) => u.includes('/auth/dev-login'))).toBe(false);
    expect(urls.some((u) => u.includes('/auth/send-otp'))).toBe(true);
  });
});

describe('login dev-login gate — source + Dockerfile pins', () => {
  const src = readFileSync(resolve(__dirname, '../src/app/login/page.tsx'), 'utf8');
  const dockerfile = readFileSync(resolve(__dirname, '../Dockerfile'), 'utf8');

  it('page reads the build-time flag into a module constant', () => {
    expect(src).toContain("process.env.NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR === 'true'");
  });

  it('dev button JSX is conditionally rendered through the gate', () => {
    expect(src).toContain('!DEV_LOGIN_DISABLED &&');
    expect(src).toContain('Sign in (dev)');
  });

  it('admin Dockerfile declares ARG + ENV for the flag (the release/v2 gap)', () => {
    expect(dockerfile).toMatch(/^ARG NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR$/m);
    expect(dockerfile).toContain(
      'NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=$NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR',
    );
  });
});
