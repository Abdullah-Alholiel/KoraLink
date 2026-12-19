# P2-497 — Deploy publishes the API dist + syncs ops scripts (Run #282, Admin/Infra lane)

## Gate 0 — Retrospective (area audit)

**Area:** `scripts/deploy-staging.sh` (178 lines), the API systemd unit, the offsite timer
units, `apps/{player-pwa,admin}/scripts/publish-standalone.mjs` (PWA/admin publish pattern,
PR #395/#396, t_23169400).

**State before this cycle:**
- Run #281 live catch: deploy-staging.sh STEP 5 publishes PWA/admin into
  `~/koralink-deploy/<app>/releases/<id>` (atomic swap + health gate); STEP 6 restarts
  koralink-api, whose unit serves `/home/ubuntu/projects/koralink/apps/api/dist` — the
  shared checkout (currently on the stale sibling fork `feat/observability-launch-visibility`).
  A deploy only ships API code if someone rsyncs dist by hand; run #281 did that manually.
- Scripts twin: `koralink-offsite.service` / `koralink-uploads-offsite.service` /
  `koralink-backup-prod.service` ExecStart `~/projects/koralink/scripts/*.sh` (shared
  checkout) — the P2-470 month-dir fix is not live for the nightly runs until the shared
  tree syncs. Tonight's 03:20Z/04:47Z fires would run STALE scripts (52/9 diff lines vs
  origin/staging, verified this run).
- P3-489 gave PWA/admin the release-dir pattern (publish-standalone.mjs: atomic swap,
  health gate, rollback); the API never got it.
- Reviewer A #282: fixed `sleep 4` in STEP 6 is too weak (a crash at t=6s passes) — the
  new publish path must poll /health with a real wait loop + rollback.
- Reviewer A #282 found the uploads-offsite remote ladder gap (blind Contents PUT without
  `sha` → HTTP 422 on retry of an already-pushed part; db script has the skip/recovery
  ladder, uploads never ported it). SEPARATE board row — one item per lane, not built here.
- Reviewer B #282 meta-flag "stale containerized API drift" REFUTED parent-side: pid
  3102011 is the Coolify PRODUCTION API container (12-16 v4 deploy) — prod lags staging
  until promote PR #388 merges; normal posture, not drift.

**Standing baseline honored (AGENTS.md §1.2):** the API is a layered Nest app; this item
touches shell scripts + a systemd unit only — no hex boundary changes. Hex lane
(Reviewer A #282): clean 10/10 (exc_total baseline 412, already folded run #280).

## Gates 1–3 — compact (see 01-program-design.md for the full contract)

**Problem (user story):** As the operator, when I merge a PR and run `deploy-staging.sh`,
the API code that goes live must be the code I merged — with the same atomic-swap safety
the PWA/admin already have — and the nightly backup scripts must run the merged logic
without anyone syncing the shared tree by hand.

**Scope:**
- IN: (1) `apps/api/scripts/publish-api.mjs` — publishes `dist/` + prod `node_modules/`
  into `~/koralink-deploy/api/releases/<ts>-<sha>`, validates, swaps `current` with ONE
  rename(2), restarts the unit, health-gates with a poll loop, rolls back the symlink on
  failure, and proves the serving process cwd. (2) API unit file repointed to the release
  dir (repo copy under `apps/api/deploy/` + installed to `~/.config/systemd/user/` +
  daemon-reload). (3) deploy-staging.sh: STEP 5 calls the API publish after PWA/admin;
  NEW sync step copies the timer-exec'd scripts from the deploy worktree into the shared
  checkout (temp-file + atomic rename per file, cmp-verified after write); STEP 6 keeps
  only service verification (API restart now lives in the publish script, like PWA/admin).
  (4) Jest source-tripwire spec pinning the new wiring. (5) DECISIONS.md note: the
  API-to-deploy-dir pattern was ruled by the owner-delegated session D-20261218-03.
- OUT: Coolify/prod deploys (owner-gated), uploads-offsite push ladder (new board row),
  timer ExecStart repoint (timers STAY on the shared checkout — a worktree under ff-merge
  mid-deploy is the worst possible exec source; sync-into-shared is the correct interim),
  publish-standalone.mjs MINOR refactors (new P3 rows), KORALINK_NO_RESTART skip-path
  (gate-build-only trap stays as documented). The shared checkout's BRANCH stays wherever
  the owner/siblings keep it — we sync CONTENT (dist + scripts), never switch its checkout.
