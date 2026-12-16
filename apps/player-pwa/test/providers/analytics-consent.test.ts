import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * t_21195f09 (owner P1 observability, PDPL): PostHog consent gate.
 *
 * Contract under test:
 * - initPostHog runs ONLY when the consent key reads 'granted' — with the
 *   key absent or 'denied' there is NO posthog import/init (and therefore
 *   no network traffic to posthog.com);
 * - an accept writes 'granted' to localStorage and dispatches the consent
 *   event (the provider re-gate trigger);
 * - a decline writes 'denied' and dispatches nothing;
 * - unconfigured analytics (no key) → nothing ever initializes.
 *
 * The storage seam (readAnalyticsConsent / writeAnalyticsConsent) and the
 * init gate both live in ObservabilityProvider; the ConsentBanner component
 * behavior is pinned in consent-banner.test.tsx.
 */

const state = vi.hoisted(() => ({
  key: 'phc_test_key',
  consent: null as string | null,
  posthogInit: vi.fn(),
}));

vi.mock('@/env.mjs', () => ({
  env: {
    get NEXT_PUBLIC_POSTHOG_KEY() {
      return state.key;
    },
    NEXT_PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com',
  },
}));

vi.mock('posthog-js', () => ({
  default: {
    init: state.posthogInit,
  },
}));

import {
  initPostHogForTest,
  readAnalyticsConsent,
  writeAnalyticsConsent,
  ANALYTICS_CONSENT_KEY,
  ANALYTICS_CONSENT_EVENT,
} from '@/providers/ObservabilityProvider';

describe('analytics consent gate (t_21195f09)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    state.key = 'phc_test_key';
    state.consent = null;
    state.posthogInit.mockClear();
  });

  it('localStorage seam round-trips granted/denied and rejects junk', () => {
    expect(readAnalyticsConsent()).toBeNull();
    writeAnalyticsConsent('granted');
    expect(window.localStorage.getItem(ANALYTICS_CONSENT_KEY)).toBe('granted');
    expect(readAnalyticsConsent()).toBe('granted');
    writeAnalyticsConsent('denied');
    expect(readAnalyticsConsent()).toBe('denied');
    window.localStorage.setItem(ANALYTICS_CONSENT_KEY, 'bogus');
    expect(readAnalyticsConsent()).toBeNull();
  });

  it('no consent key → initPostHog does NOT init (zero posthog.com traffic)', async () => {
    await initPostHogForTest();
    expect(state.posthogInit).not.toHaveBeenCalled();
  });

  it("consent 'denied' → initPostHog does NOT init", async () => {
    writeAnalyticsConsent('denied');
    await initPostHogForTest();
    expect(state.posthogInit).not.toHaveBeenCalled();
  });

  it("consent 'granted' → init runs against the EU host with opt-out double-guard", async () => {
    writeAnalyticsConsent('granted');
    await initPostHogForTest();
    expect(state.posthogInit).toHaveBeenCalledTimes(1);
    const [key, opts] = state.posthogInit.mock.calls[0];
    expect(key).toBe('phc_test_key');
    expect(opts.api_host).toBe('https://eu.i.posthog.com');
    expect(opts.opt_out_capturing_by_default).toBe(true);
    expect(opts.disable_session_recording).toBe(true);
  });

  it('analytics unconfigured (empty key) → init skipped even with granted consent', async () => {
    writeAnalyticsConsent('granted');
    state.key = '';
    await initPostHogForTest();
    expect(state.posthogInit).not.toHaveBeenCalled();
  });

  it('the consent event name is exported and stable (provider ↔ banner contract)', () => {
    expect(ANALYTICS_CONSENT_EVENT).toBe('koralink:analytics-consent');
  });
});
