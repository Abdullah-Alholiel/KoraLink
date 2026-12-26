// Sentry browser init — auto-loaded by @sentry/nextjs on the client.
// Env-gated: no-op (Sentry stays uninstrumented) when NEXT_PUBLIC_SENTRY_DSN is empty.
//
// t_21195f09 (owner P1 observability, PDPL): Session Replay records with
// maskAllText: true + blockAllMedia: true — names, phone numbers and chat
// text must NEVER reach Sentry as readable replay content. A guard spec
// (test/sentry-replay-privacy.test.ts) fails the build if either flag flips
// back to false. `release` is injected at build time by @sentry/nextjs
// (SENTRY_RELEASE global via the value-injection loader) when the build
// carries a git SHA / SENTRY_RELEASE env — the global below is what that
// loader defines; the explicit `release` line makes the same value win for
// bare local boots where only process.env.SENTRY_RELEASE is set.
import * as Sentry from '@sentry/nextjs';

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  const injectedRelease =
    (globalThis as { SENTRY_RELEASE?: { id?: string } }).SENTRY_RELEASE?.id;
  const envRelease = process.env.SENTRY_RELEASE;
  const release = injectedRelease ?? (envRelease ? envRelease : undefined);

  Sentry.init({
    dsn,
    environment: process.env.NEXT_PUBLIC_SENTRY_ENV ?? 'production',
    tracesSampleRate: 0.1,
    ...(release ? { release } : {}),
    replaysSessionSampleRate: 0.05,
    replaysOnErrorSampleRate: 1.0,
    integrations: [
      Sentry.replayIntegration({
        // PDPL: every input, every heading, every media element is masked or
        // blocked by default. Un-masked replay = player-typed PII shipped to
        // a third party — the exact failure the guard spec pins.
        maskAllText: true,
        blockAllMedia: true,
      }),
    ],
  });
}
