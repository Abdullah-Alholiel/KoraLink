# P2-497 — Program Design (Gate 3, compact)

## Exact contracts

### `node apps/api/scripts/publish-api.mjs`
- Guards (in order, all skip with exit 0): `KORALINK_NO_RESTART=1` → non-canonical repo
  (git common-dir identity, `KORALINK_CANONICAL_REPO` override) → systemd unit LoadState.
- Release: `~/koralink-deploy/api/releases/<YYYYMMDDTHHMMSSZ>-<sha12>/` containing
  `dist/` (full build output), `node_modules/` (the workspace-local prod subset),
  `.env.release` (copied with previous-release → worktree → shared-checkout precedence),
  `.api-release` (id + UTC stamp marker).
- Deps cache: `~/koralink-deploy/api/.deps-cache/<sha256-16>/node_modules` keyed by
  sha256(apps/api/package.json ‖ root package-lock.json); kept to the 2 newest entries;
  reuses the proven tree on cache hit.
- Swap: temp symlink → `mv -T` over `current` (one rename(2)).
- Health gate: poll loop 15 × (curl `http://127.0.0.1:3001/api/v1/health` → body must
  contain `"status":"ok"`) × 2s wait; then /proc/<MainPID>/cwd served-tree proof; rollback
  restores the previous symlink target + restarts on failure.
- Unit migration (first publish only): when the live unit names the shared checkout,
  copy `apps/api/deploy/koralink-api.service` next to the live FragmentPath +
  `daemon-reload`. Refuses an unrecognized unit.
- Env (all optional): KORALINK_DEPLOY_ROOT / KORALINK_REPO_ROOT / KORALINK_CANONICAL_REPO /
  KORALINK_SYSTEMCTL_BIN / KORALINK_CURL_BIN / KORALINK_HEALTH_URL.

### `scripts/deploy-staging.sh` (STEP 5/6 changes only)
- STEP 5 order: PWA publish → admin publish → **API publish (new)** → **scripts sync
  (new)**. All three publishes are health-gated by their own scripts; any failure dies
  before the next step and the previous release keeps serving.
- Scripts sync: `db-backup.sh db-backup-prod.sh db-offsite-push.sh uploads-offsite-push.sh`
  → shared checkout `/home/ubuntu/projects/koralink/scripts/`, each via
  `mktemp + cp + chmod --reference + mv -T (rename(2)) + cmp verify + bash -n`.
  Skips with `[warn]` when the source is missing; `[ok] already in sync` on identical.
- STEP 6 becomes verification-only (no restarts anywhere in the script).

### `apps/api/deploy/koralink-api.service` (repo copy, installed on first publish)
```
WorkingDirectory=/home/ubuntu/koralink-deploy/api/current
EnvironmentFile=/home/ubuntu/koralink-deploy/api/current/.env.release
ExecStart=/home/ubuntu/.local/bin/node dist/src/main.js
```
(existing Restart/StartLimit/logging lines preserved; the user.control CPUWeight/MemoryLow
drop-ins are property-based and survive the replacement untouched)

## TS signatures / spec contract
Static tripwire spec `apps/api/src/database/p2-497-api-publish.spec.ts` — 18 pins across
three describes (deploy script wiring, publish script hardening, unit file), following the
offsite-sharded-push.spec.ts readFileSync convention.

## i18n keys
None (infra item — no user-facing strings).

## Gate 3 contract checklist
- [x] No API/DTO/adapter changes — pure infra; no frontend contract can drift.
- [x] Every mutation endpoint contract untouched (zero app code in this item).
- [x] No i18n keys needed (no user-facing strings).
- [x] Spec pins every load-bearing wiring line (swap primitive, poll loop, /proc proof,
      rollback, guards, sync ladder, unit paths).
- [x] Live proof plan: real deploy through the new path on the VPS (served-tree /proc
      proof), scripts-sync cmp proof, health matrix green, release-verify Mode A.
