import { describe, it, expect, vi } from 'vitest';

// env.mjs parses process.env ONCE at import (zod singleton), so tests drive
// the value through a mocked module with a mutable holder instead.
const state = vi.hoisted(() => ({ host: 'https://eu.i.posthog.com' }));

vi.mock('@/env.mjs', () => ({
  env: {
    get NEXT_PUBLIC_POSTHOG_HOST() {
      return state.host;
    },
  },
}));

import { safePostHogHost, POSTHOG_FALLBACK_HOST } from '@/providers/ObservabilityProvider';

/**
 * Regression tests for the wrapped-paste guard (prod incident 2026-09-09):
 * a markdown-wrapped NEXT_PUBLIC_POSTHOG_HOST baked into the chunks made
 * posthog-js POST /flags to our own origin (404) instead of PostHog.
 * safePostHogHost must accept clean https origins and fall back on anything
 * malformed.
 *
 * t_21195f09 (owner P1, PDPL): the fallback is the EU ingest
 * (eu.i.posthog.com) — analytics must land on EU servers, never the US
 * `app.posthog.com` SDK default. The env default in env.mjs is EU too.
 */
describe('safePostHogHost', () => {
  it('accepts clean https hosts', () => {
    for (const host of [
      'https://eu.i.posthog.com',
      'https://eu-assets.i.posthog.com',
      'https://us.i.posthog.com',
      'https://us-assets.i.posthog.com',
    ]) {
      state.host = host;
      expect(safePostHogHost()).toBe(host);
    }
  });

  it('falls back on the markdown-wrapped paste shape', () => {
    state.host = '[https://us.i.posthog.com](https://us.i.posthog.com)';
    expect(safePostHogHost()).toBe('https://eu.i.posthog.com');
  });

  it('falls back on hosts with a path (proxy subtrees are not origins)', () => {
    state.host = 'https://example.com/ingest';
    expect(safePostHogHost()).toBe('https://eu.i.posthog.com');
  });

  it('falls back on http and garbage', () => {
    state.host = 'http://us.i.posthog.com';
    expect(safePostHogHost()).toBe('https://eu.i.posthog.com');

    state.host = 'not a url';
    expect(safePostHogHost()).toBe('https://eu.i.posthog.com');
  });

  it('the fallback constant IS the EU ingest (PDPL pin)', () => {
    expect(POSTHOG_FALLBACK_HOST).toBe('https://eu.i.posthog.com');
    expect(POSTHOG_FALLBACK_HOST).not.toContain('app.posthog.com');
    expect(POSTHOG_FALLBACK_HOST).not.toContain('us.i.posthog.com');
  });
});
