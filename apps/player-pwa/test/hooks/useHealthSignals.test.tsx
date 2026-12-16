/**
 * t_73b5b0dd (owner P1, 2026-12-02) — useHealthSignals, the ONE /health fetch
 * feeding the login's two enablement signals.
 *
 * Contract:
 *  - parses sms.enabled + turnstile from a 200 response;
 *  - health unreachable (reject) → smsEnabled null + turnstile null, settled
 *    true — consumers behave exactly as today (phone first, widget off);
 *  - non-200 → same unknown shape;
 *  - an older API without `sms` → smsEnabled null (back-compat);
 *  - settled flips true even on failure (the skeleton must never hang).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { useHealthSignals, HEALTH_TIMEOUT_MS } from '@/hooks/useHealthSignals';

const fetchMock = vi.fn();

beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
    vi.unstubAllGlobals();
});

const healthOk = (body: Record<string, unknown>, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('useHealthSignals (t_73b5b0dd)', () => {
    it('parses sms.enabled + turnstile from a healthy response', async () => {
        fetchMock.mockReturnValue(
            healthOk({
                status: 'ok',
                turnstile: { enabled: true, siteKey: 'k' },
                sms: { enabled: false },
            }),
        );
        const { result } = renderHook(() => useHealthSignals());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.smsEnabled).toBe(false);
        expect(result.current.turnstile).toEqual({ enabled: true, siteKey: 'k' });
    });

    it('health unreachable → unknown signal but settled (today behavior)', async () => {
        fetchMock.mockReturnValue(Promise.reject(new Error('ECONNREFUSED')));
        const { result } = renderHook(() => useHealthSignals());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.smsEnabled).toBeNull();
        expect(result.current.turnstile).toBeNull();
    });

    it('non-200 response → unknown signal but settled', async () => {
        fetchMock.mockReturnValue(healthOk({ status: 'ok' }, 503));
        const { result } = renderHook(() => useHealthSignals());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.smsEnabled).toBeNull();
        expect(result.current.turnstile).toBeNull();
    });

    it('older API without the sms field → smsEnabled null (back-compat)', async () => {
        fetchMock.mockReturnValue(
            healthOk({ status: 'ok', turnstile: { enabled: false, siteKey: null } }),
        );
        const { result } = renderHook(() => useHealthSignals());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.smsEnabled).toBeNull();
        expect(result.current.turnstile).toEqual({ enabled: false, siteKey: null });
    });

    it('non-boolean sms.enabled → smsEnabled null (defensive)', async () => {
        fetchMock.mockReturnValue(healthOk({ status: 'ok', sms: { enabled: 'yes' } }));
        const { result } = renderHook(() => useHealthSignals());
        await waitFor(() => expect(result.current.settled).toBe(true));
        expect(result.current.smsEnabled).toBeNull();
    });

    it('a fetch that never resolves settles via the timeout (claude r2, skeleton never hangs)', async () => {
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
            const { result } = renderHook(() => useHealthSignals());
            expect(result.current.settled).toBe(false);
            await act(async () => {
                vi.advanceTimersByTime(HEALTH_TIMEOUT_MS + 500);
            });
            expect(result.current.settled).toBe(true);
            expect(result.current.smsEnabled).toBeNull();
            expect(result.current.turnstile).toBeNull();
        } finally {
            vi.useRealTimers();
        }
    });
});
