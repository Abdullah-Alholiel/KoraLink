'use client';

/**
 * Observability providers for KoraLink PWA.
 *
 * - Sentry: error tracking. Initialized in `sentry.client.config.ts` (auto-loaded
 *   by @sentry/nextjs); the helpers below are thin, env-gated wrappers.
 * - PostHog: product analytics (page views, user actions). Initialized lazily here.
 *
 * Both are env-gated: when NEXT_PUBLIC_SENTRY_DSN / NEXT_PUBLIC_POSTHOG_KEY are
 * empty (the default), they gracefully no-op — no network calls, no crashes.
 */

import { useEffect, useState } from 'react';
import * as Sentry from '@sentry/nextjs';
import { env } from '@/env.mjs';

let posthogInstance: typeof import('posthog-js').default | null = null;
let posthogInitialized = false;
// PR-Agent r1 (t_21195f09): serialization latch — a StrictMode double-mount
// or a fast consentVersion bump must never run posthog.init twice (two
// in-flight dynamic imports race past any boolean checked before the await).
let initPromise: Promise<void> | null = null;

/**
 * A malformed NEXT_PUBLIC_POSTHOG_HOST (e.g. a markdown-wrapped paste like
 * "[https://us.i.posthog.com](…)" — shipped to prod 2026-09-09 and baked into
 * every chunk) makes posthog-js treat it as a RELATIVE path and POST analytics
 * to our own origin (404 noise, silent analytics loss). Validate the shape;
 * fall back to the SDK default on anything that isn't a clean https origin.
 *
 * t_21195f09 (owner P1 observability, PDPL): the fallback host is the EU
 * ingest (eu.i.posthog.com) — analytics data, when ever switched on, must
 * land on EU servers, never the US default. An explicitly configured host
 * still wins (tests may pin any clean https origin).
 */
const POSTHOG_FALLBACK_HOST = 'https://eu.i.posthog.com';

function safePostHogHost(): string {
  const raw = env.NEXT_PUBLIC_POSTHOG_HOST;
  try {
    const url = new URL(raw);
    if (url.protocol === 'https:' && (url.pathname === '/' || url.pathname === '')) {
      return url.origin;
    }
    return POSTHOG_FALLBACK_HOST;
  } catch {
    return POSTHOG_FALLBACK_HOST;
  }
}

/** Exported for tests (test/providers/safe-posthog-host.test.ts). */
export { safePostHogHost, POSTHOG_FALLBACK_HOST };

// ─── Analytics consent (t_21195f09, PDPL) ───────────────────────────────────
// The consent decision lives in localStorage under ONE key, written by the
// ConsentBanner component. 'granted' → posthog.init may run; anything else
// (absent / 'denied') → NO init, NO network traffic to posthog.com. The
// player must be able to say no before any analytics byte leaves the device.

export type AnalyticsConsent = 'granted' | 'denied';

export const ANALYTICS_CONSENT_KEY = 'koralink.analytics-consent.v1';

export function readAnalyticsConsent(): AnalyticsConsent | null {
  if (typeof window === 'undefined') return null;
  try {
    const raw = window.localStorage.getItem(ANALYTICS_CONSENT_KEY);
    return raw === 'granted' || raw === 'denied' ? raw : null;
  } catch {
    // Private-mode Safari etc. — no storage = no consent = no analytics.
    return null;
  }
}

export function writeAnalyticsConsent(value: AnalyticsConsent): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, value);
  } catch {
    // ignore — the banner stays undismissed, which is the safe default.
  }
}

async function initPostHog() {
  const key = env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key || typeof window === 'undefined') return;
  // t_21195f09 (PDPL consent gate): analytics initializes ONLY after the
  // player accepted. Absent or 'denied' consent = zero posthog.com traffic.
  if (readAnalyticsConsent() !== 'granted') return;
  // PR-Agent r1: init is serialized AND idempotent — the in-flight promise
  // is reused across StrictMode double-mounts / consentVersion bumps, so
  // posthog.init runs exactly once per page load.
  if (initPromise) return initPromise;

  initPromise = (async () => {
    try {
      const { default: posthog } = await import('posthog-js');
      posthogInstance = posthog;
      posthog.init(key, {
        api_host: safePostHogHost(),
        // posthog-js opt-out double-guard: even if some future call path
        // initializes before consent, the SDK itself refuses to capture.
        opt_out_capturing_by_default: true,
        loaded: (instance) => {
          posthogInitialized = true;
          // Consent was checked before init, so persistence is safe to enable.
          instance.opt_in_capturing();
        },
        autocapture: false,
        disable_session_recording: true,
      });
      posthogInitialized = true;
    } catch {
      // Graceful fallback if PostHog bundle fails to load
      initPromise = null; // allow a later consent bump to retry
    }
  })();
  return initPromise;
}

/**
 * Initializes PostHog on mount via dynamic import when env vars are present
 * AND the player has granted analytics consent. Wrap the app with this
 * provider in the root layout. `consentChanged` (fired by ConsentBanner on
 * an accept) re-runs the gate — the provider re-renders with a consent
 * version counter so an accepted banner initializes PostHog without a reload.
 */
export function ObservabilityProvider({ children }: { children: React.ReactNode }) {
  const [consentVersion, setConsentVersion] = useState(0);

  useEffect(() => {
    const onChange = () => setConsentVersion((v) => v + 1);
    window.addEventListener(ANALYTICS_CONSENT_EVENT, onChange);
    return () => window.removeEventListener(ANALYTICS_CONSENT_EVENT, onChange);
  }, []);

  useEffect(() => {
    initPostHog();
    // consentVersion is the re-gate trigger; initPostHog is idempotent
    // (posthogInitialized guards double init).
  }, [consentVersion]);

  return <>{children}</>;
}

/** Fired by ConsentBanner after the player accepts (so init can run). */
export const ANALYTICS_CONSENT_EVENT = 'koralink:analytics-consent';

/**
 * Test seam: the exact function the mount effect runs (same gate, same init).
 * The module-level `posthogInitialized` latch is reset so suites start clean.
 */
export function initPostHogForTest(): Promise<void> {
  posthogInitialized = false;
  posthogInstance = null;
  initPromise = null;
  return initPostHog();
}

// ─── Public API (safe to call even when uninitialised) ───

/**
 * Capture an error with Sentry context.
 * Safe to call anywhere — no-ops when Sentry is not configured.
 */
export function captureError(error: Error | unknown, context?: Record<string, unknown>) {
  if (!env.NEXT_PUBLIC_SENTRY_DSN) return;
  try {
    if (context) {
      Sentry.captureException(error, { extra: context });
    } else {
      Sentry.captureException(error);
    }
  } catch {
    // never throw from an error reporter
  }
}

/**
 * Add a Sentry breadcrumb for debugging error trails.
 */
export function addBreadcrumb(
  message: string,
  category: string,
  level: 'info' | 'warning' | 'error' = 'info',
  data?: Record<string, unknown>,
) {
  if (!env.NEXT_PUBLIC_SENTRY_DSN) return;
  try {
    Sentry.addBreadcrumb({ message, category, level, data });
  } catch {
    // ignore
  }
}

/**
 * Track a product analytics event with PostHog.
 * Event naming: snake_case, domain-prefixed (per AGENTS.md §4.3).
 * Safe to call anywhere — no-ops when PostHog is not configured.
 */
export function trackEvent(event: string, properties?: Record<string, unknown>) {
  if (!env.NEXT_PUBLIC_POSTHOG_KEY || !posthogInitialized || !posthogInstance) return;
  posthogInstance.capture(event, properties);
}

/**
 * Identify a user in Sentry + PostHog for session correlation.
 */
export function identifyUser(userId: string, traits?: Record<string, unknown>) {
  if (env.NEXT_PUBLIC_SENTRY_DSN) {
    try {
      Sentry.setUser({ id: userId, ...traits });
    } catch {
      // ignore
    }
  }
  if (env.NEXT_PUBLIC_POSTHOG_KEY && posthogInitialized && posthogInstance) {
    posthogInstance.identify(userId, traits);
  }
}

/**
 * Clear user context on logout.
 */
export function clearUser() {
  if (env.NEXT_PUBLIC_SENTRY_DSN) {
    try {
      Sentry.setUser(null);
    } catch {
      // ignore
    }
  }
  if (env.NEXT_PUBLIC_POSTHOG_KEY && posthogInitialized && posthogInstance) {
    posthogInstance.reset();
  }
}
