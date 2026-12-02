/**
 * P2-432 (run #248) — ReportDisputeSheet stored-upload manager.
 *
 * The manager surfaces ONLY on a 409 + DISPUTE_UPLOAD_CAP error: healthy
 * flows never call the storage LIST; the cap flow lists uploads, marks
 * attached evidence immutable, offers Remove on unattached objects, and
 * refreshes after a removal.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import { FetchError } from '@/lib/fetcher';
import ReportDisputeSheet from './ReportDisputeSheet';

const DISPUTE_ID = '11111111-2222-4333-8444-555555555555';
const SHA1 = 'a'.repeat(64);
const SHA2 = 'b'.repeat(64);

const fetcherMock = vi.fn();
vi.mock('@/lib/fetcher', async () => {
    const actual = await vi.importActual<typeof import('@/lib/fetcher')>('@/lib/fetcher');
    return { ...actual, fetcher: (...args: unknown[]) => fetcherMock(...args) };
});

vi.mock('@/providers/ObservabilityProvider', () => ({
    useObservability: () => ({ trackEvent: vi.fn(), captureError: vi.fn() }),
    trackEvent: vi.fn(),
    captureError: vi.fn(),
}));

function capError(): FetchError {
    return new FetchError(
        'This dispute already has the maximum of 12 evidence images stored.',
        409,
        '/media/disputes',
        'DISPUTE_UPLOAD_CAP',
    );
}

const UPLOAD_STATE = {
    disputeId: DISPUTE_ID,
    terminal: false,
    attachedPaths: [`/media/disputes/${DISPUTE_ID}/${SHA1}.jpg`],
    uploads: [
        { uploadId: SHA1, path: `/media/disputes/${DISPUTE_ID}/${SHA1}.jpg`, lastModifiedIso: '2026-12-01T10:00:00.000Z' },
        { uploadId: SHA2, path: `/media/disputes/${DISPUTE_ID}/${SHA2}.png`, lastModifiedIso: null },
    ],
};

function renderSheet(opts: { error?: FetchError | null; locale?: 'en' | 'ar' } = {}) {
    const qc = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    render(
        <NextIntlClientProvider messages={opts.locale === 'ar' ? arMessages : enMessages} locale={opts.locale ?? 'en'}>
            <QueryClientProvider client={qc}>
                <ReportDisputeSheet
                    isOpen
                    onClose={() => {}}
                    matchTitle="Friday 5v5"
                    openDispute={{ id: DISPUTE_ID, type: 'no_show', status: 'opened' }}
                    isPending={false}
                    error={opts.error ?? null}
                    onSubmit={vi.fn()}
                />
            </QueryClientProvider>
        </NextIntlClientProvider>,
    );
}

describe('ReportDisputeSheet stored-upload manager (P2-432)', () => {
    beforeEach(() => {
        fetcherMock.mockReset();
        // mediaUrl/disputeUrl read the env per call (module convention).
        vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    });

    afterEach(() => {
        vi.unstubAllEnvs();
    });

    it('healthy flow (no error) never fetches the storage LIST', () => {
        renderSheet();
        expect(screen.queryByTestId('dispute-storage-state')).toBeNull();
        expect(fetcherMock).not.toHaveBeenCalled();
    });

    it('non-cap error does not mount the manager', () => {
        renderSheet({ error: new FetchError('nope', 403, '/x', 'NOT_ROSTER') });
        expect(screen.queryByTestId('dispute-storage-state')).toBeNull();
        expect(fetcherMock).not.toHaveBeenCalled();
    });

    it('cap error mounts the manager and lists uploads with attached/unattached labels', async () => {
        fetcherMock.mockResolvedValueOnce(UPLOAD_STATE);
        renderSheet({ error: capError() });
        expect(await screen.findByTestId('dispute-storage-state')).toBeTruthy();
        expect(fetcherMock.mock.calls[0][0]).toBe(`/media/disputes/${DISPUTE_ID}/uploads`);
        expect(await screen.findByText(enMessages.dispute.storageAttached)).toBeTruthy();
        expect(screen.getByText(enMessages.dispute.storageUnattached)).toBeTruthy();
        const removeBtns = screen.getAllByText(enMessages.dispute.storageRemove);
        expect(removeBtns.length).toBe(1); // attached evidence has NO remove button
    });

    it('Remove fires DELETE and refreshes the list', async () => {
        fetcherMock
            .mockResolvedValueOnce(UPLOAD_STATE) // list
            .mockResolvedValueOnce({ removed: true }) // delete
            .mockResolvedValueOnce({
                ...UPLOAD_STATE,
                uploads: [UPLOAD_STATE.uploads[0]],
            });
        renderSheet({ error: capError() });
        const btn = await screen.findByText(enMessages.dispute.storageRemove);
        btn.click();
        await waitFor(() => expect(fetcherMock).toHaveBeenCalledTimes(3));
        expect(fetcherMock.mock.calls[1]).toEqual([
            `/media/disputes/${DISPUTE_ID}/uploads/${SHA2}`,
            { method: 'DELETE' },
        ]);
        await waitFor(() =>
            expect(screen.queryByText(enMessages.dispute.storageUnattached)).toBeNull(),
        );
    });

    it('EN and AR both render the manager copy (parity pin)', async () => {
        fetcherMock.mockResolvedValue(UPLOAD_STATE);
        renderSheet({ error: capError(), locale: 'ar' });
        expect(await screen.findByTestId('dispute-storage-state')).toBeTruthy();
        expect(screen.getByText(arMessages.dispute.storageTitle)).toBeTruthy();
    });
});
