// Sentry browser init — auto-loaded by @sentry/nextjs on the client.
// Env-gated: no-op when NEXT_PUBLIC_SENTRY_DSN is empty.
// Session replay is intentionally DISABLED — the admin console renders
// sensitive user data and must never be replayed.
//
// t_21195f09 (owner P1 observability): `release` comes from the SDK's build
// time injection (SENTRY_RELEASE env → value-injection loader global) so
// admin errors map to the exact build. Unset at build → option omits itself.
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
  });
}
