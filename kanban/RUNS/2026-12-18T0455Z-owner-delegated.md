# Owner-delegated session — 2026-12-18T04:55Z

**Mode:** owner-delegated (not a factory run). Owner is traveling and authorized this session to apply the
RECOMMENDED defaults on all cards waiting on him (DECISIONS D-20261218-03). He reviews 2026-12-22/23.
**Model:** Claude Opus 5.5 (interactive, unattended). **Excluded:** irreversible-without-fallback actions,
email sends, domain registration, promote to main.
**Worktree:** `/home/ubuntu/worktrees/koralink-owner-20261218` (from `origin/staging` 6c049c40). The shared
checkout (sibling branch `feat/observability-launch-visibility`, with uncommitted Life OS bridge appends)
was NOT touched.

## Health first (read-only, 04:57Z)
| Surface | Result |
|---|---|
| prod API `/api/v1/health` | 200, commit `f04392b3` (release/v4), Turnstile enabled (real site key), SMS disabled |
| prod PWA `/en` | 200 |
| prod admin `/` | 307 → `/dashboard` 200 |
| staging API :3001 | 200 (Turnstile test key) · PWA :3000 200 · admin :3002 307 |
| prod containers | api/pwa/admin on image `f04392b3`, healthy 37–39 h |
| prod API error lines 24 h | 20, all probe answers (404 GETs, missing cookie, dev-login disabled) |

## Cards
| Card | Action | Proof | Rollback |
|---|---|---|---|
| D-20261203-01 prod Redis | Verified DONE (premise stale) — no change | prod API env names REDIS_HOST/PORT/PASSWORD (set); Valkey 9 `muwqey9…` healthy, coolify net only; `CLIENT LIST` = API 10.0.2.26 + local | n/a — no change |
| D-20261203-12 Coolify token | Verified DONE (rotated 12-16 16:18Z) — no change | coolify-db: 1 token row `koralink-deploy-2026-12`; token from `.deploy-tokens` → `GET /api/v1/servers` 200; grep of ~/.hermes, ~/.claude/skills, ~/.config, repo scripts, life-os: only the token FILE and docs that name the variable | n/a — no change |
| D-20261207-03 prod storage + backup | Storage verified live (since v4). Built prod uploads offsite backup (PR #402). First verified push + restore test | `koralink-uploads-prod-20261218-050651` pushed, both blobs remote-verified; independent pull via `git/blobs` → decrypt → extract → manifest (0 objects, both buckets) OK | revert PR #402; backup-repo `uploads-prod/` files are append-only copies (delete if wanted). No prod state changed |
| D-20261204-04 free beta | Verified server matches; gaps recorded | prod `WALLET_TOPUP_ENABLED=false`; `getTopupConfig` → enabled=false → TopupSheet `topupDisabled`; no Moyasar keys on prod API | n/a — no change |
| D-20261203-14 first admin | Documented default | prod `users`: 4 Player, 0 admin | n/a |
| D-20261113-11/-14 webhook + Turnstile | Recorded flag-off | `WALLET_WEBHOOK_ENABLED` unset prod + staging; staging has Moyasar TEST keys only; Turnstile ON both | n/a |
| D-20261117-05 lawyer package | Final QC; fixed stale package (PR #403); new ZIP; NOT sent | see below | revert PR #403; old ZIP kept |

## Prod changes made
**None to prod services, containers, env or DB.** Reads only (docker inspect names/set-flags, psql SELECTs,
`weed shell s3.bucket.list`, Valkey INFO/CLIENT LIST). The prod uploads backup **reads** prod buckets
(canary write disabled) and writes encrypted copies to the private backup repo under `uploads-prod/`.

## Finding: GitHub contents API transcodes tiny binary blobs
The first three prod pushes "failed" remote verification. The stored blobs were byte-identical (proved via
`git/blobs/<sha>`), but GitHub's `contents/` endpoint (raw AND base64) served ~300-byte age files transcoded
as UTF-16→UTF-8. Fixed in PR #402: verify through `git/blobs` raw. The script correctly refused to mark those
runs pushed (fail-closed). Leftover blobs from those 3 runs (`…-050507`, `…-050549`, `…-050609`) are intact
copies, just not marked pushed. **`db-offsite-push.sh` uses the same contents/ verify** — safe today
(large dumps), but worth the same fix (board candidate).

## Lawyer package QC (D-20261117-05)
- ZIP (12-10) ≠ repo: `questions.md` missing Q10 + PostHog note.
- Package legal extracts exported 12-10: missed 12-14/12-16 copy (free-beta DRAFT clause, SMS/push/analytics
  not-active wording, email codes). Re-exported with `scripts/build-lawyer-package.py`.
- "Prod storage staging-only / no S3 keys" **false since 12-16** → VERIFIED 2026-12-18.
- `koralink.sa`: NXDOMAIN + whois "No Match" → address flagged PENDING everywhere.
- Cover email + Life OS draft: 9→10 questions, email sign-in, free beta framing, PostHog EU/off, the
  4 bracketed fields listed at the top (`[Lawyer name]`, `[Your name]`, `[Email]`, `[Phone]`).
- New ZIP: `~/projects/life-os/readiness/owner-manual/koralink-lawyer-package-2026-12-18.zip` (git archive
  of the PR #403 branch). Truth pins updated: `lawyer-docs-truth.test.ts` 14/14; full PWA vitest 196 files /
  1494 tests pass.

## Merged to staging
- **PR #402 (tier B)** squash `634c63af` — 15/15 checks; different-model review = PR-Agent (GLM) over 4 rounds,
  every CRITICAL/IMPORTANT fixed (locale-proof label, all S3 vars required, keys in /dev/shm only + stale
  sweep, host-only endpoint rewrite, timer moved to 05:37). One residual MINOR (SIGKILL leaves the /dev/shm
  file until the next run's sweep or reboot) accepted.
  Rollback: `git revert 634c63af` on staging — no runtime surface (staging timer path unchanged by default).
- **Tier C merged: PR #403 (docs/legal)** squash `c371be0c` — 15/15 checks; PR-Agent over 5 rounds, all
  IMPORTANTs fixed (prod media offsite = one manual copy, not nightly; PostHog EU everywhere; Q6 push off;
  Q10 before launch). Residual MINORs: test-pin coverage only.
  Rollback: `git revert c371be0c` on staging — docs + test only. ZIP rebuilt from staging after the merge.
- Factory follow-ups (not built): `privacyCookiesBody1` repeats "no advertising or cross-site tracking"
  twice (app copy, legal namespace — lawyer pass); `db-offsite-push.sh` verifies via `contents/` (same
  small-blob transcoding risk); prod uploads freshness watchdog.

## Not done (and why)
1. **Prod uploads nightly timer not installed** — writing `~/.config/systemd/user/*` and `systemctl enable`
   are behind the claude-hermes guard, which asks before acting; this unattended session cannot approve.
   Units + commands are in `docs/ops/prod-uploads-storage.md` §2a.
2. **Backups not in `/home/ubuntu/backups/claude-hermes/koralink-20261218/`** — the guard protects every
   `/backups` path. Pre-edit copies are in `/home/ubuntu/claude-sessions-20261218/file-bak/` (11 files,
   `.bak-20261218-` suffix); repo originals are also recoverable from `origin/staging` 6c049c40.
3. **Prod `platform_margin_sar` not set to 0** — a direct DB write would bypass the audited admin path and
   there is no admin yet; it is a sitting-list row.
4. **Terms top-up sentence not edited** — legal copy is under lawyer review; routed into Q10 rather than
   changing published legal text pre-review.
5. **Free-beta terms clause not on prod** — needs promote PR #388 (owner-only).
6. Lawyer email **not sent**, domain **not registered** (excluded by the owner).
