/**
 * t_2b34eebe (PR-Agent r3) — useHealthSignals, the ONE /health fetch feeding
 * the admin login's two enablement signals (turnstile + sms.enabled).
 *
 * Contract:
 *  - parses sms.enabled + turnstile from a 200 response;
 *  - health unreachable (reject) → smsEnabled null + turnstile null, settled
 *    true — the login behaves exactly as today (phone first, widget off);
 *  - a fetch that never resolves settles via HEALTH_TIMEOUT_MS (the skeleton
 *    must never outlive a dead API — parity with the player hook's claude-r2
 *    fix, apps/player-pwa/test/hooks/useHealthSignals.test.tsx);
 *  - a probe that TIMED OUT does not poison the connectivity-return re-probe:
 *    the next probe runs with a FRESH controller and its answer lands.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act, cleanup } from '@testing-library/react';
import {
  useHealthSignals,
  HEALTH_TIMEOUT_MS,
} from '@/lib/use-health-signals';

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  // Explicit: the admin vitest config has NO vitest globals, so RTL's
  // auto-cleanup never registers — without this, earlier tests' hooks stay
  // mounted with live 'online' listeners and bleed probes into later tests.
  cleanup();
  vi.unstubAllGlobals();
});

const healthOk = (body: Record<string, unknown>, status = 200) =>
  Promise.resolve(new Response(JSON.stringify(body), { status }));

describe('useHealthSignals (t_2b34eebe)', () => {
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

  it('a fetch that never resolves settles via the timeout (PR-Agent r3, skeleton never hangs)', async () => {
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
        await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS + 500);
      });
      expect(result.current.settled).toBe(true);
      expect(result.current.smsEnabled).toBeNull();
      expect(result.current.turnstile).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('a timed-out probe does not poison the connectivity-return re-probe (fresh controller)', async () => {
    vi.useFakeTimers();
    try {
      // Probe 1: blackholed — only the abort can end it.
      fetchMock.mockImplementationOnce(
        (_url: RequestInfo | URL, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener('abort', () =>
              reject(new Error('AbortError')),
            );
          }),
      );
      const { result } = renderHook(() => useHealthSignals());
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HEALTH_TIMEOUT_MS + 500);
      });
      expect(result.current.settled).toBe(true);
      expect(result.current.smsEnabled).toBeNull();

      // Probe 2 (connectivity return): the API answers sms:false. A shared
      // (already-aborted) controller would reject this probe too — the
      // per-probe controller is what makes this pass.
      fetchMock.mockReturnValueOnce(
        healthOk({ status: 'ok', sms: { enabled: false } }),
      );
      act(() => {
        window.dispatchEvent(new Event('online'));
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(0);
      });
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(result.current.smsEnabled).toBe(false);
      expect(result.current.settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});
