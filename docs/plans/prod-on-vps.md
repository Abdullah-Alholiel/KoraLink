# P0-11 — KoraLink prod + staging on the VPS via Coolify

**Status (2026-11-29, post-cutover): EXECUTED A1–A5; A6/A7/A8 remain.** The sections
below are kept as the design record — where live reality has moved past them, the
**STATUS 2026-11-29** block at the top of each section wins. Historical markers flag
steps that must NOT be run against the live database.
**Requested by:** Abdullah, 2026-11-05 (kanban card `t_459699ef`, DECISIONS.md 2026-11-05 row).
**Written by:** Factory run #190, 2026-11-06.
**This document contains no secrets.**

---

## ★ STATUS 2026-11-29 — CUTOVER DONE (read this first)

| Fact (verified live by Claude, 2026-11-29) | State |
|---|---|
| Production | Runs on THIS VPS in Coolify since **2026-11-16** (steps A2–A5 done that day in an owner session) |
| Prod DB | Coolify database `koralink-prod-pg` (uuid/container `pueuhjtpfzarvotzbpqtude4`, `imresamu/postgis:17-3.5`, PG 17.6, 1g/2g cap) — on the `coolify` Docker network only, **not reachable by URI from the host** |
| Prod apps | `koralink-api`, `koralink-pwa`, `koralink-admin` (Coolify apps) + `koralink-prod-storage` (SeaweedFS) |
| Production URLs | `https://api.145.241.109.213.sslip.io/api/v1` · `https://app.145.241.109.213.sslip.io` · `https://admin.145.241.109.213.sslip.io` — VPS region `me-riyadh-1` (Oracle) |
| Restore | **NOT performed — owner decision 2026-11-29.** The live VPS database already held everything in the preserved 2026-11-20 Neon dump (same 2 users, identical rows, same 62 journal hashes) plus 2 users created 2026-11-16 — it was a superset. Neon stays quota-dead and unpaid. |
| Migration 0061 | Applied to the VPS prod DB 2026-11-29 (journal 63 = repo head) |
| Release | **release/v5 LIVE (2026-12-30):** promote PR #388 squash-merged pinned to `42d48254` 12:03 UTC (main `7d6c732e5e7438dd61e864677b81af8a9f50b0be`, tag `release/v5`; migrations 0067+0068 applied to prod BEFORE the merge → journal 70). Coolify deploys: API 12:07, PWA 12:12, admin 12:44 UTC. `scripts/release-verify.sh` 5-arg form ALL GREEN (push prefix `BCum6po1`); GitHub `Release Verify` + `Security Gates` on `7d6c732e` both success — first promote with no red mark. Build identity: "Source commit availability" flipped ON + hand-set `GIT_SHA` build variables DELETED on `koralink-pwa` and `koralink-admin` (2026-12-30) — prod `/build-id.txt` equals the main commit, no per-release hand step left. Bookkeeping merge `ee5f1c2e` folded the squash back into staging (`rev-list --count origin/staging..origin/main` = 0). Prior releases: release/v4 (PR #341, pin `e34bb0d2`, main `f04392b3`, 2026-12-16; journal 68), PR #332 (main `727d7bb9`, tag `release/v3`, 2026-12-02), PR #317 (main `086f625c`, tag `release/v2`, 2026-11-29). |
| Prod Redis (B9 — CLOSED 2026-12-16) | Dedicated Coolify resource `koralink-prod-redis` (uuid `muwqey9hefnddblj9wnsx4te`, valkey 9, private Coolify network only, no host port, 128 MB cap). API env carries `REDIS_HOST`/`REDIS_PORT`/`REDIS_PASSWORD` + `CACHE_STORE=redis`; boot log: `OTP store backed by 'redis' cache store.` Staging got its OWN `koralink-staging-redis` (127.0.0.1:6380) on 2026-12-17 — no environment shares a redis, and NO `coolify*` container is an app dependency (standing rule). |
| Push keys (B4 — set 2026-12-16, phone test open) | `VAPID_PUBLIC_KEY`/`VAPID_PRIVATE_KEY` set on the API; `NEXT_PUBLIC_VAPID_PUBLIC_KEY` set as a PWA **Build Variable** (release-verify §7 chunk-grep passed, prefix `BCum6po1`). Owner phone subscribe test (NEW-8) remains open. |
| Rollback | **PROVEN on the player app 2026-12-16 16:05 UTC: v4→v3 in 56 s, v3→v4 in 31 s, no rebuild, app setting stayed `main`/`HEAD`.** Prod rollback = Coolify redeploy of the previous version per app (~1 min/app). |
| GIT_SHA caveat | **RESOLVED 2026-12-30 (release/v5).** `GIT_SHA` is no longer a hand-set Build Variable anywhere: the PWA and admin apps have "Source commit availability" = Available during build (set 2026-12-30) and their `ARG SOURCE_COMMIT → ARG GIT_SHA=$SOURCE_COMMIT` Dockerfile fallback bakes the identity — prod `/build-id.txt` equals the main commit, verified ALL GREEN on release/v5 with nothing set by hand. |
| Nightly backup | Dumps the **VPS** database (03:20 UTC timer). Repo `scripts/db-backup-prod.sh` (TARGET_MODE=vps default, t_506240cb) IS the nightly path: `~/.config/koralink/db-backup-prod.env` holds only `PG_CONTAINER=pueuhjtpfzarvotzbpqtude4`; the temporary 29-Nov VPS-side drop-in is RETIRED (2026-12-02). |
| Offsite backup | **LIVE — F9/NEW-10 CLOSED (2026-12-02):** first good push 18:28 UTC to the private repo `Abdullah-Alholiel/koralink-backups`; remote blob decrypts byte-identical to the source dump; `koralink-offsite.timer` enabled (04:00 UTC daily). Remaining owner step: keep one age-key copy escrowed off-VPS. |
| Coolify health checks | **Since release/v3 (2026-12-02):** PWA `GET http://127.0.0.1:3000/en/login`, admin `GET http://127.0.0.1:3000/login` (start period 10 s). Host MUST stay `127.0.0.1` — `localhost` resolves to IPv6 inside the Next standalone containers while the server listens on IPv4. Admin's temporary `--entrypoint … ln -sfn …` start command REMOVED — the container runs the Dockerfile's own `WORKDIR /app/app` + `node server.js` (CSS/JS serve 200). Consequence: a failed build/boot leaves the OLD container serving instead of a broken route. |
| Deploys | **EXPLICIT.** Coolify auto-deploy OFF; a merge to main deploys nothing by itself. After a promote, Claude or the owner deploys the three apps; Vercel skips main. |
| Bookkeeping | `main` sits one squash ahead of `staging` after every promote — fold it back with the usual `-s ours` bookkeeping merge (done after #178, #276, #317, #332 → `32900c84`, #341 → `13753071`, #388 release/v5 → `ee5f1c2e` on 2026-12-30). |

**Still open (owner-paced):**
- **A6** — public go-live preconditions: OTP rate-limit review (§8.1/§8.6), Turnstile keys (NEW-9 — real production Turnstile keys are SET since the v4 sitting, 2026-12-16: `/health` serves the real sitekey, staging keeps its always-pass test pair; the real-keys go-live review item is now the rate-limit + callback review itself), Moyasar/Unifonic callback URLs on the new hosts (§8.3).
  - **Launch day (go public):** set `NEXT_PUBLIC_INDEXING_ENABLED=true` as a **Build Variable on the PWA app** and redeploy — it is a BUILD-time flag (baked into `robots.ts`/metadata at `next build`); a runtime-only env var does nothing. Until it is set, `https://app.145.241.109.213.sslip.io/robots.txt` answers `Disallow: /` (indexing off — the state verified live on release/v5, 2026-12-30).
- **A7 — DONE (2026-12-02):** offsite backup LIVE (private repo `Abdullah-Alholiel/koralink-backups`, remote-verified decrypt, `koralink-offsite.timer` 04:00 UTC; F9/NEW-10 closed). Remaining owner step: age-key escrow off-VPS.
- **A8** — retirement of Render/Vercel/Neon + `koralink-keepwarm.timer` (owner decides; they are NOT production).

**HISTORICAL — do not run against the live database:** §4 (restore path) describes the
restore that was PLANNED but NOT executed (owner decision above). Read it as archaeology
and as the rollback recipe (`koralink-prod-pg` re-restore, strict mode) only. §7 rows
C3/C4 and sheet step A4 in `cutover-session-sheet.md` are historical for the same reason.

---


## 0. What already exists (verified live, run #190)

| Fact | Evidence |
|---|---|
| Coolify 4.6.0 installed and healthy on this VPS | `docker ps`: `coolify` (up 11h, UI on host :8000), `coolify-db` (pg15-alpine), `coolify-redis`, `coolify-sentinel`, `coolify-proxy` (Traefik v3.6, owns host :80/:443/:8080) |
| Traefik already owns public :80/:443 | `ss -tlnp` — no other listener on 80/443; factory Traefik (:443) from the docs coexists as user-level, no port conflict observed |
| Per-app Dockerfiles already in repo | `Dockerfile` (API, node:20-alpine multi-stage, NODE_ENV=production), `apps/player-pwa/Dockerfile`, `apps/admin/Dockerfile` |
| Both Next apps build `output: 'standalone'` | `apps/player-pwa/next.config.mjs`, `apps/admin/next.config.mjs` |
| Release-verify tooling exists | `scripts/release-verify.sh <API_BASE> <PWA_URL> [ADMIN_URL]` — public probes only |
| Staging Postgres+PostGIS | `koralink-postgres` (imresamu/postgis:16-3.5, docker compose project `koralink`, 127.0.0.1:5432, **no memory limit set**) |
| VPS headroom | 23 GiB RAM total, 9.3 GiB available; 42 GiB free disk (72% used) |
| Staging quartet memory today | API 121 MB · PWA 85 MB · admin 75 MB (peaks ≈ 142/105/106 MB) |

**Note (correction to the card brief):** the brief's "stale `/data/coolify/proxy/dynamic/
koralink-demo.yaml`" — `/data/coolify/proxy/dynamic/` reads EMPTY from the agent shell
(permission-limited); the owner should eyeball it at Approval A5. Traefik's dynamic config
is file-provider mounted from that dir; if the file exists but is not readable by the
agent, Coolify's proxy panel will show it anyway.

---

## 1. Target topology (post-cutover)

```
                        Coolify proxy (Traefik, :80/:443)
                                      │
        ┌─────────────┬───────────────┼────────────────┐
        │             │               │                │
   app.145241109…  api.145241109…  admin.145241109…  (dashboard :8000 stays
   sslip.io        sslip.io        sslip.io           owner-side / tinyauth)
   player-pwa      api             admin              ← Coolify containers
        │                             │
        └──────────── to api:3001 (env NEXT_PUBLIC_API_URL / server-side base)
        
   koralink-prod-pg (NEW Postgres+PostGIS container, memory-capped, 
   creds owner-held; factory agents NEVER receive them)
   migration source: the PRESERVED Neon-era dump (see §4 — live Neon is quota-dead)
```

- Prod DB lives **in Docker on the VPS** (PDPL data-residency driver).
- Staging quartet (systemd) stays **exactly as-is** during and after cutover — zero risk
  to the factory loop. A later phase MAY move staging into Coolify as a second stack;
  it is explicitly OUT of scope until prod is stable 2 weeks.
- Render/Vercel/Neon stay live as fallback for 2 weeks, then retired (Approval A8).

## 2. Coolify app definitions (three apps + one DB)

Common settings for all three apps, built from **tagged `main` releases**, never the
staging checkout:

- **Source:** GitHub repo `Abdullah-Alholiel/KoraLink`, deploy trigger = **GitHub
  webhook on tag push** (`release/v<N>` tag made at the staging→main merge), branch
  mode OFF (never auto-deploy `main` on every commit — releases are explicit).
- **Build:** each app's existing Dockerfile (Coolify "Dockerfile" build type, monorepo
  root context). Build in Coolify is containerized — it does NOT touch the factory's
  systemd scope or the 4 GiB worker guard.
- **Health check:** API `GET /api/v1/health` (200), PWA `/en` (200/307), admin `/en`
  (200/307) — same probes `release-verify.sh` already makes.
- **Restart policy:** `on-failure`, retries 3.
- **Rollback:** Coolify keeps every successful build image; rollback = redeploy previous
  version from the app's Versions list (one click) + re-point the proxy label if needed.
  Verify line for every rollback: `release-verify.sh` against the sslip URLs returns
  all-ok.

| App | Domain (sslip) | Container port | Key env (no secrets listed) |
|---|---|---|---|
| player-pwa | `app.145241109.213.sslip.io`¹ | 3000 | `NEXT_PUBLIC_API_URL=https://api…`, `NEXT_PUBLIC_*` parity with prod Vercel project (owner exports current values into Coolify; factory never handles prod keys) |
| api | `api.145241109.213.sslip.io`¹ | 3001 | `DATABASE_URL` (→ new prod pg container), `NODE_ENV=production`, Unifonic/Moyasar/Sentry keys — **owner pastes these into Coolify UI**, `WALLET_TOPUP_ENABLED` per owner |
| admin | `admin.145241109.213.sslip.io`¹ | 3002 | same parity discipline |

¹ exact host string = `app.145.241.109.213.sslip.io` per sslip.io dash convention —
CONFIRM the exact resolving form in Approval A5 with `curl -I` before DNS cutover.

**PWA/Admin standalone note:** the Dockerfiles must run `node apps/<app>/.next/standalone/
server.js` (or the repo's `sync-standalone` equivalent inside the image). Runbook: build
one image locally first (`docker build -f apps/player-pwa/Dockerfile .`) at Approval A5
and confirm the container boots before wiring Coolify.

## 3. Prod Postgres+PostGIS container (the money table)

- **Image:** `imresamu/postgis:17-3.5` — PG17 + PostGIS 3.5 (registry-verified
  2026-11-25; sibling tags `17-3.5-alpine`, `17-3.6` exist). PostGIS is required for
  venue geo, and PG is pinned to **17** because prod Neon runs PG17 — its dumps carry
  PG17-only dump output (`SET transaction_timeout`), which a PG16 image would choke on
  at restore (Life-OS worker D-20261125-02).
- **Name:** `koralink-prod-pg`, docker compose project `koralink-prod` (separate from
  staging's `koralink` project so a compose down never crosses).
- **Resources:** `--memory=1g --memory-swap=2g` (target: prod quartet + DB ≈ 1 GB total
  steady-state; DB gets the largest single share). Staging pg currently has NO memory
  limit — adding a cap on the PROD container is mandatory, on staging it is owner-optional.
- **Credentials:** generated once, shown once in the Coolify/owner session. **The factory
  agents never receive them.** Owner pastes `DATABASE_URL` into the Coolify api-app env.
  Any future debug that needs prod DB access = owner runs the command (or hands a
  time-boxed session; factory never stores it).
- **Backups:** nightly `pg_dump` inside the container to `/data/coolify/backups/
  koralink-prod/` + offsite copy (Approval A7 decides: Backblaze B2 vs private GitHub
  repo — R2 is ruled out, unreachable from this VPS). Replaces the current
  `koralink-backup-prod.timer` (Neon) after cutover; watchdog §4b path repointed.

## 4. Migration path Neon → VPS Postgres (one-time, owner-executed)

> **★ HISTORICAL — NOT EXECUTED (owner decision 2026-11-29).** The restore described
> here never ran: the live VPS database was already a superset of the preserved dump
> (see the STATUS block at the top). Do NOT restore anything into the live
> `koralink-prod-pg`. This section survives as (a) the record of what was planned and
> (b) the ROLLBACK recipe — re-restore into a FRESH `koralink-prod-pg` container,
> strict mode, with the same verify gates.

1. **NO Neon dump — Neon is quota-dead.** Restore the PRESERVED dump
   `~/backups/koralink-prod-preserved/koralink-prod-20261120-032325.sql.gz`
   (12,087 bytes; `gzip -t` verified by the run-#239 `scripts/a2-preflight.sh` drill —
   run the drill once more the morning of the session). The nightly Neon backup has been
   failing since 2026-11-20/21 (quota), so this preserved file is the newest good prod
   snapshot. Verify: `gzip -t`, then TWO counts with different expected numbers —
   `zgrep -c '^CREATE TABLE' <dump>.sql.gz` on the FILE ≈ **30** (base tables; the
   drill's `EXPECT_TABLES=30` floor), while the post-restore
   `information_schema.tables WHERE table_schema='public'` count = **32 relations**
   (30 tables + the 2 PostGIS views geography_columns/geometry_columns — run-#227 F9
   canary truth; the older 29-table figure predates migrations 0057+).
2. Owner restores into `koralink-prod-pg` (strict mode: any restore error aborts
   loudly instead of leaving a partial DB — Life-OS worker D-20261125-02):
   `gunzip -c dump.sql.gz | docker exec -i koralink-prod-pg psql -v ON_ERROR_STOP=1 -U <owner> -d koralink`
   then verify the table count matches the dump floor (expect 32 tables in
   `public` — see step 1's floor check; adjust to the dump's own count if it
   differs):
   `docker exec koralink-prod-pg psql -U <owner> -d koralink -t -c "SELECT count(*) FROM information_schema.tables WHERE table_schema='public';"`
3. Journal reconciliation: `scripts/neon_journal_reconcile.py` against the new DB —
   `drizzle.__drizzle_migrations` must show 60 rows matching the repo journal through
   entry idx 59 tag `0058_venue_reviews_hidden_at` (the last state verified live on
   prod 2026-11-03: 60/60, object-checked). The repo head has since moved to idx 62
   tag `0061_pitch_forfeit_no_show_karma`, so after the restore passes the count
   check, apply migrations 0059→0061 to reach 62/62 (`MIGRATE_DATABASE_URL=<uri> node
   scripts/migrate-vps.mjs`) BEFORE serving traffic — the repo journal carries 63
   entries (idx 0–62). Recount at restore time; if prod moved past 62 since
   2026-11-03, reconcile against the actual live count, never the doc number.
   Verify: helper prints the expected N/N + table/object spot-checks.
4. Point the api-app `DATABASE_URL` at the new container, restart, hit
   `/api/v1/health` + one authed endpoint from the PWA. **Rollback:** re-restore the same
   preserved dump into a FRESH container (`koralink-prod-pg` recreated from the image,
   strict mode) and repoint `DATABASE_URL` — or hold DNS on Render while diagnosing
   (Render serves the pre-cutover build; it no longer talks to a writable Neon).
   **Data-loss line (owner accepts):** the restore basis is the 2026-11-20 03:23Z dump —
   any writes to the prod-pg container after cutover are lost in this rollback; writes
   between 2026-11-20 03:23Z and the cutover itself were already lost when Neon went
   quota-dead.

## 5. Public URLs + DNS (sslip now, real domain later)

- sslip hosts per §2; Traefik labels live in Coolify per-app "Domain" fields (the proxy
  auto-generates LE certs — sslip.io is LE-eligible; if rate-limited, self-signed via
  Coolify is the fallback, noted as cosmetic for demo phase).
- The (possibly stale) `/data/coolify/proxy/dynamic/koralink-demo.yaml` is repointed or
  removed at Approval A5 — one file, owner-visible.
- Current Tailscale Funnel links (:9450/:8443/:10000/:3002) are INTERNAL/diagnostic and
  stay untouched — nothing breaks for the factory.
- Real domain later = Cloudflare DNS → same Traefik (one label edit per app).

## 6. CI / release flow after cutover

1. `pr-gate.yml` / `semgrep.yml` / `pr-agent.yml` unchanged (PRs → staging).
2. Release = owner merges staging→main (PR #178 flow unchanged), then owner tags
   `release/v<N>` on main → GitHub webhook → Coolify builds + deploys the three apps
   from that tag.
3. Post-deploy verify: `scripts/release-verify.sh https://api.145…sslip.io/api/v1
   https://app.145…sslip.io https://admin.145…sslip.io` — target list gains the sslip
   URLs; Render/Vercel URLs keep being probed during the 2-week overlap.
4. Migrations on release: **migrate-first runbook preserved** — owner runs
   `MIGRATE_DATABASE_URL=<prod-pg-uri> node scripts/migrate-vps.mjs` BEFORE the tag
   push (same P2-51 discipline; the Coolify app never auto-migrates).

## 7. Cutover + rollback runbook (numbered, each step verify + rollback)

| # | Step | Verify | Rollback |
|---|---|---|---|
| C1 | Coolify: create 3 apps + prod-pg from this plan (owner) | containers `Up (healthy)` in Coolify UI | delete apps/DB (nothing public yet) |
| C2 | Wire webhook + tag `release/v<initial>` | Coolify builds green, images listed | rebuild previous tag |
| C3 | Restore PRESERVED dump → prod-pg (§4) — basis = koralink-prod-20261120-032325.sql.gz; **writes after 2026-11-20 03:23Z are lost, owner accepts** (Neon quota-dead since 11-20/21) | restore = 32 relations, journal 60 → migrate 0059–0061 → 62 (recount at restore) | hold DNS on Render; prod-pg stays non-authoritative |
| C4 | Flip api `DATABASE_URL` → prod-pg; restart | health 200 + authed smoke via PWA | re-restore into a FRESH prod-pg container and repoint (no Neon to flip back to) |
| C5 | Repoint/remove stale demo route; confirm sslip URLs | `release-verify.sh` all-ok on sslip URLs | remove labels, Funnel links unchanged |
| C6 | Announce/demo on sslip URLs (Momentum-style launch order unchanged) | owner manual pass | Render/Vercel still live — swap DNS/links back |
| C7 | Nightly backup retarget to prod-pg + offsite | watchdog §4b green 2 nights | re-arm Neon timer (kept 2 weeks) |
| C8 | After 14 stable days: retire Render/Vercel/Neon + keep-warm cron | owner confirms last probe | none needed (this IS the retirement) |

## 8. Launch-readiness gaps (LISTED, NOT BUILT — each needs its own row/approval)

1. **Turnstile (or equivalent) on OTP send** — prepaid Unifonic SMS is abuse bait on
   public URLs. Biggest new exposure of this whole plan.
2. **PDPL privacy notice + terms pages** on the PWA (public launch legality).
3. **Moyasar + Unifonic callback URLs** must move to the new public hosts (owner does
   this in the Moyasar/Unifonic dashboards).
4. **Sentry DSN per env** — separate prod project (or same DSN with env tag) once prod
   traffic is real.
5. **Nightly prod backup → prod-pg + offsite copy** (§3, §7-C7; offsite target =
   Approval A7).
6. Rate-limit review on public exposure: existing `@Throttle` coverage was sized for
   Tailscale-internal; re-check auth endpoints when URLs go public.

## 9. RAM/disk estimate

| Component | Steady | Peak |
|---|---|---|
| api container | ~150 MB | ~250 MB |
| player-pwa container | ~100 MB | ~150 MB |
| admin container | ~90 MB | ~130 MB |
| koralink-prod-pg (capped) | ~300 MB | ≤ 1 GiB (cap) |
| **Prod total (target ≈ 1 GB)** | **~640 MB** | **≤ 1.5 GiB** |
| Coolify overhead (already running) | ~400 MB | — |

Disk: 3 images ≈ 1.5–2.5 GB + backups (~12 KB/day now, grows with prod data; 30-day
retention trivial) — 42 GiB free is ample.

## 10. Owner approvals needed, IN ORDER (each = one chat "go" + the step)

- **A1** — Approve this plan as the cutover blueprint (or amend; every amendment lands
  here as a dated edit).
- **A2** — Create the 3 Coolify apps + `koralink-prod-pg` (§2/§3 settings incl. memory
  cap; owner pastes secrets; factory never sees prod creds).

  **A2 env checklist (names only — owner pastes values; gathered by run #213 per
  Life-OS worker request D-20261117-03; mirrors apps/api/.env.example):**
  - `TRUST_PROXY=1` — API sits behind exactly one ingress (Coolify proxy) that
    OVERWRITES X-Forwarded-For; without it the per-IP OTP caps key on
    attacker-controlled headers.
  - `TURNSTILE_ENABLED` / `TURNSTILE_SITE_KEY` / `TURNSTILE_SECRET_KEY` — real
    Cloudflare widget keys (staging dummy keys are rejected at boot in prod since
    D-20261117-04).
  - `DEV_LOGIN_ENABLED=false` — dev-login must never answer in prod.
  - `COOKIE_SECURE=true` — prod+COOKIE_SECURE=false fails boot loudly (env-flags
    guard, P2-361).
  - `EMAIL_PROVIDER=brevo` + `BREVO_API_KEY` + `BREVO_FROM` — Brevo delivers to any
    recipient; Resend stays send-domain-verified-only.
  - `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` / `VAPID_SUBJECT` (+ same public key as
    `NEXT_PUBLIC_VAPID_PUBLIC_KEY` on the PWA) — push notifications stay disabled
    without them.
  - `NEXT_PUBLIC_POSTHOG_KEY=` (leave empty unless prod analytics is wanted).
  - Same-day-with-DB-move line: **retarget `db-backup-prod.sh` to prod-pg the day
    DATABASE_URL moves** (§7-C7; watchdog §8 alarms on a stale dump).

  **Before the session:** run `bash scripts/a2-preflight.sh` once — it restores the
  preserved dump into a throwaway PG17 container and migrates to the repo head, proving
  the entire A4 restore path works BEFORE the owner sits down. The exact single-commit
  change list for the cutover commit lives in `docs/plans/cutover-flip-checklist.md`.
  One-page session order: `docs/plans/cutover-session-sheet.md`.
- **A3** — Wire the GitHub webhook + first tag build (C2).
- **A4** — Owner-executed PRESERVED-dump restore → journal reconcile (§4, C3; restore
  basis = `koralink-prod-20261120-032325.sql.gz` — Neon is quota-dead, NO dump happens) —
  prod-DB action, owner-only per DECISIONS.md 2026-11-03.
- **A5** — sslip URL cutover + stale demo-route repoint/removal (C5) — includes the
  exact sslip host-form confirmation.
- **A6** — Public go-live on sslip URLs (C6) — NOT before A5 verify is green + OTP
  rate-limit review (§8.1/§8.6) at least scheduled; Turnstile can follow fast, but
  public OTP must not open before the review lands.
- **A7** — Offsite backup target choice (Backblaze B2 vs private GitHub repo) + retarget
  nightly backup (C7).
- **A8** — 2-week fallback retirement: Render/Vercel/Neon + keep-warm cron off (C8).

**Factory role during execution:** prepare exact commands, run non-credential steps on
request, verify each step's verify-line — never execute prod-DB or credential steps
itself (DECISIONS.md 2026-11-03 stands).
