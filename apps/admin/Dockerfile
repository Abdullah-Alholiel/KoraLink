# ── Stage 1: Dependencies ────────────────────────────────────────────────────
FROM node:22-alpine AS deps
WORKDIR /app

COPY package.json package-lock.json* ./
# --ignore-scripts: no git hooks path inside the image (husky prepare guard).
RUN npm ci --ignore-scripts

# ── Stage 2: Builder ─────────────────────────────────────────────────────────
FROM node:22-alpine AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

# Admin ships no public/ directory today (static assets are bundled into
# .next/standalone by sync-standalone.mjs, which tolerates a missing public/).
# The runner stage still COPYs public/ — create an empty one so the COPY can
# never break the image build (run #32 Reviewer B P1: "COPY not found").
RUN mkdir -p public

# NEXT_PUBLIC_* values are baked into the client bundle at build time.
# Card 3 (cutover brief 2026-11-16): declare every NEXT_PUBLIC_* the app
# READS — an undeclared one is silently absent from the bundle even when
# passed as a build arg. Readers: src/lib/api.ts, src/lib/use-live-data.ts,
# src/lib/ops-realtime.ts, src/components/VenueFormDrawer.tsx,
# src/providers/ObservabilityProvider.tsx, sentry.client.config.ts,
# src/app/login/page.tsx (NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR — Card 3,
# post-cutover brief 2026-11-29: Coolify sets it true for prod; the missing
# ARG is why the release/v2 image still rendered "Sign in (dev)").
ARG NEXT_PUBLIC_API_URL
ARG NEXT_PUBLIC_POSTHOG_KEY
ARG NEXT_PUBLIC_POSTHOG_HOST
ARG NEXT_PUBLIC_SENTRY_DSN
ARG NEXT_PUBLIC_SENTRY_ENV
ARG NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR
# t_21195f09 (owner P1 observability): Sentry release baked into the bundle —
# Docker contexts carry NO .git, so the SDK's git fallback finds nothing and
# every admin error lands on one un-versioned release. The SDK reads
# process.env.SENTRY_RELEASE at build time (value-injection loader) and the
# client config applies it. Unset → nothing injected (option omits itself).
ARG SENTRY_RELEASE
# Build identity (D-20261211-01, run #267; t_c5024f74 2026-12-17) — accepted
# for parity with the player-pwa image (CI passes --build-arg GIT_SHA to all
# three; the admin console currently exposes it nowhere — no §8-equivalent
# probe needed yet). Coolify needs NO hand-set variable: Docker resolves a
# later ARG from an earlier ARG on the SAME stage, so GIT_SHA falls through
# to SOURCE_COMMIT — the commit Coolify itself provides when the app's
# "Source commit availability" is set to "Available during build" (verified
# in coollabsio/coolify ApplicationDeploymentJob::generate_env_variables —
# include_source_commit_in_build puts SOURCE_COMMIT on the --build-arg list;
# v4.0.0-beta.450+, this VPS runs .462).
# ARG only (no ENV): builder-stage ENV does not reach the runner stage, and
# nothing here reads it (Reviewer A run #267 minor).
ARG SOURCE_COMMIT
ARG GIT_SHA=$SOURCE_COMMIT
ENV NEXT_PUBLIC_API_URL=$NEXT_PUBLIC_API_URL \
    NEXT_PUBLIC_POSTHOG_KEY=$NEXT_PUBLIC_POSTHOG_KEY \
    NEXT_PUBLIC_POSTHOG_HOST=$NEXT_PUBLIC_POSTHOG_HOST \
    NEXT_PUBLIC_SENTRY_DSN=$NEXT_PUBLIC_SENTRY_DSN \
    NEXT_PUBLIC_SENTRY_ENV=$NEXT_PUBLIC_SENTRY_ENV \
    NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=$NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR \
    SENTRY_RELEASE=$SENTRY_RELEASE \
    NEXT_TELEMETRY_DISABLED=1

# KORALINK_NO_RESTART: the postbuild hook (sync-standalone.mjs) restarts the
# systemd service on the VPS; inside Docker there is no systemd unit.
RUN KORALINK_NO_RESTART=1 npm run build

# outputFileTracingRoot (next.config.mjs) pins the workspace root to
# next.config.mjs's grandparent — inside this per-app image that resolves to
# "/". The standalone server therefore lands NESTED at
# .next/standalone/app/server.js, with the traced node_modules hoisted at
# .next/standalone/node_modules. Guard the layout: fail the BUILD loudly if
# it ever moves, instead of shipping a runner whose `node server.js` cannot
# find the entrypoint (the Coolify cutover bug this file fixes).
RUN test -f .next/standalone/app/server.js || \
    { echo "FATAL: expected nested .next/standalone/app/server.js (outputFileTracingRoot=/ layout)"; \
      ls -R .next/standalone 2>/dev/null | head -40; exit 1; }

# The postbuild sync script copies public/static into the NESTED
# .next/standalone/apps/admin path (the monorepo layout). In this per-app
# build the standalone app dir is "app" (singular), so that copy is junk —
# remove it before the runner stage copies the tree into the image.
RUN rm -rf .next/standalone/apps

# Bake build identity (t_c5024f74, 2026-12-17): the ARGs above resolved
# GIT_SHA from SOURCE_COMMIT (Coolify's commit) — mirror the player-pwa image
# and persist it to public/build-id.txt so the running admin can serve it and
# future probes can pin the admin build the same way release-verify §8 pins
# the PWA. AFTER the expensive build step (per-commit value would bust every
# layer below). The runner stage COPYs public to ./app/public (WORKDIR /app),
# so the file serves at /build-id.txt next to the nested server.js.
RUN mkdir -p public && printf '%s' "$GIT_SHA" > public/build-id.txt

# ── Stage 3: Runner ──────────────────────────────────────────────────────────
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

RUN addgroup --system --gid 1001 nodejs && \
    adduser --system --uid 1001 nextjs

# Copy the FULL traced standalone tree: the hoisted node_modules plus the
# nested app dir. Static assets and public/ must sit next to the NESTED
# server.js (/app/app), NOT next to WORKDIR (/app) — the standalone server
# serves both relative to its own directory.
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/public ./app/public
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./app/.next/static

USER nextjs
EXPOSE 3000
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"

# Serve from the nested app dir (see the outputFileTracingRoot note above).
WORKDIR /app/app
CMD ["node", "server.js"]
