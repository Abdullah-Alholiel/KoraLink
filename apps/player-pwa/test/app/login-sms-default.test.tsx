/**
 * t_73b5b0dd (owner P1, 2026-12-02) — the login opens on EMAIL when the API
 * cannot deliver SMS (sms.enabled === false on /health), and keeps today's
 * phone-first behavior in every other state.
 *
 * Covered states:
 *  1. sms:false → Email tab ONLY (no Phone tab anywhere), email heading,
 *     email input, stored 'phone' channel IGNORED, decision not persisted.
 *  2. sms:true (helper neutral default) → phone first, both tabs.
 *  3. Health unreachable → today's behavior (phone first, both tabs).
 *  4. Older API without the sms field → today's behavior (back-compat).
 *  5. EN + AR parity of the no-SMS layout.
 *  6. claude r1: the CTA is INERT while the channel is undecided (skeleton).
 *  7. claude r3: a Phone tap BEFORE health answers cannot strand phone mode
 *     once sms:false lands, and must not persist 'phone'.
 *  8. claude r5: tapping Email in the no-SMS layout DOES persist 'email'.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import LoginPage from '@/app/[locale]/(auth)/login/page';
import {
    stubHealthFetch,
    setHealthResponse,
    resetHealthResponse,
} from '../helpers/health-stub';

const pushMock = vi.fn();
const pathnameMock = vi.fn(() => '/en/login');

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
    usePathname: () => pathnameMock(),
    useSearchParams: () => new URLSearchParams(''),
}));

vi.mock('@/lib/fetcher', async () => {
    const actual = await vi.importActual<typeof import('@/lib/fetcher')>('@/lib/fetcher');
    return { ...actual, fetcher: vi.fn() };
});

vi.mock('@/components/auth/DevLoginBar', () => ({ default: () => null }));

function renderPage(locale: 'en' | 'ar') {
    pathnameMock.mockReturnValue(`/${locale}/login`);
    const queryClient = new QueryClient({
        defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    return render(
        <QueryClientProvider client={queryClient}>
            <NextIntlClientProvider
                messages={locale === 'ar' ? arMessages : enMessages}
                locale={locale}
            >
                <LoginPage />
            </NextIntlClientProvider>
        </QueryClientProvider>,
    );
}

let fetchMock: ReturnType<typeof stubHealthFetch>;

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    pathnameMock.mockReturnValue('/en/login');
    // Neutral default: SMS available, captcha off — today's behavior.
    resetHealthResponse();
    fetchMock = stubHealthFetch();
});

afterEach(() => {
    vi.unstubAllGlobals();
});

/** Wait until the channel decision landed (skeleton gone, selector up). */
const channelDecided = () => screen.findByTestId('channel-selector');

describe('login opens on Email when SMS is unavailable (t_73b5b0dd)', () => {
    it('sms:false → Email tab ONLY, email heading, email input (EN)', async () => {
        setHealthResponse({ smsEnabled: false });
        renderPage('en');

        const selector = await channelDecided();
        expect(screen.queryByTestId('channel-skeleton')).toBeNull();
        // The Phone tab must not exist at all.
        expect(screen.queryByRole('button', { name: 'Phone' })).toBeNull();
        // The Email tab is the ONLY segment and it is the pressed one.
        const emailSegment = screen.getByRole('button', { name: 'Email' });
        expect(selector).toContainElement(emailSegment);
        expect(emailSegment).toHaveAttribute('aria-pressed', 'true');
        // The email heading + email input are up.
        expect(screen.getByText(enMessages.login.titleEmail as string)).toBeInTheDocument();
        expect(screen.getByPlaceholderText('Email address')).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('5X XXX XXXX')).toBeNull();
    });

    it('sms:false ignores a stored phone channel and does not persist the decision', async () => {
        localStorage.setItem('koralink_auth_channel', 'phone');
        setHealthResponse({ smsEnabled: false });
        renderPage('en');

        await channelDecided();
        expect(screen.queryByRole('button', { name: 'Phone' })).toBeNull();
        expect(screen.getByPlaceholderText('Email address')).toBeInTheDocument();
        // The ignored decision is not re-persisted: storage keeps the stale
        // value untouched (nothing writes on the default path).
        expect(localStorage.getItem('koralink_auth_channel')).toBe('phone');
    });

    it('sms:false → same Email-only layout in Arabic (RTL locale parity)', async () => {
        setHealthResponse({ smsEnabled: false });
        renderPage('ar');

        await channelDecided();
        expect(screen.queryByRole('button', { name: arMessages.login.channelPhone as string })).toBeNull();
        expect(screen.getByRole('button', { name: arMessages.login.channelEmail as string })).toHaveAttribute(
            'aria-pressed',
            'true',
        );
        expect(screen.getByText(arMessages.login.titleEmail as string)).toBeInTheDocument();
    });

    it('sms:true → phone first, both tabs (today behavior)', async () => {
        renderPage('en');

        await channelDecided();
        expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(screen.queryByPlaceholderText('Email address')).toBeNull();
        expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Email' })).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByText(enMessages.login.title as string)).toBeInTheDocument();
    });

    it('health unreachable → phone first, both tabs (fail-open to today)', async () => {
        setHealthResponse({ fail: true });
        renderPage('en');

        await channelDecided();
        expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Email' })).toBeInTheDocument();
    });

    it('older API without the sms field → phone first (back-compat)', async () => {
        setHealthResponse({ smsEnabled: null });
        renderPage('en');

        await channelDecided();
        expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('stored email channel still restores immediately in a no-SMS env', async () => {
        localStorage.setItem('koralink_auth_channel', 'email');
        localStorage.setItem('koralink_auth_email_draft', 'returning@player.com');
        setHealthResponse({ smsEnabled: false });
        renderPage('en');

        await waitFor(() => {
            const input = screen.queryByPlaceholderText('Email address') as HTMLInputElement | null;
            expect(input?.value).toBe('returning@player.com');
        });
        expect(screen.getByRole('button', { name: 'Email' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('no layout jump: exactly one /health request, and the skeleton holds while it is in flight', async () => {
        let resolveHealth: ((r: Response) => void) | undefined;
        fetchMock.mockImplementation(
            () =>
                new Promise<Response>((resolve) => {
                    resolveHealth = resolve;
                }),
        );
        const { container } = renderPage('en');

        // While the signal is in flight: the skeleton renders, no channel UI.
        expect(await screen.findByTestId('channel-skeleton')).toBeInTheDocument();
        expect(screen.queryByTestId('channel-selector')).toBeNull();
        expect(screen.queryByPlaceholderText('5X XXX XXXX')).toBeNull();
        expect(screen.queryByPlaceholderText('Email address')).toBeNull();
        // Exactly ONE health fetch so far (the brief: one request, not two).
        const healthCalls = fetchMock.mock.calls.filter((c) =>
            String(c[0]).includes('/health'),
        );
        expect(healthCalls).toHaveLength(1);

        resolveHealth?.(
            new Response(JSON.stringify({ status: 'ok', sms: { enabled: false } }), { status: 200 }),
        );
        await channelDecided();
        expect(screen.queryByTestId('channel-skeleton')).toBeNull();
        expect(container.querySelectorAll('[data-testid="channel-skeleton"]')).toHaveLength(0);
    });

    // ── claude r1: the CTA is inert while the channel is undecided ──────────
    it('skeleton state: Continue is disabled and clicking it fires nothing (r1)', async () => {
        // Health never answers within the test — the skeleton must hold.
        fetchMock.mockImplementation(() => new Promise<Response>(() => {}));
        renderPage('en');

        expect(await screen.findByTestId('channel-skeleton')).toBeInTheDocument();
        const cta = screen.getByRole('button', { name: /Continue/i });
        expect(cta).toBeDisabled();

        // Clicking Continue in the undecided state must be a no-op: the
        // handleContinue mode===null guard fires before any channel branch.
        const { fetcher } = await import('@/lib/fetcher');
        (fetcher as ReturnType<typeof vi.fn>).mockClear();
        fireEvent.click(cta);
        await new Promise((r) => setTimeout(r, 0));
        expect(fetcher as ReturnType<typeof vi.fn>).not.toHaveBeenCalled();
        expect(pushMock).not.toHaveBeenCalled();
    });

    // ── claude r3: pre-decision Phone tap cannot strand phone mode ──────────
    it('Phone tapped BEFORE health answers + sms:false → clamped back to Email, no stale phone persisted (r3)', async () => {
        // Stored email channel → mode decides 'email' before health lands;
        // the visitor then taps Phone while smsEnabled is still unknown.
        localStorage.setItem('koralink_auth_channel', 'email');
        let resolveHealth: ((r: Response) => void) | undefined;
        fetchMock.mockImplementation(
            () =>
                new Promise<Response>((resolve) => {
                    resolveHealth = resolve;
                }),
        );
        renderPage('en');

        // Pre-decision: email restored immediately; tap the Phone tab.
        const emailInput = await screen.findByPlaceholderText('Email address');
        expect(emailInput).toBeInTheDocument();
        fireEvent.click(screen.getByRole('button', { name: 'Phone' }));
        // The tap is provisional — the phone form shows, nothing persisted.
        expect(await screen.findByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(localStorage.getItem('koralink_auth_channel')).toBe('email');

        // Health lands with SMS unavailable → the clamp must win.
        resolveHealth?.(
            new Response(JSON.stringify({ status: 'ok', sms: { enabled: false } }), { status: 200 }),
        );
        await waitFor(() => {
            expect(screen.queryByPlaceholderText('5X XXX XXXX')).toBeNull();
            expect(screen.getByRole('button', { name: 'Email' })).toHaveAttribute('aria-pressed', 'true');
        });
        expect(screen.queryByRole('button', { name: 'Phone' })).toBeNull();
        // No stale 'phone' was persisted by the provisional tap.
        expect(localStorage.getItem('koralink_auth_channel')).toBe('email');
    });

    // ── claude r5: the one write that SHOULD happen — email in a no-SMS env ─
    it('tapping Email in the no-SMS layout persists the email channel (r5)', async () => {
        setHealthResponse({ smsEnabled: false });
        renderPage('en');

        await channelDecided();
        // Email is the only segment; tap it explicitly (a user re-affirming).
        fireEvent.click(screen.getByRole('button', { name: 'Email' }));
        await waitFor(() => {
            expect(localStorage.getItem('koralink_auth_channel')).toBe('email');
        });
    });

    // ── claude r2: a hung health call resolves the skeleton (timeout) ───────
    it('health call that never resolves → settled by the timeout, phone first (r2)', async () => {
        vi.useFakeTimers();
        try {
            // Honor the abort signal like a real fetch: abort → reject.
            fetchMock.mockImplementation(
                (_url: RequestInfo | URL, init?: RequestInit) =>
                    new Promise<Response>((_resolve, reject) => {
                        init?.signal?.addEventListener('abort', () =>
                            reject(new Error('AbortError')),
                        );
                    }),
            );
            renderPage('en');
            // First render: undecided → skeleton, no channel UI (no polling —
            // fake timers freeze RTL's waitFor internals).
            expect(screen.getByTestId('channel-skeleton')).toBeInTheDocument();
            expect(screen.queryByTestId('channel-selector')).toBeNull();

            // Advance past HEALTH_TIMEOUT_MS (3.5s) — the abort fires, the
            // hook settles with null → phone-first decision.
            await act(async () => {
                vi.advanceTimersByTime(4000);
            });
            expect(screen.queryByTestId('channel-skeleton')).toBeNull();
            expect(screen.getByTestId('channel-selector')).toBeInTheDocument();
            expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
            expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
        } finally {
            vi.useRealTimers();
        }
    });
});
