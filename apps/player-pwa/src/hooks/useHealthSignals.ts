'use client';

/**
 * Launch-lane F1 (run #212) + t_73b5b0dd (owner P1, 2026-12-02): ONE fetch of
 * GET /api/v1/health feeding BOTH login enablement signals:
 *
 *  - `turnstile` — the captcha block: the login widget mounts only when the
 *    API actually arms + keys Turnstile, so flag-off deployments download
 *    nothing and gate nothing.
 *  - `sms.enabled` — phone-channel availability: prod with no SMS provider
 *    answers 503 SMS_UNAVAILABLE on every phone code send, so the login must
 *    open on Email and not offer the dead Phone tab.
 *
 * `smsEnabled === null` means "unknown" (health still loading, unreachable,
 * or an older API without the field) — consumers must treat null EXACTLY as
 * today's behavior (phone first). `settled` distinguishes "still loading"
 * from "answered without the field".
 *
 * This file REPLACES useTurnstileEnabled.ts (t_73b5b0dd): the login page now
 * consumes the combined signal. useTurnstileEnabled() remains as the single
 * captcha-only view of the SAME fetch for the verify page — the two hooks are
 * one fetch per mounting component, never two requests on one page.
 */

import { useEffect, useState } from 'react';

/** t_73b5b0dd (claude r2): the skeleton must never outlive a dead API. */
export const HEALTH_TIMEOUT_MS = 3500;

export interface TurnstileStatus {
  enabled: boolean;
  siteKey: string | null;
}

export interface HealthSignals {
  turnstile: TurnstileStatus | null;
  /** null = unknown / older API / health unreachable — behave as today. */
  smsEnabled: boolean | null;
  /** true once the health fetch finished (ok or failed) — SSR-safe. */
  settled: boolean;
}

export function useHealthSignals(): HealthSignals {
  const [signals, setSignals] = useState<HealthSignals>({
    turnstile: null,
    smsEnabled: null,
    settled: false,
  });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // t_73b5b0dd (claude r2): the login form now WAITS for this signal, so a
    // blackholed API must not hold the skeleton forever — 3.5s then abort into
    // the catch path: smsEnabled stays null → phone-first (exactly today's
    // behavior). Same budget class as the SW networkTimeoutSeconds policy.
    const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
    (async () => {
      try {
        // Same origin resolution the fetcher uses (env or hostname:3001).
        // Raw fetch on purpose: no auth, no 401 self-heal, no breadcrumbs.
        const base =
          process.env.NEXT_PUBLIC_API_URL ??
          `http://${window.location.hostname}:3001/api/v1`;
        const res = await fetch(`${base}/health`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          turnstile?: TurnstileStatus;
          sms?: { enabled?: boolean };
        };
        if (cancelled) return;
        setSignals({
          turnstile: data?.turnstile ?? null,
          smsEnabled: typeof data?.sms?.enabled === 'boolean' ? data.sms.enabled : null,
          settled: true,
        });
      } catch {
        // unreachable, non-200'd out, or TIMED OUT (abort) → leave null → the
        // widget never mounts (fail-open for the WIDGET only; the SERVER still
        // fails closed when armed) and the login keeps today's phone-first
        // behavior. The skeleton resolves either way — it never hangs.
      } finally {
        clearTimeout(timeout);
        if (!cancelled) setSignals((prev) => ({ ...prev, settled: true }));
      }
    })();
    return () => {
      cancelled = true;
      clearTimeout(timeout);
      controller.abort();
    };
  }, []);

  return signals;
}

/**
 * Captcha-only view of the SAME health fetch — kept for consumers that do not
 * need the sms signal (verify page).
 */
export function useTurnstileEnabled(): TurnstileStatus | null {
  return useHealthSignals().turnstile;
}
