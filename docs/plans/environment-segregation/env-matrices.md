# Env Matrices — source of truth (environment-segregation)

Status after every Gate-4 slice MUST be re-verifiable against this file. Secrets are never
written here — only key names and non-secret values. `…` = existing secret, unchanged.

## 🟡 STAGING (VPS quartet — branch `staging`, dummy data, dev-login ON)

| Var | VPS API (`koralink-api.service`) | VPS PWA (build) | VPS Admin (build) |
|---|---|---|---|
| Branch | `staging` | `staging` | `staging` |
| `NODE_ENV` | `staging` | build-forced `production` by `next build` | build-forced `production` |
| `PORT` | `3001` | `3000` | `3002` |
| `DATABASE_URL` | VPS PG docker `koralink-postgres` (`127.0.0.1:5432/koralink`, value in `.env`; the old `koralink_dev` name never existed on this box) | — | — |
| `DEV_LOGIN_ENABLED` | `true` | — | — |
| `PLAYER_URL` | `http://localhost:3000, http://100.93.99.24:3000, https://aa.tail2948f9.ts.net:9450, https://aa.tail2948f9.ts.net:10000` — **Vercel origins REMOVED** | — | — |
| `ADMIN_URL` | `http://localhost:3002,http://100.93.99.24:3002,https://aa.tail2948f9.ts.net:9451` | — | — |
| CORS effect | allows ONLY staging origins | — | — |
| `NEXT_PUBLIC_API_URL` | — | `https://aa.tail2948f9.ts.net:8443/api/v1` (unchanged) | `https://aa.tail2948f9.ts.net:8443/api/v1` (unchanged) |
| `NEXT_PUBLIC_APP_URL` | — | `https://aa.tail2948f9.ts.net:9450` (unchanged) | own origin (unchanged) |
| `NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR` | — | **unset** (bar visible) | **unset** |
| `NEXT_PUBLIC_SENTRY_ENV` | — | `staging` | `staging` |
| Sentry `environment` | via `NODE_ENV=staging` (existing init) | `NEXT_PUBLIC_SENTRY_ENV` | `NEXT_PUBLIC_SENTRY_ENV` |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | empty today (push off BY DESIGN on staging; when set → see the production-table Build-Variable note) | empty | — |
| `UNIFONIC_APP_SID` | empty (graceful: OTP logged to journalctl) | — | — |
| `TURNSTILE_ENABLED` | `true` (armed 2026-12-02, t_5b44559a browser proof) | — | — |
| `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` | official Cloudflare TEST pair: visible always-pass sitekey `1x00000000000000000000AA` + always-pass secret `1x0000000000000000000000000000000AA` (staging `NODE_ENV=staging` → the prod boot-guard that rejects dummy secrets does NOT apply; the widget shows the "for testing only" banner). **Prod must NEVER receive the test secret** — `assertEnvFlags`/turnstile boot-guard throws under `NODE_ENV=production`. Revert = remove the 3 `TURNSTILE_*` lines from `apps/api/.env` + restart (widget unmounts; page falls back to token-less sends) | — | — |
| Staging admin fixture | DB row `813f7bd8-…` (seed admin `+96650000000**`) — `email=factory-admin@example.com` (reserved address; replaced the real gmail run-161 had seeded, 2026-12-02), role `Admin`, `email_verified_at` set | — | — |
| `UNIFONIC_SENDER_ID` | empty until Abdullah provides | — | — |
| `SSL_MODE`, `WS_REDIS_ADAPTER`, `REDIS_*`, `SENTRY_DSN` | unchanged current values | `NEXT_PUBLIC_SENTRY_DSN` unchanged | unchanged |
| `CACHE_STORE` (t_00531d86) | **unset** (derives redis from `NODE_ENV=staging`) — redis = dedicated container **`koralink-staging-redis`** (redis:7-alpine, `127.0.0.1:6380`, host-loopback bind only; REDIS_PASSWORD in `.env`; own container since 2026-12-17, NOT Coolify's redis — standing rule: no `coolify*` container may ever be an app dependency or be queried by a factory run). Set `CACHE_STORE=memory` ONLY to deliberately downgrade | unset (dev defaults memory) | — |
| Served tree (t_23169400) | — | **NOT the work tree**: `~/koralink-deploy/player-pwa/current` → `releases/<build-id>-<sha>` (the unit's `WorkingDirectory`); the work tree's `.next/` is only the BUILD output — a build can no longer wipe the served chunks | **NOT the work tree**: `~/koralink-deploy/admin/current` → `releases/<build-id>-<sha>` |

## 🔴 PRODUCTION (Coolify on the VPS since 2026-11-16 — branch `main`, tag `release/v<N>`)

Current truth (release/v4 live since 2026-12-16; re-verified by t_87370e45 on 2026-12-17):

| Var | Coolify API (`koralink-api`) | Coolify PWA (`koralink-pwa`) | Coolify Admin (`koralink-admin`) |
|---|---|---|---|
| Branch / deploy | `main` @ tag `release/v4` = `f04392b3` — deploys are EXPLICIT (Coolify auto-deploy OFF; nothing deploys from a push) | same | same |
| `DATABASE_URL` | VPS `koralink-prod-pg` (container `pueuhjtpfzarvotzbpqtude4`, Coolify network only) | — | — |
| `REDIS_HOST` / `REDIS_PORT` / `REDIS_PASSWORD` / `CACHE_STORE` | dedicated **`koralink-prod-redis`** (valkey 9, uuid `muwqey9hefnddblj9wnsx4te`, private Coolify network, no host port), `CACHE_STORE=redis` — boot log `OTP store backed by 'redis' cache store.` Prod and staging each own a dedicated redis; `coolify-redis` is platform-internal only | — | — |
| `DEV_LOGIN_ENABLED` | `false` (dev-login answers **403** — re-probed live 2026-12-17) | — | — |
| `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` | set (push live server-side; phone subscribe test still open, NEW-8) | `NEXT_PUBLIC_VAPID_PUBLIC_KEY` set as a **Build Variable** (baked at build; release-verify §7 chunk-grep passes with the key prefix) | — |
| `NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR` | — | `true` (baked) | `true` (baked) |
| Turnstile | real Cloudflare production keys (dummy-secret boot-guard applies; real sitekey served by `/health`) | — | — |
| `GIT_SHA` | — | **DONE 2026-12-30 (release/v5): nothing to set per release.** The PWA/admin Dockerfile fallback `ARG SOURCE_COMMIT → ARG GIT_SHA=$SOURCE_COMMIT` bakes the identity; "Source commit availability" = **Available during build** was flipped ON and the hand-set variables DELETED on both apps — prod `/build-id.txt` equals the main commit, release/v5 verified ALL GREEN with no hand step (CI Release-Verify still greps `public/build-id.txt` against the SHA) | same as PWA (flipped + hand-set variable deleted 2026-12-30) |

**Legacy platform matrix (Render + Vercel + Neon) below — kept as the documented fallback until A8 retirement. Render/Vercel skip `main` and are NOT production; their rows are historical:**

| Var | Render API (`srv-dadabif10e5c73e207bg`) | Vercel PWA (`kora-link-player-pwa`) | Vercel Admin (`kora-link-admin`) |
|---|---|---|---|
| Branch | `main` | `main` | `main` |
| `NODE_ENV` | `production` (set explicitly — make the implicit default a contract) | build-forced | build-forced |
| `DATABASE_URL` | Neon (`ep-snowy-river…neon.tech`, unchanged) | — | — |
| `DEV_LOGIN_ENABLED` | `true` today → **`false` at OTP wiring** (01-product Q4, risk F3 documented) | — | — |
| `PLAYER_URL` | `https://kora-link-player-pwa.vercel.app` (**ONLY**) | — | — |
| `ADMIN_URL` | `https://kora-link-admin.vercel.app` (**ONLY**) | — | — |
| CORS effect | allows ONLY Vercel prod origins | — | — |
| `NEXT_PUBLIC_API_URL` | — | `https://koralink-api.onrender.com/api/v1` | `https://koralink-api.onrender.com/api/v1` |
| `NEXT_PUBLIC_APP_URL` | — | `https://kora-link-player-pwa.vercel.app` | `https://kora-link-admin.vercel.app` |
| `NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR` | — | `true` (REQUIRED — tree-shakes bar, Strix P0-7) | `true` (REQUIRED for admin too since Card 3, 2026-11-29: gates the login page's "Sign in (dev)" button at build time; the earlier "harmless" note was wrong — the button shipped in release/v2 because admin's Dockerfile lacked the ARG and the page never read the flag) |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY` | — | when B4 lands, set as a Coolify **Build Variable on the PWA app** (NOT runtime-only): player-pwa/Dockerfile bakes it into the client chunks at build; a runtime-only variable deploys with push silently off — `usePushNotifications.ts` stays "not-configured" and no HTTP probe notices (D-20261209-01, same build-time trap class as DEV_LOGIN_BAR). Post-deploy proof: `scripts/release-verify.sh … <SHA> <key-prefix>` — §7 greps the served chunks for the prefix; absent = FAIL, omit the arg to skip | — |
| `NEXT_PUBLIC_SENTRY_ENV` | — | `production` | `production` |
| Sentry `environment` | via `NODE_ENV=production` | `NEXT_PUBLIC_SENTRY_ENV` | `NEXT_PUBLIC_SENTRY_ENV` |
| `UNIFONIC_APP_SID` | empty until Abdullah provides → then via Render env-var API, then flip `DEV_LOGIN_ENABLED=false` | — | — |
| `UNIFONIC_SENDER_ID` | `KoraLink` (exists in `.deploy-tokens` as `KL_API_UNIFONIC_SENDER_ID`, MISSING on Render — add) | — | — |
| `SENTRY_DSN` / `NEXT_PUBLIC_SENTRY_DSN` | `…` | `…` | `…` |
| `WALLET_TOPUP_ENABLED`, `SSL_MODE` | current Render values | — | — |

## Copy-paste — staging VPS `apps/api/.env` deltas

```bash
NODE_ENV=staging
PLAYER_URL=http://localhost:3000,http://100.93.99.24:3000,https://aa.tail2948f9.ts.net:9450,https://aa.tail2948f9.ts.net:10000
ADMIN_URL=http://localhost:3002,http://100.93.99.24:3002,https://aa.tail2948f9.ts.net
```

## Copy-paste — production

**Render API** (apply via Render env-var API; secrets unchanged):
```bash
NODE_ENV=production
PLAYER_URL=https://kora-link-player-pwa.vercel.app
ADMIN_URL=https://kora-link-admin.vercel.app
UNIFONIC_SENDER_ID=KoraLink
# DEV_LOGIN_ENABLED stays true (interim, 01-product Q4) → false at OTP wiring
# UNIFONIC_APP_SID=<from Abdullah> → then flip DEV_LOGIN_ENABLED=false
```

**Vercel** (Abdullah's dashboard step; agent verifies baked JS post-deploy):
```bash
# project kora-link-player-pwa:
NEXT_PUBLIC_API_URL=https://koralink-api.onrender.com/api/v1
NEXT_PUBLIC_APP_URL=https://kora-link-player-pwa.vercel.app
NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=true
NEXT_PUBLIC_SENTRY_ENV=production
# project kora-link-admin:
NEXT_PUBLIC_API_URL=https://koralink-api.onrender.com/api/v1
NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=true
NEXT_PUBLIC_SENTRY_ENV=production
# NEXT_PUBLIC_* bake at build → trigger a redeploy on BOTH projects after saving
```
