/**
 * Regression tests — language switching (2026-09-11 + 2026-09-17).
 *
 * v1: header was a dead-end back arrow → replaced with a toggle.
 * v2: the toggle changed the URL but NEXT_LOCALE was never persisted → the
 *     middleware snapped the UI back to the first-detected locale.
 * v3 (2026-09-17): the bare globe icon (tap = instant flip) became a
 *     segmented ع/EN pill — the current language is VISIBLE and pressed,
 *     tapping the other segment switches. Same component now serves the
 *     login header AND the profile language row.
 *
 * Guards here (integration-style — the REAL locale-routing module runs):
 *  1. Segmented toggle renders on /en/login with EN pressed, ع inactive.
 *  2. Clicking ع on /en/login → navigates to /ar/login AND persists
 *     NEXT_LOCALE=ar.
 *  3. Arabic leg: /ar/login shows ع pressed; clicking EN → /en/login +
 *     NEXT_LOCALE=en (localized group aria-label parity guard).
 *  4. Clicking the ALREADY-ACTIVE segment must NOT navigate (a toggle,
 *     not a flip-flop reload).
 *  5. The old globe icon is gone from the login header.
 *  6. Content block stays click-transparent (dead-tap incident 2026-09-11).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import LoginPage from '@/app/[locale]/(auth)/login/page';
import { resetHealthResponse, stubHealthFetch } from '../helpers/health-stub';

let mockPathname = '/en/login';
const backMock = vi.fn();
const assignMock = vi.fn();

vi.mock('next/navigation', () => ({
    useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: backMock }),
    usePathname: () => mockPathname,
    useSearchParams: () => new URLSearchParams(''),
}));

// DevLoginBar depends on NEXT_PUBLIC_* env baking — irrelevant here.
vi.mock('@/components/auth/DevLoginBar', () => ({ default: () => null }));

function renderPage(locale: 'en' | 'ar') {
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

describe('login header language toggle (segmented ع/EN)', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockPathname = '/en/login';
        document.cookie = 'NEXT_LOCALE=; max-age=0; path=/';
        localStorage.removeItem('koralink_locale');
        // t_73b5b0dd: the login waits on /health before showing the channel
        // UI — serve the neutral sms:true default for this suite.
        resetHealthResponse();
        stubHealthFetch();
        Object.defineProperty(window, 'location', {
            writable: true,
            value: { ...window.location, assign: assignMock, href: 'http://localhost/en/login' },
        });
    });
    afterEach(() => vi.unstubAllGlobals());

    it('renders the segmented toggle with EN pressed on /en/login', () => {
        renderPage('en');
        const group = screen.getByRole('group', { name: 'Change language' });
        expect(group).toHaveAttribute('data-testid', 'language-toggle');
        // Segments carry endonym aria-labels ('English'/'العربية') — those ARE
        // their accessible names; the visible 'ع'/'EN' glyphs are decorative.
        expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'العربية' })).toHaveAttribute('aria-pressed', 'false');
    });

    it('clicking ع on /en/login → /ar/login AND persists NEXT_LOCALE=ar', () => {
        renderPage('en');
        fireEvent.click(screen.getByRole('button', { name: 'العربية' }));
        expect(assignMock).toHaveBeenCalledTimes(1);
        expect(assignMock).toHaveBeenCalledWith('/ar/login');
        expect(document.cookie).toContain('NEXT_LOCALE=ar');
        expect(backMock).not.toHaveBeenCalled();
    });

    it('Arabic leg: ع pressed on /ar/login; clicking EN → /en/login + NEXT_LOCALE=en', () => {
        mockPathname = '/ar/login';
        renderPage('ar');
        expect(screen.getByRole('button', { name: 'العربية' })).toHaveAttribute('aria-pressed', 'true');
        expect(screen.getByRole('button', { name: 'English' })).toHaveAttribute('aria-pressed', 'false');
        fireEvent.click(screen.getByRole('button', { name: 'English' }));
        expect(assignMock).toHaveBeenCalledWith('/en/login');
        expect(document.cookie).toContain('NEXT_LOCALE=en');
        // Localized group aria-label parity (ar.json).
        expect(screen.getByRole('group', { name: 'تغيير اللغة' })).toBeInTheDocument();
    });

    it('clicking the ALREADY-ACTIVE segment does not navigate (toggle, not flip-flop)', () => {
        renderPage('en');
        fireEvent.click(screen.getByRole('button', { name: 'English' }));
        expect(assignMock).not.toHaveBeenCalled();
    });

    it('the old globe icon is gone from the login header', () => {
        const { container } = renderPage('en');
        expect(container.querySelector('.lucide-globe')).toBeNull();
        expect(container.querySelector('.lucide-arrow-left')).toBeNull();
    });

    it('content block starts BELOW the header (no -mt-16 overlap lift)', async () => {
        // t_2b34eebe (owner, 2026-12-03): the old -mt-16 optical lift pulled
        // the centered content OVER the header row; on short screens (375x548)
        // it landed the heading under the language toggle instead of
        // scrolling. The block is now a plain flex child — the header is
        // never overlapped, and (with min-height:auto intact) a too-tall
        // block grows the page so the scroll-container scrolls.
        const { container } = renderPage('en');
        // t_73b5b0dd: wait for the channel decision so the phone input exists
        // (neutral sms:true default from test/setup.ts).
        await screen.findByTestId('channel-selector');
        const block = container.querySelector('[data-testid="login-content"]');
        expect(block).not.toBeNull();
        // The negative-margin lift is GONE from the page (not just the block).
        expect(container.innerHTML).not.toContain('-mt-16');
        expect(block?.className).toContain('justify-center');
        expect(block?.className).not.toContain('min-h-0');
        expect(block?.className).toContain('pointer-events-none');
        // Interactive descendants re-enable hit-testing via arbitrary variants
        // on the block itself (inputs, buttons, links).
        expect(block?.className).toContain('[&_input]:pointer-events-auto');
        expect(block?.className).toContain('[&_button]:pointer-events-auto');
        expect(block?.className).toContain('[&_a]:pointer-events-auto');
        // The phone input must not carry its own pointer-events suppression.
        const input = block?.querySelector('input');
        expect(input).not.toBeNull();
        expect(input?.className).not.toContain('pointer-events-none');
        // The continue CTA (in the bottom section) stays a real button.
        const continueCtas = screen.getAllByRole('button', { name: /Continue/ });
        expect(continueCtas.length).toBeGreaterThanOrEqual(1);
    });
});
