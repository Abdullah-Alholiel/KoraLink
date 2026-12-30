# Promote Flow — staging → main (PRODUCTION RELEASE)

> Tier **T2** under `devops-cycle` §2: needs Abdullah's explicit go on the PR.
> **Post-cutover truth (2026-11-29):** production runs on the VPS in Coolify since
> 2026-11-16 (release/v2). **No main push deploys anything.** Vercel skips main,
> Render autoDeploy is off — deploys to the three Coolify apps are EXPLICIT and are
> triggered by Claude or the owner in the panel after the tag push.

## Preconditions (all T0-verifiable)

- [ ] `kanban/LOCK.json` absent (no factory run mid-flight)
- [ ] staging deploy green: `bash scripts/deploy-staging.sh` exit 0, matrix H1/H2/H3/H5/H6 ok
      > **The deploy SITE (t_23169400, 2026-12-17):** `deploy-staging.sh` needs
      > (a) branch `staging` and (b) `apps/api/.env` (the migration step reads
      > DATABASE_URL from it). The shared factory tree `/home/ubuntu/projects/koralink`
      > is usually on a FEATURE branch with sibling WIP, and `/home/ubuntu/worktrees/koralink-staging`
      > has no `.env` (it was never a deploy site). The deploy runs from
      > `/home/ubuntu/worktrees/koralink-deploy-staging` (branch `staging`), with
      > `apps/api/.env` + the app `.env.local` files copied in (never committed).
      > A deploy from the shared tree would ship sibling WIP; a deploy from the
      > worktree without `.env` dies at STEP 4 with "migration step failed".
- [ ] working tree committed and pushed on `staging` (`git status` clean of YOUR work)
- [ ] CI green on the PR (ci.yml builds + type-checks)
- [ ] `scripts/release-preflight.sh --env-file <production-api-env>` PASSes on the
      required-settings set (default: REDIS_HOST, REDIS_PORT, REDIS_PASSWORD,
      DATABASE_URL). Since PR #335 the API **refuses to boot** in a prod-like
      runtime without a real redis store (`assertCacheStore`,
      apps/api/src/common/security/cache-store.ts) — a promote that ships
      without the REDIS_* names on the production API app boot-fails every
      Coolify deploy of the release. This preflight catches it before the
      merge spends anyone's time. Values are never printed.
- [ ] The production API app runs against a DEDICATED production redis (not the
      staging redis). Since PR #335 the cache/OTP store is fail-loud in
      prod-like runtimes: OTP codes, cooldowns, and lockout counters live in
      redis — a shared staging redis would cross tenant state between
      environments. **DONE 2026-12-16 (B9 closed): prod uses the dedicated
      `koralink-prod-redis` (Coolify resource `muwqey9hefnddblj9wnsx4te`,
      private network). Staging moved to its own `koralink-staging-redis`
      (127.0.0.1:6380) on 2026-12-17 — each environment owns its redis;
      `coolify-redis` is platform-internal and must never become an app
      dependency (standing rule, t_87370e45).** The precondition remains in
      the list so future re-provisioning keeps the isolation rule.
- [ ] If migrations ship in this promotion: staging DB has them journaled AND the prod
      migration runbook (`prod-migrations.md`) has been EXECUTED on the PRODUCTION
      DATABASE (Coolify `koralink-prod-pg` container `pueuhjtpfzarvotzbpqtude4`,
      via a throwaway container on the `coolify` network — owner or Claude) BEFORE the merge

## Promote steps (agent does 1–4; merge is Abdullah's go)

```bash
cd /home/ubuntu/projects/koralink
git checkout main && git pull --ff-only
git merge --no-ff staging -m "chore(release): promote staging to main"   # or gh pr create staging
git push origin main          # ← release marker ONLY — nothing deploys from this
git checkout staging          # return to the working branch
```

Preferred: `gh pr create --base main --head staging` and merge via the PR (CI gates it).
If migrations ship: tag `release/v<N>` on the merge commit AFTER prod migrations are
verified applied to `koralink-prod-pg`.

### Post-merge bookkeeping (do not skip)

`main` sits one squash ahead of `staging` after every promote. Fold it back the same day:

```bash
git fetch origin && git checkout staging && git pull --ff-only
git merge -s ours main -m "merge: reconcile main post-#<PR> release/v<N> squash (<sha>) into staging (bookkeeping only — result tree = staging tip)"
git push origin staging
git rev-list --count origin/staging..origin/main   # must print 0
```

Done after every release so far (#178, #276, #317, #332 → `32900c84`, #341 →
`13753071`, #388 release/v5 → `ee5f1c2e`, 2026-12-30).

## Production deploy (EXPLICIT, post-merge — nothing is automatic)

Deploy the three Coolify apps (`koralink-api`, `koralink-pwa`, `koralink-admin`) from
the new tag — Claude's session or the owner in the Coolify panel. Takes ~3–5 min per
app. **`GIT_SHA`: DONE 2026-12-30, nothing to set (t_c5024f74 PR + release/v5
verification).** The PWA/admin images fall back to `SOURCE_COMMIT`; each app's
"Source commit availability" was flipped to "Available during build" and the hand-set
`GIT_SHA` build variables were DELETED on 2026-12-30 (release/v5 day) — production
`/build-id.txt` equals the main commit and release/v5 verified ALL GREEN with no
per-release hand step left. There is nothing to set per release anymore.
The `release-verify` workflow on main now waits for the full sequential deploy
window before giving up: 300 s grace sleep + SHA/build-id polls spaced 60 s apart
(t_c5024f74), and it can be re-started from the Actions UI (Run workflow) if a
deploy lands after the run finished. It still has a
retry budget on SHA mismatch (per run #217), so a deploy landing a few minutes late is
still verified; if it goes red, re-run the workflow after the apps come up
(workflow → release-verify → Re-run).

## Post-release verification (production truth, per prod-on-vps §6)

```bash
scripts/release-verify.sh https://api.145.241.109.213.sslip.io/api/v1 \
  https://app.145.241.109.213.sslip.io https://admin.145.241.109.213.sslip.io <SHA> [VAPID_KEY_PREFIX]
```

> **Push-key bake check (D-20261209-01, run #263):** when the release sets
> `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, pass the key's literal prefix as the 5th
> argument. Next.js inlines the VALUE into the client chunks — a runtime-only
> Coolify variable deploys push silently OFF, and this is the only probe that
> catches it (it greps the served JS for the prefix; absent = FAIL). Keyless
> releases omit the argument and the check is skipped. The key MUST be set as
> a **Coolify Build Variable on the PWA app** (player-pwa/Dockerfile bakes it
> at build; `usePushNotifications.ts` reports "not-configured" otherwise).

1. API `/api/v1/health` → 200 with `commit` == the released SHA (release-verify FAILs
   on mismatch — this is the stale-build tripwire, P2-387).
2. `/health` must show the production DB identity: the Coolify `koralink-prod-pg`
   container (resolve via `docker ps --filter label=coolify.resourceName=...`, NEVER a
   container-name grep — the "no koralink-prod
   containers" run-report line was this exact trap).
3. Chunk-grep the prod bundles: dev-login markers ABSENT
   (`NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=true` baked).
4. CORS preflight from the PWA origin → allowed; foreign origins → rejected.
5. Sentry: new release visible, `environment=production`.
6. Append ops-log entry (T2) with the SHA + verify result.

**Health checks (since release/v3, 2026-12-02):** the PWA and admin Coolify apps carry
container health checks — PWA `GET http://127.0.0.1:3000/en/login`, admin
`GET http://127.0.0.1:3000/login`, start period 10 s. The host MUST stay `127.0.0.1`:
`localhost` resolves to IPv6 inside the Next standalone containers while the server
listens on IPv4. Consequence for this runbook: a failed build/boot no longer takes a
route down — Coolify keeps the OLD container serving and marks the new deploy
unhealthy. So a release-verify SHA mismatch now usually means the OLD build is still
serving: check the app's health status in the Coolify panel (and redeploy the healthy
image) before re-running the workflow.

## Rollback

- Apps: Coolify → app → Versions / redeploy previous tag (one click per app).
- Database: the VPS database is on the `coolify` network only; any restore is into
  `koralink-prod-pg` by the owner/Claude per `prod-on-vps.md` §4 (strict mode,
  table-count verify). There is NO "flip DATABASE_URL back to Neon" rollback — Neon
  is quota-dead and NOT production since the cutover.
- Code: `git revert` on main + push, then an EXPLICIT Coolify redeploy of the
  affected apps (a main push alone deploys nothing).
