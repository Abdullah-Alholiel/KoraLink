// Sentry server init (Node.js runtime: SSR, Route Handlers, server components).
// t_21195f09: `release` from the SDK's build-time injection (SENTRY_RELEASE)
// so server-rendered errors map to the exact build; unset → omitted.
import * as Sentry from '@sentry/nextjs';

const dsn = process.env.NEXT_PUBLIC_SENTRY_DSN;

if (dsn) {
  const injectedRelease =
    (globalThis as { SENTRY_RELEASE?: { id?: string } }).SENTRY_RELEASE?.id;
  const envRelease = process.env.SENTRY_RELEASE;
  const release = injectedRelease ?? (envRelease ? envRelease : undefined);

  Sentry.init({
    dsn,
    tracesSampleRate: 0.1,
    ...(release ? { release } : {}),
  });
}
