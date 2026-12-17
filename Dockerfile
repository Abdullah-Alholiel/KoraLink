# ── Stage 1: Build (monorepo root context) ──────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Copy workspace root manifests and API workspace manifests
COPY package*.json turbo.json ./
COPY apps/api/package*.json apps/api/

RUN npm ci --ignore-scripts

# Copy API source + tsconfig
COPY apps/api apps/api

WORKDIR /app/apps/api
RUN npm run build

# ── Stage 2: Production runtime ─────────────────────────────────────────────
FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production

# Root workspace + API workspace manifests for npm ci
COPY --from=builder /app/package*.json ./
COPY --from=builder /app/apps/api/package*.json ./apps/api/

RUN npm ci --omit=dev --ignore-scripts

# Copy compiled output
COPY --from=builder /app/apps/api/dist ./apps/api/dist

# Build identity (t_c5024f74, 2026-12-17): this is the Dockerfile Coolify
# actually builds the API from (CI's docker-builds job built only
# apps/api/Dockerfile — t_c5024f74 adds it there too). Bake the commit so the
# image carries its identity even where no runtime commit env exists.
# Resolution order matches apps/api/Dockerfile and
# common/utils/build-identity.ts: RENDER_GIT_COMMIT (Render injects it) >
# SOURCE_COMMIT (Coolify — set "Source commit availability = Available during
# build"; verified in ApplicationDeploymentJob::generate_env_variables,
# v4.0.0-beta.450+, this VPS runs .462) > GIT_SHA (CI passes it on the root
# context after t_c5024f74; hand-set Coolify variables no longer needed).
# Declared AFTER the dist COPY for the per-commit cache reason from
# apps/api/Dockerfile (a changing ENV invalidates every layer after it).
# Runtime note: main.ts' resolveBuildCommit() still wins for /health and the
# Sentry release — Coolify always provides SOURCE_COMMIT at RUNTIME — this ENV
# only covers images run without platform commit env (bare docker run).
ARG SOURCE_COMMIT
ARG GIT_SHA=$SOURCE_COMMIT
ENV GIT_SHA=$GIT_SHA

RUN addgroup --system --gid 1001 nodejs \
  && adduser --system --uid 1001 nestjs \
  && chown -R nestjs:nodejs /app

USER nestjs

EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -qO- http://localhost:3001/api/v1/health || exit 1

# Compiled entry is dist/src/main.js — drizzle.config.ts widens tsc's rootDir
# to the package root, so the src/ segment is preserved in the output tree.
WORKDIR /app/apps/api
CMD ["node", "dist/src/main"]
