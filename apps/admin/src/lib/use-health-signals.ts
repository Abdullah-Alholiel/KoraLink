'use client';

/**
 * t_2b34eebe (owner, 2026-12-03): reads GET /health for BOTH login
 * enablement signals — mirrors the player app's hook
 * (apps/player-pwa/src/hooks/useHealthSignals.ts, t_73b5b0dd):
 *
 *  - `turnstile` — the captcha block: the login widget mounts only when the
 *    API actually arms + keys Turnstile (t_5b44559a behavior, unchanged).
 *  - `sms.enabled` — phone-channel availability: when the API cannot deliver
 *    SMS codes (prod with no provider), the console login OPENS on Email.
 *    Both tabs stay — admins may have SMS in a future environment.
 *
 * ONE fetch per mounting component feeds both signals — never two /health
 * requests on one page (the player-app rule). On failure it leaves
 * `turnstile` null (widget never mounts — fail-open for the WIDGET only;
 * the server still fails closed when armed) and `smsEnabled` null (→
 * phone-first, exactly today's behavior).
 */

import { useEffect, useState } from 'react';

export interface TurnstileStatus {
  enabled: boolean;
  siteKey: string | null;
}

export interface HealthSignals {
  turnstile: TurnstileStatus | null;
  /** null = unknown / older API / health unreachable — behave as today (phone first). */
  smsEnabled: boolean | null;
  /** true once the health fetch finished (ok or failed) — SSR-safe. */
  settled: boolean;
}

export function useHealthSignals(): HealthSignals {
  const [status, setStatus] = useState<HealthSignals>({
    turnstile: null,
    smsEnabled: null,
    settled: false,
  });

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // Offline guard (t_5b44559a): a background /health probe is not worth a
    // network write while offline — the login page blocks every send offline
    // anyway. Re-probe when connectivity returns so the signals still land
    // without a reload.
    const probe = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        // Offline guard (t_5b44559a): a background /health probe is not worth
        // a network write while offline. t_2b34eebe: the login must not hang
        // on the skeleton either — resolve UNDECIDED (smsEnabled null →
        // phone-first, today's behavior); the tab decision re-runs if the
        // connectivity-return probe answers sms:false.
        if (!cancelled) setStatus((prev) => ({ ...prev, settled: true }));
        return;
      }
      try {
        const base =
          process.env.NEXT_PUBLIC_API_URL ??
          `http://${window.location.hostname}:3001/api/v1`;
        // Raw fetch on purpose: no auth header, no 401 self-heal (api.ts
        // would bounce to /login), no Sentry breadcrumbs.
        const res = await fetch(`${base}/health`, {
          signal: controller.signal,
        });
        if (!res.ok) return;
        const data = (await res.json()) as {
          turnstile?: TurnstileStatus;
          sms?: { enabled?: boolean };
        };
        if (!cancelled) {
          setStatus({
            turnstile: data?.turnstile ?? null,
            smsEnabled:
              typeof data?.sms?.enabled === 'boolean' ? data.sms.enabled : null,
            settled: true,
          });
        }
      } catch {
        // health unreachable → leave smsEnabled null (phone-first) and
        // turnstile null (widget never mounts).
      } finally {
        if (!cancelled) setStatus((prev) => ({ ...prev, settled: true }));
      }
    };
    const onOnline = () => void probe();
    void probe();
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      controller.abort();
      window.removeEventListener('online', onOnline);
    };
  }, []);

  return status;
}

/**
 * Captcha-only view of the SAME health fetch — kept for consumers that do
 * not need the sms signal.
 */
export function useTurnstileEnabled(): TurnstileStatus | null {
  return useHealthSignals().turnstile;
}
