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
 * KORALINK_NO_RESTART=1 — `.next/standalone` was WIPED and re-synced with the
 * NEW build's chunks while the OLD process (started days earlier) kept serving
 * HTML that referenced the DELETED old chunk files. Login was dead ~35h; every
 * HTTP health probe stayed green throughout.
 *
 * The order here closes that class at the root — files are never deleted
 * while the process serving them may still be alive:
 *
 *   1. SNAPSHOT (always): the currently-served tree's static/public dirs are
 *      snapshotted to `.next/standalone-prev` BEFORE anything else — insurance
 *      for the failed-build case (`next build` wipes the tree and a crashed
 *      build never reaches postbuild; the snapshot is the last good tree).
 *   2. ADDITIVE SYNC (always): new files are copied IN; nothing is deleted.
 *      The old process's URLs keep resolving; the new files wait next to them.
 *   3. RESTART (only without KORALINK_NO_RESTART=1): the new process comes up
 *      serving the new URLs.
 *   4. PRUNE (only after a SUCCESSFUL restart): files that the new build no
 *      longer has are deleted from the standalone tree. On restart FAILURE
 *      nothing is pruned — the old process keeps serving a complete tree.
 *
 * Usage (from apps/player-pwa):
 *   node scripts/sync-standalone.mjs                              # sync + restart + prune
 *   KORALINK_NO_RESTART=1 node scripts/sync-standalone.mjs        # additive sync only
 */
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const pwaDir = dirname(dirname(fileURLToPath(import.meta.url)));
const standaloneDir = join(pwaDir, '.next', 'standalone', 'apps', 'player-pwa');
const snapshotDir = join(pwaDir, '.next', 'standalone-prev');
const noRestart = process.env.KORALINK_NO_RESTART === '1';

if (!existsSync(join(pwaDir, '.next', 'standalone'))) {
  console.error('❌ No .next/standalone output found. Run `next build` first.');
  process.exit(1);
}

const norm = (p) => p.replaceAll('\\', '/');

// Files/dirs under `dir` as normalized relative paths (recursive).
const relPaths = (dir) => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(norm) : []);

// ── 1. Snapshot the currently-served tree (BEFORE anything touches it) ──────
for (const rel of ['public', join('.next', 'static')]) {
  const prev = join(standaloneDir, rel);
  const snap = join(snapshotDir, rel);
  if (existsSync(prev)) {
    rmSync(snap, { recursive: true, force: true });
    mkdirSync(dirname(snap), { recursive: true });
    cpSync(prev, snap, { recursive: true });
  }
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
if (noRestart) {
  console.log('⏭  KORALINK_NO_RESTART=1 set — additive sync only, no restart, no prune (the running process keeps its full file set).');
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
    if (existsSync(snapshotDir)) {
      rmSync(snapshotDir, { recursive: true, force: true });
      console.log('✔ Removed standalone-prev snapshot (clean handover — new build serves).');
    }
  }
  // On a failed restart the snapshot is INTENTIONALLY kept: it is the last
  // fully-consistent tree; restore it over .next/standalone/apps/player-pwa
  // if the service needs a manual rollback.
}

console.log('✅ Standalone build assets synced.');
