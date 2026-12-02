'use client';

/**
 * t_5b44559a (admin prod login): reads the captcha block from GET /health.
 * Mirrors the player app's hook (apps/player-pwa/src/hooks/useTurnstileEnabled.ts)
 * — the health `turnstile` field is the SINGLE enablement signal: the login
 * widget mounts only when the API actually arms + keys Turnstile, so a
 * flag-off deployment downloads nothing and gates nothing.
 *
 * One deliberate difference from the player hook: the admin console talks to
 * a different API base (NEXT_PUBLIC_API_URL at the repo root, :3001 fallback
 * identical), and on failure it leaves `null` so the widget never mounts —
 * fail-open for the WIDGET only; the server still fails closed when armed.
 */

import { useEffect, useState } from 'react';

export interface TurnstileStatus {
  enabled: boolean;
  siteKey: string | null;
}

export function useTurnstileEnabled(): TurnstileStatus | null {
  const [status, setStatus] = useState<TurnstileStatus | null>(null);

  useEffect(() => {
    let cancelled = false;
    const controller = new AbortController();
    // Offline guard (t_5b44559a): a background /health probe is not worth a
    // network write while offline — the login page blocks every send offline
    // anyway. Re-probe when connectivity returns so the widget still appears
    // without a reload.
    const probe = async () => {
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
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
        const data = (await res.json()) as { turnstile?: TurnstileStatus };
        if (!cancelled && data?.turnstile) setStatus(data.turnstile);
      } catch {
        // health unreachable → leave null → widget never mounts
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
