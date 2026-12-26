/**
 * Snapshot the CURRENTLY-SERVED standalone tree BEFORE `next build` wipes it.
 *
 * Wired as the npm `prebuild` hook. `next build` clears `.next/` (except
 * `.next/cache`) at build start — which deletes the previously-synced chunks
 * the running systemd process is still serving (PR-Agent CRITICAL on
 * t_c5024f74 PR #394: a snapshot taken in postbuild is already too late, and
 * one stored INSIDE `.next` is wiped together with the build).
 *
 * So: prebuild copies `public/` + `.next/static/` out of the served standalone
 * tree into `<app>/.standalone-prev/` (OUTSIDE `.next`, survives the wipe).
 * postbuild (`sync-standalone.mjs`) then RESTORES those files into the fresh
 * standalone tree before its additive sync — the running process's URLs keep
 * resolving across the entire build window.
 *
 * Served-tree layouts handled (both are served by the systemd unit):
 *   .next/standalone/apps/player-pwa/   per-app (monorepo) layout — current
 *   .next/standalone/apps/              fallback tree (same files, one up)
 *
 * Skips silently when there is nothing served to snapshot (fresh clone, CI,
 * Docker — the normal path of every first build).
 *
 * Usage: automatic via `npm run build` (prebuild). Manual:
 *   node scripts/snapshot-standalone.mjs
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const pwaDir = dirname(dirname(fileURLToPath(import.meta.url)));
const servedCandidates = [
  join(pwaDir, '.next', 'standalone', 'apps', 'player-pwa'),
  join(pwaDir, '.next', 'standalone', 'apps'),
];
const snapshotDir = join(pwaDir, '.standalone-prev');

const servedDir = servedCandidates.find(existsSync);
if (!servedDir) {
  console.log('ℹ No served standalone tree found — nothing to snapshot (fresh clone / CI / Docker).');
  process.exit(0);
}

// Replace any previous snapshot wholesale: it is regenerated from the tree
// being served RIGHT NOW, which is always the freshest last-good state.
rmSync(snapshotDir, { recursive: true, force: true });
for (const rel of ['public', join('.next', 'static')]) {
  const src = join(servedDir, rel);
  if (!existsSync(src)) continue;
  const dst = join(snapshotDir, rel);
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst, { recursive: true });
}
console.log(`✔ Snapshotted the served tree (${servedDir.replace(pwaDir + '/', '')}) to .standalone-prev — survives the build wipe.`);
