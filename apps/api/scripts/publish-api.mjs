#!/usr/bin/env node
/**
 * publish-api.mjs — publish a finished NestJS build (dist + prod deps) into a
 * STABLE DEPLOY DIR and swap it in ATOMICALLY.
 *
 * ── The problem this solves (board P2-497, run #281 live catch) ─────────────
 * deploy-staging.sh builds all three apps in the deploy worktree, but only
 * PWA/admin were published into ~/koralink-deploy/<app>/releases (the
 * t_23169400 atomic-swap pattern from PR #395/#396). The API unit served
 * /home/ubuntu/projects/koralink/apps/api/dist — the SHARED checkout — so a
 * deploy shipped API code only when someone rsynced dist by hand (run #281),
 * and with the shared checkout parked on a sibling fork, the restart would
 * have served OLD code while the merge was credited as deployed.
 *
 * The ops-scripts twin: the offsite/backup timer units ExecStart the shared
 * checkout's scripts/*.sh, so the P2-470 month-dir fix only went live when
 * the shared tree synced. deploy-staging.sh now syncs those scripts too
 * (per-file atomic rename) — see the deploy script, not this file.
 *
 * ── What this script does ───────────────────────────────────────────────────
 *   1. copies apps/api/dist + the PRODUCTION dependency subset into a NEW
 *      release dir ~/koralink-deploy/api/releases/<ts>-<sha> (never written
 *      in place — no partial-write window for the running process);
 *   2. caches the dependency copy keyed by (apps/api/package.json +
 *      root package-lock.json) sha256, so unchanged deps are a local copy
 *      instead of a fresh multi-minute tree copy;
 *   3. carries the env file INTO the release (.env.release) — the unit's
 *      EnvironmentFile resolves inside the served tree, so env follows the
 *      release, not the checkout (continuity: the previous release's file
 *      wins, then the worktree's apps/api/.env);
 *   4. migrates the systemd unit ONCE: if the live unit still points at the
 *      shared checkout, installs the repo copy (apps/api/deploy/
 *      koralink-api.service) and daemon-reloads — every later publish is
 *      pure swap;
 *   5. validates the release BEFORE it can be served (main.js + nest core +
 *      env file present);
 *   6. swaps `current` with ONE atomic rename(2); restarts the service;
 *      with a real poll loop (not a fixed wait — Reviewer A run #282: a
 *      crash at t=6s passed the old fixed wait);
 *      proves the SERVED tree via the process's own /proc cwd; rolls the
 *      symlink back if the new release never came up;
 *   7. prunes old releases, keeping the previous one for a one-command
 *      rollback.
 *
 * ── Why a timestamped release id ────────────────────────────────────────────
 * A Next build mints a unique BUILD_ID; a Nest build does not. dist content
 * is a pure function of the commit (tsc output), so `<utc-ts>-<sha12>` is
 * stable enough: re-publishing the same sha within the same minute reuses
 * the same release dir, and two deploys of one sha in different minutes get
 * two identical-content dirs (harmless; the older is pruned).
 *
 * ── Repo conventions (AGENTS.md) ────────────────────────────────────────────
 * APP-LOCAL by design (per-app Docker build context), same as
 * publish-standalone.mjs. KORALINK_NO_RESTART=1 skips the publish entirely
 * (gate/Docker build — the run-#267 lesson: a gate must never move the
 * served tree).
 *
 * Usage:
 *   node apps/api/scripts/publish-api.mjs           # publish this build
 *   node apps/api/scripts/publish-api.mjs --force   # republish same sha
 *
 * Env (all optional — the defaults are the staging VPS):
 *   KORALINK_DEPLOY_ROOT       deploy root     (default /home/ubuntu/koralink-deploy)
 *   KORALINK_REPO_ROOT         the tree the build came from (default: this script's repo)
 *   KORALINK_CANONICAL_REPO    the ONE repo allowed to publish
 *   KORALINK_SYSTEMCTL_BIN     systemctl binary (default systemctl)
 *   KORALINK_CURL_BIN          curl binary      (default curl)
 *   KORALINK_HEALTH_URL        health probe     (default http://127.0.0.1:3001/api/v1/health)
 *
 * Exit: 0 published (or deliberately skipped) · 1 publish failed (the previous
 * release is restored and keeps serving).
 */
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
    chmodSync,
    copyFileSync,
    existsSync,
    mkdirSync,
    readdirSync,
    readFileSync,
    readlinkSync,
    realpathSync,
    rmSync,
    statSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
/** apps/api/scripts → apps/api → the repo root (the DEFAULT build tree). */
const scriptAppDir = resolve(scriptDir, '..');
const defaultRepoRoot = resolve(scriptAppDir, '..', '..');
const appName = 'api';
const serviceName = 'koralink-api.service';

const repoRoot = resolve(process.env.KORALINK_REPO_ROOT || defaultRepoRoot);
const appDir = join(repoRoot, 'apps', appName);

const APP_CONFIG = {
    service: serviceName,
    // The API binds :3001 internally (the funnel :8443 is a proxy — probing
    // the loopback app port is the truth, run #8 lesson).
    healthUrl: 'http://127.0.0.1:3001/api/v1/health',
    healthNeedle: '"status":"ok"',
    unitFile: 'koralink-api.service',
    envName: '.env.release',
};

const HEALTH_ATTEMPTS = 15;
const HEALTH_WAIT_MS = 2000;

const deployRoot = resolve(process.env.KORALINK_DEPLOY_ROOT || '/home/ubuntu/koralink-deploy');
const systemctlBin = process.env.KORALINK_SYSTEMCTL_BIN || 'systemctl';
const curlBin = process.env.KORALINK_CURL_BIN || 'curl';
const healthUrl = process.env.KORALINK_HEALTH_URL || APP_CONFIG.healthUrl;
const force = process.argv.includes('--force');

const apiDeployRoot = join(deployRoot, appName);
const releasesDir = join(apiDeployRoot, 'releases');
const currentLink = join(apiDeployRoot, 'current');
const tmpLink = join(apiDeployRoot, '.current.tmp');
const depsCacheDir = join(apiDeployRoot, '.deps-cache');
/** Records the ONE repo allowed to publish into this deploy root. */
const canonicalRepoFile = join(deployRoot, '.canonical-repo');
/** Per-app marker: the watchdog skips the served-content check during a swap. */
const inProgressDir = join(deployRoot, '.in-progress');
const inProgressMarker = join(inProgressDir, appName);

const log = (msg) => console.log(msg);
const fail = (msg) => {
    console.error(`❌ ${msg}`);
    process.exit(1);
};

function run(cmd, args, opts = {}) {
    return execFileSync(cmd, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], ...opts });
}

function safeRealpath(p) {
    try {
        return realpathSync(p);
    } catch {
        return null;
    }
}

function basenameOf(p) {
    return p.split('/').filter(Boolean).pop() || '';
}

/**
 * The release the RUNNING service actually serves, read from the process's
 * own working directory (/proc/<pid>/cwd → the resolved release path). This
 * is the claim-vs-fact proof: a 200 from the health probe only says
 * "something answered"; only the process's cwd says WHICH tree it serves.
 */
function readServedRelease() {
    try {
        const mainPid = run(systemctlBin, ['--user', 'show', APP_CONFIG.service, '-p', 'MainPID', '--value']).trim();
        if (!mainPid || mainPid === '0') return null;
        const cwd = safeRealpath(`/proc/${mainPid}/cwd`);
        if (!cwd) return null;
        const marker = `${apiDeployRoot}/releases/`;
        const at = cwd.indexOf(marker);
        if (at === -1) return null;
        return cwd.slice(at + marker.length).split('/')[0] || null;
    } catch {
        return null;
    }
}

// ── 0. Guards ────────────────────────────────────────────────────────────────
// (a) KORALINK_NO_RESTART=1 → GATE build (or Docker build), not a deploy
//     build. A gate must never move the served tree (run-#267 lesson).
if (process.env.KORALINK_NO_RESTART === '1') {
    log('⏭  KORALINK_NO_RESTART=1 set — publish skipped (gate / Docker build, not a deploy build).');
    process.exit(0);
}

// (b) Canonical-path guard — a LANE worktree must never publish into the
//     shared deploy dir (a lane would ship its own build to staging). The
//     identity is the shared git common-dir: a git worktree of the canonical
//     repo shares the object store; an unrelated clone has its own.
//     The DEPLOY worktree (koralink-deploy-staging) IS a worktree of the
//     canonical repo, so the deploy passes and lanes skip.
//     PR-Agent r2 on PR #406: the file IS the authority once seeded, but an
//     unseeded deploy root must not let whichever tree publishes first
//     self-record as canonical. While unseeded, fall back to the REAL
//     /home/ubuntu/projects/koralink checkout when it exists (the operator
//     clone is canonical by definition on this VPS); a lane can only become
//     canonical explicitly via KORALINK_CANONICAL_REPO.
let canonicalRepo = process.env.KORALINK_CANONICAL_REPO || '';
if (!canonicalRepo && existsSync(canonicalRepoFile)) {
    canonicalRepo = readFileSync(canonicalRepoFile, 'utf8').trim();
}
if (!canonicalRepo) {
    const operatorClone = '/home/ubuntu/projects/koralink';
    canonicalRepo = existsSync(operatorClone) ? operatorClone : repoRoot;
}
const canonicalReal = safeRealpath(canonicalRepo) || canonicalRepo;
const repoReal = safeRealpath(repoRoot) || repoRoot;
const gitCommonDir = (p) => {
    try {
        return realpathSync(
            join(run('git', ['-C', p, 'rev-parse', '--path-format=absolute', '--git-common-dir']).trim()),
        );
    } catch {
        return null;
    }
};
const repoCommon = gitCommonDir(repoRoot);
const canonicalCommon = gitCommonDir(canonicalRepo);
const sameRepo =
    repoReal === canonicalReal ||
    (repoCommon !== null && canonicalCommon !== null && repoCommon === canonicalCommon);
if (!sameRepo) {
    log(`⏭  Not the canonical repo (${repoReal} is not ${canonicalReal}) — publish skipped.`);
    process.exit(0);
}

// (c) systemd must be reachable AND the unit must actually EXIST — otherwise
//     this is CI / Docker, where the image carries the dist instead.
//     `show --property=LoadState` exits 0 even for a missing unit — the
//     VALUE is the guard, not the exit code.
let loadState = '';
try {
    loadState = run(systemctlBin, ['--user', 'show', '--property=LoadState', APP_CONFIG.service]).trim();
} catch {
    log(`⏭  ${systemctlBin} --user is not usable here — publish skipped (CI / Docker / local dev).`);
    process.exit(0);
}
if (!/^LoadState=loaded$/m.test(loadState)) {
    log(`⏭  ${APP_CONFIG.service} is not a loaded user unit (${loadState || 'unknown'}) — publish skipped.`);
    process.exit(0);
}

const distSrc = join(appDir, 'dist');
if (!existsSync(join(distSrc, 'src', 'main.js'))) {
    fail(`No build output at ${distSrc}/src/main.js — run the API build first.`);
}

// ── 1. Release identity ─────────────────────────────────────────────────────
let sha = '';
try {
    sha = run('git', ['-C', repoRoot, 'rev-parse', '--short=12', 'HEAD']).trim();
} catch {
    sha = '';
}
const stamp = new Date()
    .toISOString()
    .replace(/[-:]/g, '')
    .replace(/\.\d+Z$/, 'Z');
// The RESOLVED path of the release currently being served (or null). Read
// BEFORE the id is minted: the --force suffix loop below must know whether
// the freshly minted id collides with the LIVE release dir (PR-Agent r4 on
// PR #406 caught the TDZ crash — the loop used to read this AFTER the loop).
const currentTarget = existsSync(currentLink) ? safeRealpath(currentLink) : null;
// Idempotency: the served release already carries this sha → nothing to do.
if (!force && currentTarget && basenameOf(currentTarget).endsWith(`-${sha || 'nosha'}`)) {
    log(`⏭  The served release already carries ${sha || 'nosha'} — nothing to publish.`);
    process.exit(0);
}
let releaseId = `${stamp}-${sha || 'nosha'}`;
// --force on the release id CURRENTLY BEING SERVED: without this, the
// rmSync below would delete the live served tree out from under the running
// process AND void the rollback target (previousTarget points at the
// destroyed dir — PR-Agent r3 on PR #406). Suffix the id until it differs,
// so the live tree stays intact and remains the rollback target.
let forceSuffix = 2;
while (currentTarget && basenameOf(currentTarget) === releaseId) {
    releaseId = `${releaseId}-r${forceSuffix}`;
    forceSuffix += 1;
}
const releaseDir = join(releasesDir, releaseId);

log(`── publishing ${appName} → ${releaseId} ──`);

// ── 2. Copy dist + prod deps into a NEW release dir ─────────────────────────
// The served tree is NEVER written in place: a release dir is built from
// scratch, so there is no partially-written window for a reader to hit.
mkdirSync(releasesDir, { recursive: true });
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(join(releaseDir, 'dist'), { recursive: true });

run('rsync', ['-a', '--delete', `${distSrc}/`, `${join(releaseDir, 'dist')}/`]);

// Dependencies: the API's runtime node_modules (workspace-local install).
// The copy is cached by the hash of (apps/api/package.json + the ROOT
// package-lock.json) — the npm workspace install derives the per-app subset
// from the root lock, so both files must key the cache. A cache hit skips
// the multi-minute tree copy; a miss seeds the cache from the worktree.
const depManifest = createHash('sha256');
depManifest.update(readFileSync(join(appDir, 'package.json')));
depManifest.update(readFileSync(join(repoRoot, 'package-lock.json')));
const depsHash = depManifest.digest('hex').slice(0, 16);
const cacheEntry = join(depsCacheDir, depsHash);
const worktreeNodeModules = join(appDir, 'node_modules');
// The workspace install usually HOISTS everything to the root node_modules
// (npm lifts packages as high as they can go; turbo builds fine with NO
// apps/api/node_modules at all — verified live on the deploy worktree).
// Node resolves upward (release/node_modules → …), so any tree that
// actually contains @nestjs/core works; prefer the app-local install when
// it exists, fall back to the root install otherwise.
const rootnodeModules = join(repoRoot, 'node_modules');
const depsSource = existsSync(join(worktreeNodeModules, '@nestjs', 'core'))
    ? worktreeNodeModules
    : existsSync(join(rootnodeModules, '@nestjs', 'core'))
      ? rootnodeModules
      : null;
if (!existsSync(join(cacheEntry, 'node_modules'))) {
    if (!depsSource) {
        fail(
            `No node_modules with @nestjs/core at ${worktreeNodeModules} or ${rootnodeModules} — install deps before publishing.`,
        );
    }
    rmSync(cacheEntry, { recursive: true, force: true });
    mkdirSync(cacheEntry, { recursive: true });
    log(
        `   seeding deps cache ${depsHash} from ${depsSource === rootnodeModules ? 'the ROOT install (hoisted workspace layout)' : 'the app-local install'} (first publish of this dependency set)…`,
    );
    run('rsync', ['-a', '--delete', `${depsSource}/`, `${join(cacheEntry, 'node_modules')}/`]);
} else {
    log(`   deps cache hit ${depsHash} — reusing the proven dependency tree.`);
}
run('rsync', ['-a', '--delete', `${join(cacheEntry, 'node_modules')}/`, `${join(releaseDir, 'node_modules')}/`]);

// ── 3. Env continuity — the env file lives IN the release ───────────────────
// Precedence: the previous release's .env.release (operator-edited values
// survive deploys) → the build tree's apps/api/.env (deploy worktree, synced
// from staging) → the shared checkout's apps/api/.env (first migration).
// Without it the unit's EnvironmentFile is empty and the API boots dead.
const prevEnv = currentTarget ? join(currentTarget, APP_CONFIG.envName) : null;
const envLooked = [prevEnv, join(appDir, '.env'), join(defaultRepoRoot, 'apps', 'api', '.env')];
const envCandidates = envLooked.filter((p) => p && existsSync(p));
if (envCandidates.length === 0) {
    fail(`No env source found (looked for ${envLooked.join(', ')}) — not swapping.`);
}
const releaseEnv = join(releaseDir, APP_CONFIG.envName);
copyFileSync(envCandidates[0], releaseEnv);
// PR-Agent r1 on PR #406: the copy lands with the process umask (0644) — the
// release carries DB/API secrets, so force 0600.
chmodSync(releaseEnv, 0o600);
log(`✔ env file: ${envCandidates[0] === prevEnv ? 'carried from the previous release' : envCandidates[0]}`);

// ── 4. One-time unit migration ──────────────────────────────────────────────
// The repo copy serves ~/koralink-deploy/api/current. If the LIVE unit still
// names the shared checkout, install the repo copy + daemon-reload BEFORE
// the swap, so the restart that follows picks the new WorkingDirectory.
const liveUnit = (() => {
    try {
        const p = run(systemctlBin, ['--user', 'show', APP_CONFIG.service, '-p', 'FragmentPath', '--value']).trim();
        return p ? readFileSync(p, 'utf8') : '';
    } catch {
        return '';
    }
})();
/** Rollback context for a failed FIRST publish (see the health-gate rollback). */
let unitMigrated = false;
let unitWasSharedCheckout = false;
let userUnitDir = null;
if (liveUnit.includes('/home/ubuntu/projects/koralink/apps/api')) {
    unitWasSharedCheckout = true;
    const repoUnit = join(appDir, 'deploy', APP_CONFIG.unitFile);
    if (!existsSync(repoUnit)) fail(`Unit migration needed but ${repoUnit} is missing.`);
    userUnitDir = dirname(
        run(systemctlBin, ['--user', 'show', APP_CONFIG.service, '-p', 'FragmentPath', '--value']).trim(),
    );
    const targetUnit = join(userUnitDir, APP_CONFIG.unitFile);
    copyFileSync(repoUnit, targetUnit);
    run(systemctlBin, ['--user', 'daemon-reload']);
    unitMigrated = true;
    log(`✔ Unit migrated → ${targetUnit} (WorkingDirectory now the deploy dir).`);
} else if (liveUnit.includes('koralink-deploy/api/current')) {
    log('   unit already serves the deploy dir — no migration needed.');
} else if (liveUnit) {
    fail(`Live unit is unrecognized (neither the shared checkout nor the deploy dir) — refusing to touch it. Inspect the unit file and update apps/api/deploy/${APP_CONFIG.unitFile} to match.`);
}
// Post-migration proof (PR-Agent r6 on PR #406): re-read the LOADED unit and
// require it to actually name the deploy dir before anything is swapped. A
// first publish whose copyFileSync landed but whose daemon-reload failed
// (or an unreadable FragmentPath) must fail loud HERE — otherwise every
// later deploy restarts the stale unit, the /proc proof returns null, gets
// "skipped", and the deploy is credited while old code serves (the exact
// run-#281 class). From this point the gate REFUSES to credit a publish
// when the loaded unit does not name the deploy dir.
const unitNow = (() => {
    try {
        const p = run(systemctlBin, ['--user', 'show', APP_CONFIG.service, '-p', 'FragmentPath', '--value']).trim();
        return p ? readFileSync(p, 'utf8') : '';
    } catch {
        return '';
    }
})();
const unitOnDeployDir = unitNow.includes('koralink-deploy/api/current');
if (unitMigrated && !unitOnDeployDir) {
    fail('Unit migration did not take effect (daemon-reload failed?) — systemd still loads the old unit; not swapping.');
}

// ── 5. Validate the release BEFORE it can be served ─────────────────────────
const required = [
    join(releaseDir, 'dist', 'src', 'main.js'),
    join(releaseDir, 'node_modules', '@nestjs', 'core'),
    join(releaseDir, APP_CONFIG.envName),
];
for (const p of required) {
    if (!existsSync(p)) {
        fail(`Release ${releaseId} is incomplete — missing ${p.replace(releaseDir, '<release>')}. Not swapping.`);
    }
}
writeFileSync(join(releaseDir, '.api-release'), `${releaseId} ${new Date().toISOString()}\n`);
log(`✔ Release validated (${required.length} required paths present).`);

// ── 6. Remember the current release (for rollback) ──────────────────────────
let previousTarget = currentTarget;
let previousLink = null;
if (existsSync(currentLink)) {
    try {
        previousLink = readlinkSync(currentLink);
    } catch {
        previousLink = null;
    }
}

// ── 7. ATOMIC swap: one rename(2) moves the served tree ─────────────────────
try {
    unlinkSync(tmpLink);
} catch {
    /* no stale temp link */
}
// symlink() creates the temp symlink; `mv -T` renames it over `current`.
// rename(2) is atomic: a reader sees the old target or the new one. -T is
// REQUIRED: without it mv would follow `current` (a symlink to a dir) and
// move the link INTO the release dir instead of replacing it.
symlinkSync(join('releases', releaseId), tmpLink);
run('mv', ['-T', tmpLink, currentLink]);
log(`✔ Swapped current → releases/${releaseId} (atomic rename).`);

// Record the canonical repo (the ONE repo allowed to publish here).
try {
    writeFileSync(canonicalRepoFile, `${canonicalReal}\n`);
} catch {
    /* non-fatal */
}

// Mark the swap window so the watchdog does not alarm on the sub-second
// restart blip.
mkdirSync(inProgressDir, { recursive: true });
writeFileSync(inProgressMarker, `${releaseId} ${new Date().toISOString()}\n`);

// ── 8. Restart + health gate (real poll loop — NOT a fixed sleep) ───────────
let serving = false;
let restartFailed = false;
try {
    run(systemctlBin, ['--user', 'restart', APP_CONFIG.service]);
    log(`✔ Restarted ${APP_CONFIG.service}`);
} catch (err) {
    // PR-Agent r5 on PR #406: a failed restart must not be silently credited
    // — if the /proc proof is ALSO unavailable (double failure), the gate
    // refuses to credit the release and rolls back.
    restartFailed = true;
    // P2-500 (Reviewer A run #282, extended run #287): the old `⚠ Could not
    // restart` line read as success. The catch stays NON-FATAL (the health
    // gate + served-tree proof own the verdict and roll back if the new
    // release never comes up) but the line must carry the greppable [FAIL].
    log(`[FAIL] restart of ${APP_CONFIG.service} failed: ${err.message}`);
    log(`       → the health gate + served-tree proof now decide whether the swap sticks (they roll back if the new release never comes up).`);
}
// Stabilization (PR-Agent r2 on PR #406): the FIRST ok is NOT the verdict —
// the exact crash class this gate exists for (Reviewer A's crash-at-t=6s)
// answers once, then dies. Require three consecutive ok probes (3s apart)
// before the release is credited; any miss resets the streak, re-enters the
// wait loop, and ultimately triggers the rollback below.
let okStreak = 0;
for (let i = 0; i < HEALTH_ATTEMPTS && okStreak < 3; i++) {
    let body = '';
    try {
        body = run(curlBin, ['-s', '--max-time', '3', healthUrl]).trim();
    } catch {
        body = '';
    }
    if (body.includes(APP_CONFIG.healthNeedle)) {
        okStreak += 1;
        if (okStreak < 3) {
            log(`   [ok] health probe ${okStreak}/3 — stabilizing…`);
            await new Promise((r) => setTimeout(r, 3000));
            continue;
        }
        log(`✔ Health gate: ${healthUrl} answered ok ×3 — the new release is serving.`);
        serving = true;
        break;
    }
    if (okStreak > 0) log('   [..] health probe failed mid-streak — restarting the stabilization count');
    okStreak = 0;
    log(`   [..] health gate try ${i + 1}/${HEALTH_ATTEMPTS}: ${body ? body.slice(0, 80) : 'nothing'} — waiting 2s`);
    await new Promise((r) => setTimeout(r, HEALTH_WAIT_MS));
}

// Prove the SERVED tree IS the new release — a health probe alone only
// proves "something answered" (the 2026-12-16 outage class: probes green,
// served content stale/wrong).
if (serving) {
    const servedRelease = readServedRelease();
    if (servedRelease && servedRelease !== releaseId) {
        log(`⚠ The service answered but its working directory resolves to ${servedRelease}, not ${releaseId}.`);
        serving = false;
    } else if (servedRelease) {
        log(`✔ Served-tree proof: the process runs from releases/${releaseId}.`);
    } else {
        log('   (could not read the process working directory — served-tree proof skipped)');
        // Double-failure guard (PR-Agent r5+r6 on PR #406): a skipped proof is
        // acceptable only when the restart succeeded AND the loaded unit is
        // the deploy-dir unit. A failed restart, or a unit that still serves
        // the shared checkout, means nothing says the new tree is being
        // served — never credit.
        if (restartFailed || !unitOnDeployDir) {
            log('⚠ The restart failed OR the loaded unit does not serve the deploy dir — not crediting.');
            serving = false;
        }
    }
}

// ── 9. Roll back if the new release never answered ──────────────────────────
if (!serving) {
    console.error('⚠ Health gate FAILED — rolling back to the previous release.');
    try {
        if (previousTarget || previousLink) {
            try {
                unlinkSync(tmpLink);
            } catch {
                /* no stale temp link */
            }
            // Restore the SAME relative form the normal swap writes.
            const restoreTarget = previousLink || previousTarget;
            symlinkSync(restoreTarget, tmpLink);
            run('mv', ['-T', tmpLink, currentLink]);
            log(`✔ Rolled back current → ${restoreTarget}`);
            try {
                run(systemctlBin, ['--user', 'restart', APP_CONFIG.service]);
            } catch {
                /* the old process may still be running */
            }
        } else if (unitMigrated && unitWasSharedCheckout) {
            // First-ever publish (no previous release): restore the OLD serving
            // posture — this publish migrated the unit off the shared checkout,
            // so without this `current` would stay pointed at the broken release
            // while the exit text claims "the previous release keeps serving"
            // (PR-Agent r4 on PR #406).
            const oldUnit = join(appDir, 'deploy', 'koralink-api.shared-checkout.service');
            copyFileSync(oldUnit, join(userUnitDir, APP_CONFIG.unitFile));
            run(systemctlBin, ['--user', 'daemon-reload']);
            run(systemctlBin, ['--user', 'restart', APP_CONFIG.service]);
            log('✔ Restored the shared-checkout unit (pre-migration posture).');
        } else {
            console.error('❌ No previous release exists to roll back to.');
        }
    } catch (rollbackErr) {
        // PR-Agent r5 on PR #406: a crash inside the rollback must never skip
        // the marker cleanup — the watchdog's served-content check stays
        // suppressed for as long as the marker exists.
        console.error(`❌ Rollback itself failed: ${rollbackErr.message}`);
    }
    // P2-501 (Reviewer A run #283): PROVE the rollback actually left a live
    // unit — a failed rollback must not exit claiming "the previous release
    // keeps serving". is-active exits non-zero on inactive/failed, which makes
    // run() THROW — the error still carries .stdout, so parse the true unit
    // state from it instead of collapsing every non-active state into a
    // generic message (PR-Agent r1 on PR #409: dead else-branch).
    let unitState = '';
    try {
        unitState = run(systemctlBin, ['--user', 'is-active', APP_CONFIG.service]).trim();
    } catch (proofErr) {
        unitState = String(proofErr.stdout || '').trim() || 'unknown';
    }
    if (unitState === 'active') {
        log(`✔ Rollback proof: ${APP_CONFIG.service} is active on the previous release.`);
    } else {
        console.error(`❌ Rollback proof FAILED: ${APP_CONFIG.service} reports "${unitState}" — the previous release is NOT serving.`);
    }
    try {
        unlinkSync(inProgressMarker);
    } catch {
        /* marker may not exist */
    }
    fail(`Publish of ${releaseId} did not come up — the previous release keeps serving.`);
}

// ── 10. Prune old releases (keep current + previous for rollback) ───────────
try {
    const releases = readdirSync(releasesDir)
        .filter((n) => n !== releaseId)
        .sort()
        .reverse();
    const keep = new Set([releaseId]);
    if (previousTarget) keep.add(basenameOf(previousTarget));
    let removed = 0;
    for (const name of releases) {
        if (keep.has(name)) continue;
        rmSync(join(releasesDir, name), { recursive: true, force: true });
        removed += 1;
    }
    if (removed > 0) log(`✔ Pruned ${removed} old release(s) (kept: ${[...keep].join(', ')}).`);
} catch (err) {
    log(`⚠ Prune step failed (non-fatal): ${err.message}`);
}
// Keep the deps cache to the 2 most recent entries (each ~250MB for the API).
// Order by mtime (hash names are not ordered by recency) and ALWAYS keep the
// entry this publish just used (PR-Agent r1 on PR #406: a lexicographic sort
// could prune the active hash and force a full reseed next publish).
try {
    const entries = readdirSync(depsCacheDir)
        .map((name) => ({ name, mtime: statSync(join(depsCacheDir, name)).mtimeMs }))
        .sort((a, b) => b.mtime - a.mtime)
        .map((e) => e.name)
        .filter((name) => name !== depsHash);
    for (const stale of entries.slice(1)) {
        rmSync(join(depsCacheDir, stale), { recursive: true, force: true });
    }
} catch {
    /* cache dir may not exist yet */
}

try {
    unlinkSync(inProgressMarker);
} catch {
    /* marker may not exist */
}

log(`✅ Published ${appName} ${releaseId}.`);
