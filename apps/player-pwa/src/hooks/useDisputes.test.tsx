/**
 * useOpenDispute request flow (run #244): files=[] posts EXACTLY the
 * pre-attachment body; with files it creates → uploads → attaches paths.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { act, renderHook, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

const fetcherMock = vi.fn();
vi.mock('@/lib/fetcher', () => ({
    fetcher: (...args: unknown[]) => fetcherMock(...args),
    FetchError: class FetchError extends Error {},
}));
vi.mock('@/providers/ObservabilityProvider', () => ({
    trackEvent: vi.fn(),
    captureError: vi.fn(),
}));

import { useOpenDispute } from './useDisputes';

const DISPUTE = {
    id: '11111111-2222-4333-8444-555555555555',
    type: 'pitch_condition',
    status: 'opened',
    decision: null,
    has_appealed: false,
    evidence_count: 1,
    created_at: '2026-11-30T00:00:00.000Z',
    updated_at: '2026-11-30T00:00:00.000Z',
};

function wrapper({ children }: { children: ReactNode }) {
    const qc = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
    return <QueryClientProvider client={qc}>{children}</QueryClientProvider>;
}

describe('useOpenDispute (run #244)', () => {
    beforeEach(() => fetcherMock.mockReset());

    it('files=[] posts exactly the old body and nothing else', async () => {
        fetcherMock.mockResolvedValueOnce(DISPUTE);
        const { result } = renderHook(() => useOpenDispute('m1'), { wrapper });
        await act(async () => {
            await result.current.mutateAsync({ type: 'other', reason: 'late', files: [] });
        });
        expect(fetcherMock).toHaveBeenCalledTimes(1);
        expect(fetcherMock).toHaveBeenCalledWith('/matches/m1/dispute', {
            method: 'POST',
            body: JSON.stringify({ type: 'other', reason: 'late' }),
        });
    });

    it('with files: create → upload each to /media/disputes?disputeId → attach paths', async () => {
        fetcherMock
            .mockResolvedValueOnce(DISPUTE)
            .mockResolvedValueOnce({ path: `/media/disputes/${DISPUTE.id}/a.jpg`, bytes: 1 })
            .mockResolvedValueOnce({ ...DISPUTE, evidence_count: 2 });
        const { result } = renderHook(() => useOpenDispute('m1'), { wrapper });
        const file = new File([new Uint8Array(4)], 'a.jpg', { type: 'image/jpeg' });
        await act(async () => {
            await result.current.mutateAsync({ type: 'pitch_condition', files: [file] });
        });
        await waitFor(() => expect(result.current.isSuccess).toBe(true));
        expect(fetcherMock).toHaveBeenCalledTimes(3);
        const [uploadPath, uploadOpts] = fetcherMock.mock.calls[1];
        expect(uploadPath).toBe(`/media/disputes?disputeId=${DISPUTE.id}`);
        expect((uploadOpts as { body: unknown }).body).toBeInstanceOf(FormData);
        expect(fetcherMock.mock.calls[2]).toEqual([
            '/matches/m1/dispute',
            {
                method: 'POST',
                body: JSON.stringify({
                    type: 'pitch_condition',
                    evidencePaths: [`/media/disputes/${DISPUTE.id}/a.jpg`],
                }),
            },
        ]);
        expect(result.current.data?.evidence_count).toBe(2);
    });

    it('P2-432: a mid-upload failure fires best-effort DELETEs of THIS attempt uploads, then rethrows', async () => {
        const SHA_A = 'a'.repeat(64);
        fetcherMock
            .mockResolvedValueOnce(DISPUTE) // step 1 create
            .mockResolvedValueOnce({ path: `/media/disputes/${DISPUTE.id}/${SHA_A}.jpg`, bytes: 1 }) // upload 1 OK
            .mockRejectedValueOnce(new Error('upload 2 failed')); // upload 2 fails
        // The fire-and-forget rollback DELETEs resolve whenever they resolve.
        fetcherMock.mockResolvedValue({ removed: true });
        const { result } = renderHook(() => useOpenDispute('m1'), { wrapper });
        const f1 = new File([new Uint8Array(4)], 'a.jpg', { type: 'image/jpeg' });
        const f2 = new File([new Uint8Array(4)], 'b.jpg', { type: 'image/jpeg' });
        await act(async () => {
            await expect(
                result.current.mutateAsync({ type: 'pitch_condition', files: [f1, f2] }),
            ).rejects.toThrow('upload 2 failed');
        });
        // create + upload1 + upload2 = 3 awaited calls; the rollback DELETE is
        // the 4th (fire-and-forget — flushed before asserting).
        await act(async () => {
            await new Promise((r) => setTimeout(r, 0));
        });
        expect(fetcherMock.mock.calls[3]).toEqual([
            `/media/disputes/${DISPUTE.id}/uploads/${SHA_A}`,
            { method: 'DELETE' },
        ]);
        // Step 3 (attach) never ran.
        expect(fetcherMock).toHaveBeenCalledTimes(4);
    });
});
