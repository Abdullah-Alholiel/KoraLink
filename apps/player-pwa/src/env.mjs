import { createEnv } from '@t3-oss/env-nextjs';
import { z } from 'zod';

export const env = createEnv({
  client: {
    NEXT_PUBLIC_API_URL: z.string().url().default('http://localhost:3001/api/v1'),
    NEXT_PUBLIC_MAPBOX_TOKEN: z.string().min(1).default('pk_placeholder'),
    NEXT_PUBLIC_MOYASAR_KEY: z.string().min(1).default('pk_placeholder'),
    NEXT_PUBLIC_APP_URL: z.string().url().default('https://app.koralink.sa'),
    // Observability — graceful no-op when DSNs are empty
    NEXT_PUBLIC_SENTRY_DSN: z.string().default(''),
    NEXT_PUBLIC_POSTHOG_KEY: z.string().default(''),
    // t_21195f09 (owner P1, PDPL): default host is the EU ingest — analytics
    // must land on EU servers when ever switched on. Prod env may still pin
    // us.i.posthog.com explicitly (the owner flips it alongside the EU
    // project key at the same sitting); the CODE default is EU.
    NEXT_PUBLIC_POSTHOG_HOST: z.string().default('https://eu.i.posthog.com'),
    // P1-66 (run #135): public VAPID key for web push — empty = push not
    // configured (the hook reports 'not-configured' instead of subscribing).
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: z.string().default(''),
  },
  runtimeEnv: {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    NEXT_PUBLIC_MAPBOX_TOKEN: process.env.NEXT_PUBLIC_MAPBOX_TOKEN,
    NEXT_PUBLIC_MOYASAR_KEY: process.env.NEXT_PUBLIC_MOYASAR_KEY,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    NEXT_PUBLIC_SENTRY_DSN: process.env.NEXT_PUBLIC_SENTRY_DSN,
    NEXT_PUBLIC_POSTHOG_KEY: process.env.NEXT_PUBLIC_POSTHOG_KEY,
    NEXT_PUBLIC_POSTHOG_HOST: process.env.NEXT_PUBLIC_POSTHOG_HOST,
    NEXT_PUBLIC_VAPID_PUBLIC_KEY: process.env.NEXT_PUBLIC_VAPID_PUBLIC_KEY,
  },
  // Docker builds: `ENV X=$ARG` with an unset ARG bakes an EMPTY STRING, not
  // an unset var (cutover brief Card 3, 2026-11-16). Empty strings then fail
  // the .min(1)/.url() schemas with "Invalid environment variables" and kill
  // the build. Treat "" as unset so the zod defaults above apply instead.
  emptyStringAsUndefined: true,
});
