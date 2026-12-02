/**
 * t_73b5b0dd (owner P1, 2026-12-02) — the login opens on EMAIL when the API
 * cannot deliver SMS (sms.enabled === false on /health), and keeps today's
 * phone-first behavior in every other state.
 *
 * Covered states:
 *  1. sms:false → Email tab ONLY (no Phone tab anywhere), email heading,
 *     email input, stored 'phone' channel IGNORED, decision not persisted.
 *  2. sms:true (test/setup.ts neutral default) → phone first, both tabs.
 *  3. Health unreachable → today's behavior (phone first, both tabs).
 *  4. Older API without the sms field → today's behavior (back-compat).
 *  5. EN + AR parity of the no-SMS layout.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import LoginPage from '@/app/[locale]/(auth)/login/page';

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

const fetchMock = vi.fn();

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

/** The health response the CURRENT suite state wants. */
let healthBody: Record<string, unknown>;

beforeEach(() => {
    vi.clearAllMocks();
    localStorage.clear();
    sessionStorage.clear();
    pathnameMock.mockReturnValue('/en/login');
    fetchMock.mockReset();
    // Default: SMS available, captcha off — today's behavior.
    healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null }, sms: { enabled: true } };
    fetchMock.mockImplementation((input: RequestInfo | URL) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
        if (url.includes('/health')) {
            return Promise.resolve(new Response(JSON.stringify(healthBody), { status: 200 }));
        }
        return Promise.reject(new Error(`unexpected fetch ${url} in t_73b5b0dd suite`));
    });
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

/** Wait until the channel decision landed (skeleton gone, selector up). */
const channelDecided = () => screen.findByTestId('channel-selector');

describe('login opens on Email when SMS is unavailable (t_73b5b0dd)', () => {
    it('sms:false → Email tab ONLY, email heading, email input (EN)', async () => {
        healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null }, sms: { enabled: false } };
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
        healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null }, sms: { enabled: false } };
        renderPage('en');

        await channelDecided();
        expect(screen.queryByRole('button', { name: 'Phone' })).toBeNull();
        expect(screen.getByPlaceholderText('Email address')).toBeInTheDocument();
        // The ignored decision is not re-persisted: storage keeps the stale
        // value untouched (nothing writes 'email' on the default path).
        expect(localStorage.getItem('koralink_auth_channel')).toBe('phone');
    });

    it('sms:false → same Email-only layout in Arabic (RTL locale parity)', async () => {
        healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null }, sms: { enabled: false } };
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
        fetchMock.mockImplementation(() => Promise.reject(new Error('ECONNREFUSED')));
        renderPage('en');

        await channelDecided();
        expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'Email' })).toBeInTheDocument();
    });

    it('older API without the sms field → phone first (back-compat)', async () => {
        healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null } };
        renderPage('en');

        await channelDecided();
        expect(screen.getByPlaceholderText('5X XXX XXXX')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Phone' })).toHaveAttribute('aria-pressed', 'true');
    });

    it('stored email channel still restores immediately in a no-SMS env', async () => {
        localStorage.setItem('koralink_auth_channel', 'email');
        localStorage.setItem('koralink_auth_email_draft', 'returning@player.com');
        healthBody = { status: 'ok', turnstile: { enabled: false, siteKey: null }, sms: { enabled: false } };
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

        resolveHealth?.(new Response(JSON.stringify({ status: 'ok', sms: { enabled: false } }), { status: 200 }));
        await channelDecided();
        expect(screen.queryByTestId('channel-skeleton')).toBeNull();
        expect(container.querySelectorAll('[data-testid="channel-skeleton"]')).toHaveLength(0);
    });
});
