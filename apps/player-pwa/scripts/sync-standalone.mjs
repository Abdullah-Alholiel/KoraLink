/**
 * Sync static assets into the Next.js standalone build AND restart the PWA
 * service so the running Node process reloads the new build manifests.
 *
 * With `output: 'standalone'`, Next.js emits a minimal server bundle but does
 * NOT include `public/` or `.next/static/`. The systemd service serves the
 * standalone directory directly, so these must be copied in after every build —
 * otherwise the PWA serves 400/HTML for every image, font and client JS chunk
 * (breaking hydration, the feed, the nav icons, and throwing
 * `ChunkLoadError: Loading chunk N failed` on lazy routes like profile/sign-out).
 *
 * A bare `next build` regenerates `.next/standalone/` (wiping any previously
 * synced assets) without re-syncing. This script is wired into npm's `postbuild`
 * hook so EVERY build — including `turbo run build` from the repo root — syncs
 * the assets AND restarts the service, making the deploy idempotent and immune
 * to the "forgot to run build-deploy" failure mode.
 *
 * ── t_c5024f74 (owner release-hygiene brief, 2026-12-17): no build may leave
 * a RUNNING service serving files that no longer exist. ──────────────────────
 * The 2026-12-16 staging outage: a factory build gate ran `next build` with
 * KORALINK_NO_RESTART=1 — the build WIPED the served chunks (`.next/`) and
 * re-synced the NEW build's files while the OLD process (started days earlier)
 * kept serving HTML that referenced the DELETED old chunk files. Login was
 * dead ~35h; every HTTP health probe stayed green throughout.
 *
 * PR-Agent CRITICAL on PR #394 (correct): a snapshot taken HERE in postbuild
 * is too late — the wipe already happened inside `next build`. The pair is
 * therefore:
 *
 *   prebuild  scripts/snapshot-standalone.mjs (BEFORE the wipe): copies the
 *             served tree's public/ + .next/static/ OUT of `.next` into
 *             `<app>/.standalone-prev/` — which survives the build.
 *   postbuild THIS script:
 *     1. RESTORE the snapshot into the fresh standalone tree — the old
 *        process's URLs resolve again immediately after the wipe.
 *     2. ADDITIVE SYNC the new files in (nothing deleted).
 *     3. RESTART (only without KORALINK_NO_RESTART=1).
 *     4. PRUNE (only after a SUCCESSFUL restart): files the new build no
 *        longer has are removed. On restart failure nothing is pruned —
 *        the old process keeps serving a complete tree.
 *
 * Result: at every instant from `next build`'s first deletion to the restart,
 * every URL the running process can serve exists on disk.
 *
 * Usage (from apps/player-pwa):
 *   node scripts/sync-standalone.mjs                              # restore + sync + restart + prune
 *   KORALINK_NO_RESTART=1 node scripts/sync-standalone.mjs        # restore + additive sync only
 */
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const pwaDir = dirname(dirname(fileURLToPath(import.meta.url)));
const standaloneDir = join(pwaDir, '.next', 'standalone', 'apps', 'player-pwa');
const snapshotDir = join(pwaDir, '.standalone-prev');
const noRestart = process.env.KORALINK_NO_RESTART === '1';

if (!existsSync(join(pwaDir, '.next', 'standalone'))) {
  console.error('❌ No .next/standalone output found. Run `next build` first.');
  process.exit(1);
}

const norm = (p) => p.replaceAll('\\', '/');

// Files/dirs under `dir` as normalized relative paths (recursive).
const relPaths = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(norm) : []);

/**
 * Does the systemd unit serve from the STABLE DEPLOY DIR
 * (~/koralink-deploy/<app>/current) instead of the work tree?
 *
 * t_23169400: once the unit is re-pointed at the deploy dir, this script's
 * restart + prune would be operating on a tree nobody serves. The check
 * reads the unit's WorkingDirectory — the ground truth of what is served.
 */
function isServingFromDeployDir() {
    try {
        const unitPath = `${process.env.HOME}/.config/systemd/user/koralink-pwa.service`;
        if (!existsSync(unitPath)) return false;
        const unit = readFileSync(unitPath, 'utf8');
        const m = unit.match(/^WorkingDirectory=(.*)$/m);
        if (!m) return false;
        return m[1].trim().includes('koralink-deploy');
    } catch {
        return false;
    }
}

// ── 1. RESTORE the prebuild snapshot into the fresh standalone tree ─────────
// PR-Agent CRITICAL on #394: next build wiped the served chunks BEFORE this
// script ran. The prebuild snapshot is the only copy of the files the running
// process is still serving — put them back FIRST, then layer the new build on
// top. No-op on fresh clones / CI / Docker (no snapshot exists there).
if (existsSync(snapshotDir)) {
  for (const rel of ['public', join('.next', 'static')]) {
    const snap = join(snapshotDir, rel);
    if (!existsSync(snap)) continue;
    const dst = join(standaloneDir, rel);
    mkdirSync(dst, { recursive: true });
    cpSync(snap, dst, { recursive: true });
  }
  console.log('✔ Restored .standalone-prev into the fresh standalone tree (old chunks alive again).');
} else {
  console.log('ℹ No .standalone-prev snapshot (fresh clone / CI / Docker) — nothing to restore.');
}

// ── 2. ADDITIVE sync (never deletes — the running process must not break) ───
const pairs = [];
const publicSrc = join(pwaDir, 'public');
const publicDest = join(standaloneDir, 'public');
if (existsSync(publicSrc)) {
  mkdirSync(publicDest, { recursive: true });
  cpSync(publicSrc, publicDest, { recursive: true });
  pairs.push([publicSrc, publicDest]);
  console.log('✔ Synced public/ → standalone/public (additive — nothing deleted)');
} else {
  console.warn('⚠ No public/ directory — skipping.');
}

const staticSrc = join(pwaDir, '.next', 'static');
const staticDest = join(standaloneDir, '.next', 'static');
if (existsSync(staticSrc)) {
  mkdirSync(staticDest, { recursive: true });
  cpSync(staticSrc, staticDest, { recursive: true });
  pairs.push([staticSrc, staticDest]);
  console.log('✔ Synced .next/static → standalone/.next/static (additive — old chunks kept for the running process)');
} else {
  console.warn('⚠ No .next/static directory — skipping.');
}

// ── 3. Restart, then 4. prune ONLY on success ───────────────────────────────
// t_23169400: when the unit serves from the STABLE DEPLOY DIR
// (~/koralink-deploy/<app>/current → releases/<id>), the work tree is NOT
// what is served — the publish step (scripts/publish-standalone.mjs) owns the
// swap AND the restart. Restarting here would bounce the service for nothing
// (the deploy dir is untouched by this script), and pruning the WORK tree
// would delete files the deploy dir does not even use. So both the restart
// and the prune are skipped in that mode; the work tree stays a valid
// fallback copy for a rollback to the pre-migration serving model.
const servingFromDeployDir = isServingFromDeployDir();
if (noRestart) {
  console.log('⏭  KORALINK_NO_RESTART=1 set — no restart, no prune (the running process keeps its full file set).');
} else if (servingFromDeployDir) {
  console.log('ℹ  The service serves the stable deploy dir — no restart, no prune here (publish-standalone.mjs owns the swap + restart).');
} else {
  let restarted = false;
  try {
    execSync('systemctl --user restart koralink-pwa.service', { stdio: 'pipe' });
    console.log('✔ Restarted koralink-pwa.service');
    restarted = true;
  } catch {
    // Not running under systemd user services (CI / Docker / local dev), or
    // the restart failed: in BOTH cases the old tree must stay intact.
    console.log('ℹ  koralink-pwa.service not restarted (unavailable here, or restart failed) — pruning SKIPPED so the served tree stays complete.');
  }
  if (restarted) {
    // Gate prune on the new process ACTUALLY SERVING (PR-Agent r2 Important,
    // #394): a Type=simple `systemctl restart` exits 0 after fork/exec —
    // BEFORE the new server has proven it boots. Pruning the old files and
    // deleting the snapshot only once the local port answers like the app
    // does (unit: PORT=3000; / serves 200 or the locale redirect).
    // ~30s budget covers a normal boot AND a Restart=on-failure crash-loop
    // (RestartSec=5, StartLimitBurst=3 → the unit gives up within ~15s).
    // KORALINK_SYNC_HEALTH_URL overrides the target for scratch tests only.
    const healthUrl = process.env.KORALINK_SYNC_HEALTH_URL || 'http://127.0.0.1:3000/';
    const healthyCodes = new Set(['200', '302', '307', '308']);
    let serving = false;
    for (let i = 0; i < 15; i++) {
      let code = '';
      try {
        code = execSync(
          `curl -s -o /dev/null -w '%{http_code}' --max-time 3 ${healthUrl}`,
          { stdio: ['ignore', 'pipe', 'ignore'] },
        ).toString().trim();
      } catch {
        code = '';
      }
      if (healthyCodes.has(code)) {
        console.log(`✔ Health gate: ${healthUrl} answered ${code} — the new build is serving.`);
        serving = true;
        break;
      }
      console.log(`  [..] health gate try ${i + 1}/15: answered ${code || 'nothing'} — waiting 2s (new build may still be booting)`);
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
    if (serving) {
    let removed = 0;
    for (const [src, dest] of pairs) {
      const keep = new Set(relPaths(src));
      for (const rel of relPaths(dest)) {
        if (keep.has(rel)) continue;
        try {
          rmSync(join(dest, rel), { recursive: true, force: true });
          removed += 1;
        } catch {
          // a stale file we cannot delete must never fail the deploy
        }
      }
    }
    console.log(`✔ Pruned ${removed} stale file(s)/dir(s) from the standalone tree (restart succeeded).`);
    // The snapshot served its purpose — the new build is live and consistent.
    rmSync(snapshotDir, { recursive: true, force: true });
    console.log('✔ Removed .standalone-prev snapshot (clean handover — new build serves).');
    } else {
      console.log('⚠ Health gate FAILED: the restarted service never answered — pruning SKIPPED and .standalone-prev KEPT (last-good files). The unit may be crash-looping: check `journalctl --user -u koralink-pwa`.');
    }
  }
  // On a failed restart the snapshot is INTENTIONALLY kept: it is the last
  // fully-consistent copy of the served files; restore it over
  // .next/standalone/apps/player-pwa if the service needs a manual rollback.
}

console.log('✅ Standalone build assets synced.');
