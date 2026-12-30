/**
 * Settings hub (P2-133, run #104) — page-level specs.
 *
 * The hub is a LINK surface: it must render every preference entry point
 * (push settings, host guide, email section, data rights, legal, language,
 * sign-out) with correct hrefs, WITHOUT duplicating any state (the PDPL
 * sheets and push toggles stay on the profile page — deep-link anchors
 * #notifications / #account are the contract).
 *
 * Mocks: next/navigation (pathname drives the locale), EmailSection (has its
 * own component specs; here it's a stub), useOnlineStatus (online).
 */
import { describe, it, expect, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import SettingsPage from '@/app/[locale]/(main)/settings/page';

let mockPathname = '/en/settings';
const pushMock = vi.fn();

vi.mock('next/navigation', () => ({
    usePathname: () => mockPathname,
    useRouter: () => ({ push: pushMock, replace: vi.fn(), back: vi.fn() }),
}));

vi.mock('@/components/profile/EmailSection', () => ({
    default: () => <div data-testid="email-section-stub" />,
}));

// P2-507: the notifications row is now an inline push toggle (own specs in
// test/components/PushSettingsRow.test.tsx) — stub the hook (no SW in jsdom).
vi.mock('@/hooks/usePushNotifications', () => ({
    usePushNotifications: () => ({
        permission: 'default',
        isSubscribed: false,
        isSubscribing: false,
        isUnsubscribing: false,
        isSupported: true,
        subscribe: vi.fn(),
        unsubscribe: vi.fn(),
    }),
}));

vi.mock('@/hooks/useOnlineStatus', () => ({
    useOnlineStatus: () => true,
}));

function renderPage(locale: 'en' | 'ar') {
    mockPathname = `/${locale}/settings`;
    return render(
        <NextIntlClientProvider
            messages={locale === 'ar' ? arMessages : enMessages}
            locale={locale}
        >
            <SettingsPage />
        </NextIntlClientProvider>,
    );
}

describe('settings hub (P2-133)', () => {
    it('renders the header title and every section label (EN)', () => {
        renderPage('en');
        expect(screen.getByRole('heading', { name: 'Settings' })).toBeInTheDocument();
        expect(screen.getByText('Notifications')).toBeInTheDocument();
        expect(screen.getByText('My data')).toBeInTheDocument();
        expect(screen.getByText('Privacy & legal')).toBeInTheDocument();
        expect(screen.getByText('Account')).toBeInTheDocument();
    });

    it('renders push as an inline toggle (P2-507), not a link to the profile', () => {
        renderPage('en');
        const label = screen.getByText('Push notification settings');
        expect(label.closest('a')).toBeNull();
        expect(screen.getByTestId('push-settings-toggle')).toHaveAttribute('aria-pressed', 'false');
        // PR-Agent r2 (run #291): the granular-prefs path STAYS alongside the
        // master toggle — only the master row stopped being a link.
        expect(screen.getByText('Notification preferences').closest('a')).toHaveAttribute(
            'href',
            '/en/profile#notifications',
        );
    });

    it('links data actions to the profile anchors (LINK, never duplicate)', () => {
        renderPage('en');
        const exportRow = screen.getByText('Download my data').closest('a');
        expect(exportRow).toHaveAttribute('href', '/en/profile#account');
        const deleteRow = screen.getByText('Delete my account').closest('a');
        expect(deleteRow).toHaveAttribute('href', '/en/profile#account');
        const signOut = screen.getByText('Sign Out').closest('a');
        expect(signOut).toHaveAttribute('href', '/en/profile#account');
    });

    it('shows the PDPL data note (what export/delete do, 30-day grace)', () => {
        renderPage('en');
        expect(screen.getByRole('note')).toHaveTextContent(/30-day grace window/);
    });

    it('renders the language toggle row with a localized aria label', () => {
        renderPage('en');
        expect(screen.getByTestId('language-toggle')).toHaveAttribute(
            'aria-label',
            'Language',
        );
    });

    it('renders the Arabic surface with localized labels (RTL parity)', () => {
        renderPage('ar');
        expect(screen.getByRole('heading', { name: 'الإعدادات' })).toBeInTheDocument();
        expect(screen.getByText('إعدادات الإشعارات الفورية')).toBeInTheDocument();
        expect(screen.getByText('بياناتي')).toBeInTheDocument();
        expect(screen.getByTestId('language-toggle')).toHaveAttribute(
            'aria-label',
            'اللغة',
        );
    });

    it('links the host guide row to the host-guide route', () => {
        renderPage('en');
        const row = screen.getByText('Host guide').closest('a');
        expect(row).toHaveAttribute('href', '/en/host-guide');
    });

    it('links legal links to privacy + terms routes', () => {
        renderPage('en');
        expect(screen.getByText('Privacy Policy').closest('a')).toHaveAttribute(
            'href',
            '/en/privacy',
        );
        expect(screen.getByText('Terms of Service').closest('a')).toHaveAttribute(
            'href',
            '/en/terms',
        );
    });

    it('exposes the settings entry row on the profile page (discoverability contract)', () => {
        // The hub is only useful if profile links to it. Rendering the whole
        // profile page here would need 8 hook mocks — a structure assertion
        // pins the same contract (repo pattern: offline-banner-coverage).
        const src = readFileSync(
            join(__dirname, '../../src/app/[locale]/(main)/profile/page.tsx'),
            'utf-8',
        );
        expect(src).toContain("href={`/${locale}/settings`}");
        expect(src).toContain("t('settings.title')");
    });
});
