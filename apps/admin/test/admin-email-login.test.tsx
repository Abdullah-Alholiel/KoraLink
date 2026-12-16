import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';

// t_5b44559a (admin prod login): the email-code path, the Turnstile token
// riding BOTH send paths, and the ops role gate surfaced as dedicated copy.
//
// Stubs follow the page's real transport (api.ts → global fetch):
//  - /health     → the Turnstile enablement signal (armed in the armed tests)
//  - send/verify → 2xx with the shape each endpoint really returns
// The fetch mock records every call so assertions can pin the URL + body.

type FetchCall = { url: string; init?: RequestInit };

const { replace } = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
}));

const adminJwt = 'f.' + btoa(JSON.stringify({ role: 'Admin' })) + '.x';

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

let calls: FetchCall[] = [];
let healthCalls = 0;

/** health: what GET /health advertises; auth: per-URL responder override. */
function stubFetch(opts: {
  turnstile?: { enabled: boolean; siteKey: string | null };
  smsEnabled?: boolean;
  respond?: (url: string, init?: RequestInit) => Response | undefined;
}) {
  calls = [];
  const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    calls.push({ url, init });
    if (url.includes('/health')) {
      return jsonResponse({
        status: 'ok',
        turnstile: opts.turnstile,
        // t_2b34eebe: the same /health payload carries sms.enabled — the
        // default-tab decision signal (default true = staging flavor).
        sms: { enabled: opts.smsEnabled ?? true },
      });
    }
    const custom = opts.respond?.(url, init);
    if (custom) return custom;
    if (url.includes('verify-otp')) return jsonResponse({ isNewUser: false, token: adminJwt });
    return jsonResponse({ message: 'accepted' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** Render the page and WAIT for the /health signal so the channel skeleton
 * resolves (t_2b34eebe: tabs/forms do not exist before the decision). */
async function renderLogin() {
  render(
    <NextIntlClientProvider
      locale="en"
      messages={en}
      onError={(err) => {
        // Pre-existing dotted message keys trip INVALID_KEY (app-wide);
        // any MISSING_MESSAGE for the hq keys must still fail the test.
        if (err.code !== 'INVALID_KEY') throw err;
      }}
    >
      <LoginPage />
    </NextIntlClientProvider>,
  );
  await waitForChannelDecided();
}

// Fresh module import per test so the build-time flag read (module scope)
// observes the current stubEnv value.
async function importPage() {
  vi.resetModules();
  return (await import('@/app/login/page')).default;
}

let LoginPage: React.ComponentType;

beforeEach(async () => {
  vi.stubEnv('NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR', 'true'); // prod flavor — dev button out of the way
  replace.mockClear();
  healthCalls = 0;
  LoginPage = await importPage();
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function openEmailTab() {
  fireEvent.click(screen.getByRole('tab', { name: /email/i }));
}

/** t_2b34eebe: the channel stays UNDECIDED until /health settles — wait for
 * the skeleton to resolve before interacting with tabs/forms. */
async function waitForChannelDecided() {
  await screen.findByRole('tablist');
}

async function fillAndSendEmail(email = 'admin@company.com') {
  const input = screen.getByLabelText(/email address/i);
  fireEvent.change(input, { target: { value: email } });
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /send code/i }));
  });
}

describe('admin email-code login (t_5b44559a)', () => {
  it('sms.enabled=false: OPENS on Email (email tab pre-selected, phone form absent)', async () => {
    stubFetch({ smsEnabled: false });
    await renderLogin(); // waits for the health decision
    // t_2b34eebe: the default tab is EMAIL in a no-SMS environment.
    expect(screen.getByRole('tab', { name: /email/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /phone/i }).getAttribute('aria-selected')).toBe('false');
    // The email form is live without any tab tap.
    expect(screen.getByLabelText(/email address/i)).toBeTruthy();
    // Both tabs remain (admins may have SMS in a future environment).
    expect(screen.getByRole('tab', { name: /phone/i })).toBeTruthy();
    // No phone send may fire before a deliberate tab switch.
    expect(calls.some((c) => c.url.includes('/auth/send-otp'))).toBe(false);
  });

  it('offline-loaded page: provisional phone default yields to a LATE sms:false probe (PR-Agent r2)', async () => {
    // The first settlement answers WITHOUT sms (health unreachable → the
    // offline guard resolves undecided; the page shows phone). When the
    // connectivity-return probe lands with sms:false, Email must take over.
    stubFetch({ smsEnabled: false });
    calls = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      calls.push({ url });
      if (url.includes('/health')) {
        if (healthCalls === 0) {
          // First probe: offline guard path (no network) — resolved by the
          // hook, not this stub. Simulate by making this probe FAIL.
          healthCalls += 1;
          throw new TypeError('Failed to fetch (probe 1 unreachable)');
        }
        healthCalls += 1;
        return jsonResponse({ status: 'ok', sms: { enabled: false }, turnstile: { enabled: false, siteKey: null } });
      }
      return jsonResponse({ ok: true });
    });
    vi.stubGlobal('fetch', fetchMock);
    renderLogin();
    // First settlement failed → undecided fills with phone.
    await screen.findByRole('tablist');
    expect(screen.getByRole('tab', { name: /phone/i }).getAttribute('aria-selected')).toBe('true');
    // The hook's online-event re-probe answers sms:false → Email wins.
    await act(async () => {
      window.dispatchEvent(new Event('online'));
    });
    await waitFor(() => expect(screen.getByRole('tab', { name: /email/i }).getAttribute('aria-selected')).toBe('true'));
    expect(screen.getByLabelText(/email address/i)).toBeTruthy();
  });

  it('sms.enabled=true: phone stays the default tab (staging flavor unchanged)', async () => {
    stubFetch({ smsEnabled: true });
    await renderLogin();
    expect(screen.getByRole('tab', { name: /phone/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByLabelText(/phone number/i)).toBeTruthy();
  });

  it('after the sms:false decision a deliberate Phone tap STANDS (no clamp re-run — PR-Agent r1)', async () => {
    stubFetch({ smsEnabled: false });
    await renderLogin();
    expect(screen.getByRole('tab', { name: /email/i }).getAttribute('aria-selected')).toBe('true');
    // The admin deliberately switches to Phone (both tabs stay per the brief;
    // the SMS-off send path carries its own localized use-email error).
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /phone/i }));
    });
    expect(screen.getByRole('tab', { name: /phone/i }).getAttribute('aria-selected')).toBe('true');
    expect(screen.getByRole('tab', { name: /email/i }).getAttribute('aria-selected')).toBe('false');
    expect(screen.getByLabelText(/phone number/i)).toBeTruthy();
    // Back to Email works too — tabs are free after the one-time decision.
    await act(async () => {
      fireEvent.click(screen.getByRole('tab', { name: /email/i }));
    });
    expect(screen.getByRole('tab', { name: /email/i }).getAttribute('aria-selected')).toBe('true');
  });

  it('email tab: sends /auth/email/send-otp with the lowercased address, then verifies with surface ops + responseToken', async () => {
    stubFetch({});
    await renderLogin();
    await openEmailTab();
    await fillAndSendEmail('  Admin@Company.COM ');

    const send = calls.find((c) => c.url.includes('/auth/email/send-otp'));
    expect(send).toBeTruthy();
    expect(JSON.parse(String(send!.init?.body))).toEqual({
      email: 'admin@company.com',
    });

    // Code entry appears; complete it and verify.
    const codeInput = await screen.findByPlaceholderText(/6-digit code/i);
    fireEvent.change(codeInput, { target: { value: '654321' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
    });

    const verify = calls.find((c) => c.url.includes('/auth/email/verify-otp'));
    expect(verify).toBeTruthy();
    expect(JSON.parse(String(verify!.init?.body))).toEqual({
      email: 'admin@company.com',
      code: '654321',
      surface: 'ops',
      responseToken: true,
    });
    expect(window.localStorage.getItem('koralink_admin_token')).toBe(adminJwt);
    expect(replace).toHaveBeenCalledWith('/dashboard');
  });

  it('rejects a malformed email locally without any send call', async () => {
    stubFetch({});
    await renderLogin();
    await openEmailTab();
    await fillAndSendEmail('not-an-email');

    expect(calls.some((c) => c.url.includes('/auth/email/send-otp'))).toBe(false);
    expect(screen.getByRole('alert').textContent).toBeTruthy();
  });

  it('API role-gate 403 (OPS_ROLE_REQUIRED) renders the dedicated no-admin-access copy, not the auth bucket', async () => {
    stubFetch({
      respond: (url) =>
        url.includes('/auth/email/verify-otp')
          ? jsonResponse(
              {
                message:
                  'This console is for admins and venue owners only. Players use the KoraLink app.',
                code: 'OPS_ROLE_REQUIRED',
                statusCode: 403,
              },
              403,
            )
          : undefined,
    });
    await renderLogin();
    await openEmailTab();
    await fillAndSendEmail();

    const codeInput = await screen.findByPlaceholderText(/6-digit code/i);
    fireEvent.change(codeInput, { target: { value: '111111' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /verify & sign in/i }));
    });

    const alert = await screen.findByRole('alert');
    // The exact i18n copy for the ops-role bucket (EN), not the generic auth text.
    expect(alert.textContent).toBe(en.errors.opsRole);
    // A 403 here must NOT clear the session/token (api.ts 401 handling would
    // redirect; 403 must stay on-page).
    expect(replace).not.toHaveBeenCalled();
  });

  it('SMS_UNAVAILABLE (503) on the phone path renders the use-email copy', async () => {
    stubFetch({
      // t_2b34eebe: the sms:false default-tab decision means the phone path
      // needs a deliberate Phone-tab switch first (the clamp only re-runs on
      // a pre-settlement tap).
      smsEnabled: true,
      respond: (url) =>
        url.includes('/auth/send-otp')
          ? jsonResponse(
              { message: 'SMS login is not available right now.', code: 'SMS_UNAVAILABLE', statusCode: 503 },
              503,
            )
          : undefined,
    });
    await renderLogin(); // phone tab is the default channel (sms true)

    const phoneInput = screen.getByLabelText(/phone number/i);
    fireEvent.change(phoneInput, { target: { value: '+966500000000' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send sms code/i }));
    });

    expect((await screen.findByRole('alert')).textContent).toBe(en.errors.smsUnavailable);
    // The failure must NOT advance to the code-entry step.
    expect(screen.queryByPlaceholderText(/6-digit code/i)).toBeNull();
  });
});

describe('Turnstile wiring on the admin login (t_5b44559a)', () => {
  it('armed /health: widget mounts and the send stays disabled until a token arrives', async () => {
    stubFetch({ turnstile: { enabled: true, siteKey: 'site-key-x' } });
    await renderLogin();
    await openEmailTab();
    // Wait for the armed state to land (the /health probe is async) before
    // judging the send guard.
    await screen.findByTestId('turnstile-widget');
    await fillAndSendEmail();

    // Armed + no token yet → send blocked BEFORE fetch (no send-otp call).
    expect(calls.some((c) => c.url.includes('/auth/email/send-otp'))).toBe(false);
    const send = screen.getByRole('button', { name: /send code/i }) as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    expect(screen.getByTestId('turnstile-widget')).toBeTruthy();
  });

  it('unarmed /health: no widget, send proceeds without a turnstileToken field', async () => {
    stubFetch({ turnstile: { enabled: false, siteKey: null } });
    await renderLogin();
    await openEmailTab();
    await fillAndSendEmail();

    expect(screen.queryByTestId('turnstile-widget')).toBeNull();
    const send = calls.find((c) => c.url.includes('/auth/email/send-otp'));
    expect(send).toBeTruthy();
    expect(JSON.parse(String(send!.init?.body))).toEqual({ email: 'admin@company.com' });
  });

  it('armed + token (window.turnstile mocked): token rides BOTH the phone and the email send', async () => {
    stubFetch({ turnstile: { enabled: true, siteKey: 'site-key-x' } });
    // Define the widget API the loader script would define.
    (window as unknown as { turnstile?: unknown }).turnstile = {
      render: (el: HTMLElement, opts: { callback: (t: string) => void }) => {
        opts.callback('tok-123'); // widget immediately issues a token
        return 'widget-1';
      },
      remove: vi.fn(),
    };
    await renderLogin();

    // Wait for the armed state + widget render (the /health probe is async).
    await screen.findByTestId('turnstile-widget');

    // t_2b34eebe: the health stub answers sms:true (stubFetch default), so
    // the default channel is Phone.
    // Phone path.
    const phoneInput = screen.getByLabelText(/phone number/i);
    fireEvent.change(phoneInput, { target: { value: '+966500000000' } });
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: /send sms code/i }));
    });
    const phoneSend = calls.find((c) => c.url.includes('/auth/send-otp'));
    expect(phoneSend).toBeTruthy();
    expect(JSON.parse(String(phoneSend!.init?.body))).toEqual({
      phone: '+966500000000',
      turnstileToken: 'tok-123',
    });

    // Email path (switch tabs; widget token state persists per contract).
    await openEmailTab();
    await fillAndSendEmail();
    const emailSend = calls.find((c) => c.url.includes('/auth/email/send-otp'));
    expect(emailSend).toBeTruthy();
    expect(JSON.parse(String(emailSend!.init?.body))).toEqual({
      email: 'admin@company.com',
      turnstileToken: 'tok-123',
    });
  });
});
