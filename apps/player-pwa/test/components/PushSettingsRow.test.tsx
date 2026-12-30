import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import React from 'react';
import PushSettingsRow from '@/components/settings/PushSettingsRow';
import { useAppStore } from '@/store/useAppStore';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';

/**
 * P2-507 (run #291) — Settings hub inline push toggle:
 * - On/Off state + aria-pressed mirror isSubscribed
 * - subscribe() outcomes → existing common.* toast copy (never raw errors)
 * - unsubscribe failure → common.pushUnsubscribeFailed
 * - busy (subscribing/unsubscribing) disables the toggle, no double-fire
 * - unsupported browser → disabled toggle + install hint
 * The push hook is mocked (no SW/pushManager in jsdom); the STORE is real so
 * the toast wiring is what's asserted.
 */

const mockSubscribe = vi.fn();
const mockUnsubscribe = vi.fn();
let mockPushState: {
    permission: NotificationPermission;
    isSubscribed: boolean;
    isSubscribing: boolean;
    isUnsubscribing: boolean;
    isSupported: boolean;
    subscribe: () => Promise<string>;
    unsubscribe: () => Promise<boolean>;
};

vi.mock('@/hooks/usePushNotifications', () => ({
    usePushNotifications: () => mockPushState,
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
    trackEvent: vi.fn(),
    captureError: vi.fn(),
}));

function renderRow(locale: 'en' | 'ar' = 'en') {
    return render(
        <NextIntlClientProvider messages={locale === 'ar' ? arMessages : enMessages} locale={locale}>
            <PushSettingsRow />
        </NextIntlClientProvider>,
    );
}

const toastMessage = () => useAppStore.getState().toast?.message;

beforeEach(() => {
    vi.clearAllMocks();
    mockPushState = {
        permission: 'default',
        isSubscribed: false,
        isSubscribing: false,
        isUnsubscribing: false,
        isSupported: true,
        subscribe: () => mockSubscribe(),
        unsubscribe: () => mockUnsubscribe(),
    };
    mockSubscribe.mockResolvedValue('ok');
    mockUnsubscribe.mockResolvedValue(true);
    useAppStore.setState({ toast: null });
});

describe('PushSettingsRow (P2-507)', () => {
    it('subscribed=true renders On with aria-pressed=true', () => {
        mockPushState.isSubscribed = true;
        renderRow();
        const toggle = screen.getByTestId('push-settings-toggle');
        expect(toggle).toHaveTextContent('On');
        expect(toggle).toHaveAttribute('aria-pressed', 'true');
        expect(toggle).not.toBeDisabled();
    });

    it('subscribed=false renders Off with aria-pressed=false', () => {
        renderRow();
        const toggle = screen.getByTestId('push-settings-toggle');
        expect(toggle).toHaveTextContent('Off');
        expect(toggle).toHaveAttribute('aria-pressed', 'false');
    });

    it('subscribe() ok fires the success toast', async () => {
        renderRow();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        await waitFor(() =>
            expect(toastMessage()).toBe(enMessages.common.pushNudgeSuccess),
        );
        expect(mockSubscribe).toHaveBeenCalledTimes(1);
        expect(useAppStore.getState().toast?.type).toBe('success');
    });

    it('permission-denied outcome shows the browser-settings copy', async () => {
        mockSubscribe.mockResolvedValue('permission-denied');
        renderRow();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        await waitFor(() =>
            expect(toastMessage()).toBe(enMessages.common.pushPermissionDenied),
        );
    });

    it.each([
        ['not-configured', enMessages.common.pushNotConfigured],
        ['not-installed', enMessages.common.installRequired],
        ['error', enMessages.common.pushSubscribeFailed],
    ])('%s outcome maps to its localized copy', async (outcome, copy) => {
        mockSubscribe.mockResolvedValue(outcome);
        renderRow();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        await waitFor(() => expect(toastMessage()).toBe(copy));
    });

    it('a rejecting subscribe() still shows the generic failure copy (never raw message)', async () => {
        mockSubscribe.mockRejectedValue(new Error('raw internal boom'));
        renderRow();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        await waitFor(() =>
            expect(toastMessage()).toBe(enMessages.common.pushSubscribeFailed),
        );
    });

    it('tapping while subscribed unsubscribes; failure shows the unsubscribe copy', async () => {
        mockPushState.isSubscribed = true;
        mockUnsubscribe.mockResolvedValue(false);
        renderRow();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        await waitFor(() =>
            expect(toastMessage()).toBe(enMessages.common.pushUnsubscribeFailed),
        );
        expect(mockUnsubscribe).toHaveBeenCalledTimes(1);
        expect(mockSubscribe).not.toHaveBeenCalled();
    });

    it('busy state disables the toggle and ignores taps', () => {
        mockPushState.isSubscribing = true;
        const { rerender } = renderRow();
        const toggle = screen.getByTestId('push-settings-toggle');
        expect(toggle).toBeDisabled();
        expect(toggle).toHaveAttribute('aria-busy', 'true');
        fireEvent.click(toggle);
        expect(mockSubscribe).not.toHaveBeenCalled();

        mockPushState = { ...mockPushState, isSubscribing: false, isSubscribed: true, isUnsubscribing: true };
        rerender(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <PushSettingsRow />
            </NextIntlClientProvider>,
        );
        expect(screen.getByTestId('push-settings-toggle')).toBeDisabled();
        fireEvent.click(screen.getByTestId('push-settings-toggle'));
        expect(mockUnsubscribe).not.toHaveBeenCalled();
    });

    it('double tap fires subscribe() once', async () => {
        let resolve: (v: string) => void = () => {};
        mockSubscribe.mockReturnValue(new Promise<string>((r) => { resolve = r; }));
        renderRow();
        const toggle = screen.getByTestId('push-settings-toggle');
        fireEvent.click(toggle);
        fireEvent.click(toggle);
        resolve('ok');
        await waitFor(() => expect(toastMessage()).toBe(enMessages.common.pushNudgeSuccess));
        expect(mockSubscribe).toHaveBeenCalledTimes(1);
    });

    it('unsupported browser: disabled toggle + install hint', () => {
        mockPushState.isSupported = false;
        renderRow();
        const toggle = screen.getByTestId('push-settings-toggle');
        expect(toggle).toBeDisabled();
        expect(toggle).toHaveAttribute('aria-pressed', 'false');
        expect(screen.getByRole('note')).toHaveTextContent(enMessages.common.installRequired);
    });

    it('renders Arabic state copy', () => {
        mockPushState.isSubscribed = true;
        renderRow('ar');
        expect(screen.getByTestId('push-settings-toggle')).toHaveTextContent(
            arMessages.profile.notificationsOn,
        );
        expect(screen.getByText(arMessages.settings.notifications)).toBeInTheDocument();
    });
});
