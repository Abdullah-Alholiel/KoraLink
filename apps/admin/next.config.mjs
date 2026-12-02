// @ts-check
import path from 'node:path';
import { withSentryConfig } from '@sentry/nextjs';

/** @type {import('next').NextConfig} */
const nextConfig = {
  output: 'standalone',
  // Pin the workspace root explicitly: npm workspaces + a worktree checkout
  // (node_modules symlinked from the main tree) otherwise lets Next's
  // multi-lockfile inference pick the wrong root mid-build and webpack fails
  // resolving next/dist/pages internals. In the main tree this equals the
  // inferred value (no behaviour change); in worktrees it pins semantics.
  outputFileTracingRoot: path.join(import.meta.dirname, '..', '..'),
  serverExternalPackages: [
    '@sentry/nextjs',
    '@sentry/node',
    '@sentry/core',
    '@opentelemetry/api',
    '@opentelemetry/core',
    '@opentelemetry/resources',
    '@opentelemetry/sdk-trace-base',
    '@opentelemetry/instrumentation',
  ],

  async headers() {
    const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001/api/v1';
    let apiOrigin = 'http://localhost:3001';
    try {
      apiOrigin = new URL(apiUrl).origin;
    } catch {
      // keep the localhost fallback
    }
    // P2-418 (run #241): the doop design-sync canvas origin (:9460) is a
    // DEV-ONLY tool surface — a production console must never whitelist it in
    // script-src/connect-src. FAIL-CLOSED gate (PR-Agent r1 MINOR, run #241):
    // the origin appears ONLY when the phase positively identifies a dev
    // server (`next dev` sets NEXT_PHASE=phase-development-server); a prod
    // build via `next build` (phase-production-build), a scrubbed-env build
    // path, or any other pipeline gets the STRICT CSP by default. Runtime
    // NODE_ENV is not used at all — containers here may carry
    // NODE_ENV=development from env copies; the build-time phase is the
    // truthful signal for what got baked into the headers.
    const isDevBuild = process.env.NEXT_PHASE === 'phase-development-server';
    // CSP scheme matching has NO generic http→ws rule (only https→wss), so an
    // http API origin must list its ws:// form explicitly or Chrome silently
    // blocks the /lobby ops socket (t_8cdabf05 E2E: raw ws from the page was
    // refused while https deployments worked by the https→wss special case).
    const apiWsOrigin = apiOrigin.replace(/^http/, 'ws');
    const designSyncOrigin = 'https://aa.tail2948f9.ts.net:9460';
    const connectSrc = [
      "'self'",
      'https://*.ingest.sentry.io',
      'https://*.ingest.de.sentry.io',
      'https://app.posthog.com',
      'https://*.posthog.com',
      apiOrigin,
      apiWsOrigin,
      // t_5b44559a: Turnstile token fetch + siteverify round-trip from the
      // widget (login human check — armed per /health; the player app
      // allows the same origin for the identical widget).
      'https://challenges.cloudflare.com',
      // doop design-sync: POSTs DOM captures to the internal design canvas
      // (dev builds only — see P2-418 above).
      ...(isDevBuild ? [designSyncOrigin] : []),
    ].join(' ');

    return [
      {
        source: '/(.*)',
        headers: [
          { key: 'X-Frame-Options', value: 'DENY' },
          { key: 'X-Content-Type-Options', value: 'nosniff' },
          { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
          {
            key: 'Content-Security-Policy',
            value: [
              "default-src 'self'",
              // P2-418: design-sync origin is dev-build-only (see headers()
              // above). KNOWN REMAINDER (documented rider, needs a real-browser
              // CSP-violation pass before dropping — posthog-js/recharts sit in
              // the bundle and may rely on eval variants): 'unsafe-eval' +
              // 'unsafe-inline' stay for now; tracked as the P2-418b rider on
              // the P2-371 Playwright harness.
              isDevBuild
                ? `script-src 'self' 'unsafe-inline' 'unsafe-eval' ${designSyncOrigin} https://challenges.cloudflare.com`
                : "script-src 'self' 'unsafe-inline' 'unsafe-eval' https://challenges.cloudflare.com",
              // The root layout loads Tajawal from Google Fonts (ar locale);
              // without these the stylesheet + font files are CSP-blocked.
              "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
              "font-src 'self' data: https://fonts.gstatic.com",
              "img-src 'self' data: blob:",
              `connect-src ${connectSrc}`,
              // t_5b44559a: Turnstile renders its challenge inside a
              // cross-origin iframe on challenges.cloudflare.com — frame-src
              // was 'none'; the widget is the only sanctioned embed (same
              // allowance the player app ships).
              "frame-src https://challenges.cloudflare.com",
              "object-src 'none'",
              "base-uri 'self'",
              "form-action 'self'",
            ].join('; '),
          },
        ],
      },
    ];
  },
};

// Sentry must be the outermost wrapper so its webpack instrumentation covers
// server components, Route Handlers, and edge. Source-map upload is opt-in,
// gated on the complete SENTRY_AUTH_TOKEN + SENTRY_ORG + SENTRY_PROJECT trio.
export default withSentryConfig(nextConfig, {
  org: process.env.SENTRY_ORG,
  project: process.env.SENTRY_PROJECT,
  silent: true,
  sourcemaps: {
    disable: !(
      process.env.SENTRY_AUTH_TOKEN &&
      process.env.SENTRY_ORG &&
      process.env.SENTRY_PROJECT
    ),
  },
});
