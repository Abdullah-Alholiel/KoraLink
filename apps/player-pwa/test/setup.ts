import '@testing-library/jest-dom';

// jsdom doesn't implement scrollIntoView — mock it so components that auto-scroll
// (ChatSheet, etc.) don't crash in tests.
if (typeof Element !== 'undefined' && !Element.prototype.scrollIntoView) {
  Element.prototype.scrollIntoView = () => {};
}

// jsdom doesn't implement URL.canParse (used by socket.io-client in some versions)
if (typeof URL !== 'undefined' && !URL.canParse) {
  URL.canParse = (url: string) => {
    try {
      new URL(url);
      return true;
    } catch {
      return false;
    }
  };
}

// jsdom doesn't implement matchMedia — PromoBillboard's prefers-reduced-motion
// check (and any future hook) needs it. Default: no reduced motion.
if (typeof window !== 'undefined' && !window.matchMedia) {
  window.matchMedia = ((query: string) =>
    ({
      matches: false,
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }) as MediaQueryList) as unknown as typeof window.matchMedia;
}

// jsdom doesn't implement IntersectionObserver — the Play page's sticky
// sentinel (pinned search/calendar header) observes one on mount.
if (typeof IntersectionObserver === 'undefined') {
  class FakeIntersectionObserver implements IntersectionObserver {
    readonly root: Element | Document | null = null;
    readonly rootMargin: string = '';
    readonly thresholds: ReadonlyArray<number> = [];
    observe(): void {}
    unobserve(): void {}
    disconnect(): void {}
    takeRecords(): IntersectionObserverEntry[] {
      return [];
    }
  }
  (globalThis as unknown as Record<string, unknown>).IntersectionObserver =
    FakeIntersectionObserver;
}

// t_73b5b0dd: the login page waits for GET /api/v1/health before picking its
// channel (a channel-neutral skeleton until then — the no-SMS default must not
// flash). Suites that don't drive the health signal get a NEUTRAL default:
// sms.enabled true + turnstile off — mirroring today's phone-first behavior.
// A suite testing the no-SMS default stubs its own 200 with sms.enabled:false
// via vi.stubGlobal('fetch', …), which cleanly overrides this per test.
// Deliberately NOT vi.stubGlobal: suites that mock fetch themselves must win
// without needing an unstub call, and unstubbed suites keep a sane default.
if (typeof globalThis.fetch === 'function') {
  const defaultHealthFetch = (async (input: RequestInfo | URL) => {
    const url =
      typeof input === 'string'
        ? input
        : input instanceof URL
          ? input.href
          : input.url;
    if (url.includes('/health')) {
      return new Response(
        JSON.stringify({
          status: 'ok',
          turnstile: { enabled: false, siteKey: null },
          sms: { enabled: true },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );
    }
    // No network in jsdom — every non-health endpoint must be stubbed by the
    // suite that expects it. Same net effect as the old ECONNREFUSED reject,
    // just synchronous and load-free.
    throw new Error(
      `test-setup default fetch: no network in jsdom — stub ${url} in this suite`,
    );
  }) as typeof fetch;
  (defaultHealthFetch as unknown as { isHealthDefault: true }).isHealthDefault =
    true;
  globalThis.fetch = defaultHealthFetch;
}
