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

/** PR-Agent r3 (t_2b34eebe): mirrors the player hook's HEALTH_TIMEOUT_MS
 * (apps/player-pwa/src/hooks/useHealthSignals.ts, t_73b5b0dd claude r2) — the
 * login form WAITS for this signal, so a blackholed API (a proxy that accepts
 * but never responds) must not hold the channel-neutral skeleton forever.
 * 3.5s then abort into the catch path: smsEnabled stays null → phone-first,
 * exactly today's behavior. */
export const HEALTH_TIMEOUT_MS = 3500;

export function useHealthSignals(): HealthSignals {
  const [status, setStatus] = useState<HealthSignals>({
    turnstile: null,
    smsEnabled: null,
    settled: false,
  });

  useEffect(() => {
    let cancelled = false;
    // The abort controller is PER-PROBE: this hook re-probes on connectivity
    // return, so one shared controller's abort would permanently kill every
    // later probe. Only the probe IN FLIGHT is ever aborted (3.5s timeout or
    // unmount); `abortActive` is also the unmount cleanup.
    let activeController: AbortController | null = null;
    let activeTimeout: ReturnType<typeof setTimeout> | null = null;
    const abortActive = () => {
      if (activeTimeout !== null) clearTimeout(activeTimeout);
      activeController?.abort();
      activeController = null;
      activeTimeout = null;
    };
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
      // PR-Agent r3 (t_2b34eebe): bound the probe with the player hook's
      // budget (t_73b5b0dd claude r2) — the skeleton must never outlive a
      // dead API. Superseding probes abort the one in flight.
      abortActive();
      const controller = new AbortController();
      activeController = controller;
      const timeout = setTimeout(() => controller.abort(), HEALTH_TIMEOUT_MS);
      activeTimeout = timeout;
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
        if (!cancelled && activeController === controller) {
          // Apply only if this probe is STILL the active one — a superseded
          // probe's late answer (its 3.5s window elapsed, or a newer probe
          // superseded it) must never clobber the newer decision.
          setStatus({
            turnstile: data?.turnstile ?? null,
            smsEnabled:
              typeof data?.sms?.enabled === 'boolean' ? data.sms.enabled : null,
            settled: true,
          });
        }
      } catch {
        // health unreachable → leave smsEnabled null (phone-first) and
        // turnstile null (widget never mounts). A 3.5s TIMEOUT lands here
        // too (abort → reject) — same unknown-shape outcome, skeleton
        // resolved either way.
      } finally {
        // Guards keep a superseded probe's cleanup from killing the probe
        // that replaced it (only the still-active timer/controller match).
        if (activeTimeout === timeout) {
          clearTimeout(timeout);
          activeTimeout = null;
        }
        if (activeController === controller) activeController = null;
        if (!cancelled) setStatus((prev) => ({ ...prev, settled: true }));
      }
    };
    const onOnline = () => void probe();
    void probe();
    window.addEventListener('online', onOnline);
    return () => {
      cancelled = true;
      abortActive();
      window.removeEventListener('online', onOnline);
    };
  }, []);

  return status;
}
