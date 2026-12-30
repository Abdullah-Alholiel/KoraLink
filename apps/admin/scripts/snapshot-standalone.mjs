/**
 * Snapshot the CURRENTLY-SERVED standalone tree BEFORE `next build` wipes it.
 *
 * Mirrors apps/player-pwa/scripts/snapshot-standalone.mjs — see that file for
 * the full rationale (PR-Agent CRITICAL on t_c5024f74 PR #394: `next build`
 * wipes `.next/` — served chunks AND any in-`.next` snapshot — before
 * postbuild runs, so the snapshot must happen in prebuild, OUTSIDE `.next`).
 *
 * Served-tree layouts handled (both are served by the systemd unit):
 *   .next/standalone/apps/admin/        per-app (monorepo) layout — current
 *   .next/standalone/apps/              fallback tree (same files, one up)
 *
 * Usage: automatic via `npm run build` (prebuild). Manual:
 *   node scripts/snapshot-standalone.mjs
 */
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const adminDir = dirname(dirname(fileURLToPath(import.meta.url)));
const servedCandidates = [
  join(adminDir, '.next', 'standalone', 'apps', 'admin'),
  join(adminDir, '.next', 'standalone', 'apps'),
];
const snapshotDir = join(adminDir, '.standalone-prev');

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
console.log(`✔ Snapshotted the served tree (${servedDir.replace(adminDir + '/', '')}) to .standalone-prev — survives the build wipe.`);
