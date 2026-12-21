#!/usr/bin/env node
/**
 * publish-standalone.mjs — publish a finished Next.js standalone build into a
 * STABLE DEPLOY DIR and swap it in ATOMICALLY.
 *
 * ── The problem this solves (kanban t_23169400 — the residual PR-Agent r3
 * IMPORTANT finding on PR #394 / parent t_c5024f74) ─────────────────────────
 * Until now the systemd units served the standalone tree DIRECTLY OUT OF THE
 * WORK TREE:
 *
 *   WorkingDirectory=/home/ubuntu/projects/koralink/apps/player-pwa/.next/standalone/apps/player-pwa
 *
 * `next build` wipes `.next/` at build start. The running server therefore
 * lost its client chunks for the WHOLE build window — every
 * `/_next/static/*.js` URL the running process could still serve 404'd. That
 * is exactly the 2026-12-16 staging outage class (a dead login page for 35h
 * while every health probe called the service healthy).
 *
 * PR #394 shipped prebuild-snapshot + postbuild-restore, which closes the
 * AFTER-build window only. Hooks alone CANNOT close the DURING-build window:
 * the served tree IS the tree being wiped.
 *
 * ── The fix ─────────────────────────────────────────────────────────────────
 * The served tree moves OUT of the work tree into a stable deploy dir that no
 * build ever writes to:
 *
 *   ~/koralink-deploy/<app>/
 *     releases/<release-id>/     one immutable copy per publish
 *     current -> releases/<id>   the symlink the systemd unit serves
 *
 * A build only ever touches the work tree. Publishing then:
 *   1. rsyncs the finished standalone tree into a NEW release dir (the served
 *      tree is never written in place — no partial-write window);
 *   2. validates the release (server.js + BUILD_ID + client chunks + next);
 *   3. swaps `current` with ONE atomic rename(2) — a reader sees either the
 *      old release or the new one, never a half-written tree;
 *   4. restarts the service, which resolves the symlink to the new release;
 *   5. health-gates the new process AND proves it really serves the new
 *      release (the process's own cwd), rolling back if it does not;
 *   6. prunes old releases, keeping the previous one for a one-command
 *      rollback.
 *
 * During a build the served tree is not touched at all, so every chunk URL
 * keeps answering 200 for the whole build window.
 *
 * ── Why the old process keeps serving across the swap ──────────────────────
 * Node resolves the main module through the symlink at START, so the old
 * process keeps its REAL path (releases/<old-id>/...) and keeps serving the
 * old release — which stays on disk until the new process is proven healthy.
 *
 * ── Idempotency ────────────────────────────────────────────────────────────
 * The release id is derived from the build's BUILD_ID, so re-running the
 * publish for the same build re-uses the same release dir instead of piling
 * up identical copies. A build whose BUILD_ID already matches the served
 * release is a no-op (no copy, no swap, no restart).
 *
 * ── Repo conventions (AGENTS.md) ────────────────────────────────────────────
 * This script is APP-LOCAL on purpose: the Docker build context is per-app
 * (apps/player-pwa), so a repo-root script would not exist inside the image.
 * The Docker build sets KORALINK_NO_RESTART=1, which skips the publish
 * entirely (the Dockerfile copies the standalone tree into the image).
 *
 * Usage:
 *   node scripts/publish-standalone.mjs            # publish this app's build
 *   node scripts/publish-standalone.mjs --force    # republish even if the
 *                                                 # BUILD_ID is unchanged
 *
 * Env (all optional — the defaults are the staging VPS):
 *   KORALINK_DEPLOY_ROOT     deploy root           (default /home/ubuntu/koralink-deploy)
 *   KORALINK_REPO_ROOT       the tree the build came from (default: this script's repo)
 *   KORALINK_CANONICAL_REPO  the ONE repo allowed to publish
 *                             (default: the recorded canonical repo, else this repo)
 *   KORALINK_SYSTEMCTL_BIN   systemctl binary      (default systemctl)
 *   KORALINK_CURL_BIN        curl binary           (default curl)
 *   KORALINK_HEALTH_URL      health probe URL      (default per app)
 *   KORALINK_PUBLISH_SKIP_RESTART=1  swap the symlink but do NOT restart the
 *                             service (the caller owns the restart order AND the
 *                             health gate — a SKIP_RESTART publish is NOT proven
 *                             serving until the caller health-gates it)
 *
 * Exit: 0 published (or deliberately skipped) · 1 publish failed (the previous
 * release is restored and keeps serving).
 */
import { execFileSync } from 'node:child_process';
import {
    existsSync,
    mkdirSync,
    readdirSync,
    readlinkSync,
    readFileSync,
    realpathSync,
    rmSync,
    symlinkSync,
    unlinkSync,
    writeFileSync,
} from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const scriptDir = dirname(fileURLToPath(import.meta.url));
/** apps/<app>/scripts → the app dir → the repo root (the DEFAULT build tree). */
const scriptAppDir = resolve(scriptDir, '..');
const defaultRepoRoot = resolve(scriptAppDir, '..', '..');
/** The app this script belongs to — the script is APP-LOCAL by design. */
const appName = basenameOf(scriptAppDir);

const repoRoot = resolve(process.env.KORALINK_REPO_ROOT || defaultRepoRoot);
/**
 * The app directory to publish FROM. Normally the same tree the script lives
 * in; KORALINK_REPO_ROOT lets an operator publish a build that was produced
 * in a DIFFERENT checkout (the canonical staging tree) — the app NAME always
 * comes from the script's own location, so the two can never mismatch.
 */
const appDir = join(repoRoot, 'apps', appName);

/** Per-app deployment facts (ports mirror the systemd units). */
const APP_CONFIG = {
    'player-pwa': {
        service: 'koralink-pwa.service',
        healthUrl: 'http://127.0.0.1:3000/',
    },
    admin: {
        service: 'koralink-admin.service',
        healthUrl: 'http://127.0.0.1:3002/login',
    },
};

const HEALTHY_CODES = new Set(['200', '302', '307', '308']);
const HEALTH_ATTEMPTS = 15;
const HEALTH_WAIT_MS = 2000;

function basenameOf(p) {
    return p.split('/').filter(Boolean).pop() || '';
}

const appConfig = APP_CONFIG[appName];
if (!appConfig) {
    console.error(`❌ Unknown app "${appName}" — expected one of: ${Object.keys(APP_CONFIG).join(', ')}`);
    process.exit(1);
}
const force = process.argv.includes('--force');

const deployRoot = resolve(process.env.KORALINK_DEPLOY_ROOT || '/home/ubuntu/koralink-deploy');
const systemctlBin = process.env.KORALINK_SYSTEMCTL_BIN || 'systemctl';
const curlBin = process.env.KORALINK_CURL_BIN || 'curl';
const healthUrl = process.env.KORALINK_HEALTH_URL || appConfig.healthUrl;
const skipRestart = process.env.KORALINK_PUBLISH_SKIP_RESTART === '1';

/** The app's path INSIDE the standalone tree (monorepo layout). */
const standaloneAppPath = join('apps', appName);
const standaloneRoot = join(appDir, '.next', 'standalone');

/** The deploy dir the systemd unit serves: ~/koralink-deploy/<app>/current. */
const appDeployRoot = join(deployRoot, appName);
const releasesDir = join(appDeployRoot, 'releases');
const currentLink = join(appDeployRoot, 'current');
const tmpLink = join(appDeployRoot, '.current.tmp');
/** Records the ONE repo allowed to publish into this deploy root. */
const canonicalRepoFile = join(deployRoot, '.canonical-repo');
/** Per-app marker: the watchdog skips the chunk check during a swap. */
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

/**
 * The release id the RUNNING service actually serves, read from the process's
 * own working directory (/proc/<pid>/cwd → the resolved release path). This
 * is the claim-vs-fact proof: a 200 from the health probe only says
 * "something answered"; only the process's cwd says WHICH tree it serves.
 * Returns null when it cannot be determined (no /proc, no unit).
 */
function readServedRelease() {
    try {
        const mainPid = run(systemctlBin, ['--user', 'show', appConfig.service, '-p', 'MainPID', '--value']).trim();
        if (!mainPid || mainPid === '0') return null;
        const cwd = safeRealpath(`/proc/${mainPid}/cwd`);
        if (!cwd) return null;
        // .../koralink-deploy/<app>/releases/<release-id>/apps/<app>
        const marker = `${appDeployRoot}/releases/`;
        const at = cwd.indexOf(marker);
        if (at === -1) return null;
        const rest = cwd.slice(at + marker.length);
        return rest.split('/')[0] || null;
    } catch {
        return null;
    }
}

// ── 0. Guards ────────────────────────────────────────────────────────────────
// (a) KORALINK_NO_RESTART=1 → this is a GATE build (or a Docker build), not a
//     deploy build. A gate build must never move the served tree (the
//     run-#267 lesson: a gate that restarts services ships whatever the dirty
//     tree happens to contain).
if (process.env.KORALINK_NO_RESTART === '1') {
    log('⏭  KORALINK_NO_RESTART=1 set — publish skipped (gate / Docker build, not a deploy build).');
    process.exit(0);
}

// (b) Canonical-path guard. A build in a LANE worktree or any other clone
//     must never publish into the shared deploy dir (the lane would ship its
//     own build to staging). The build tree must live under the canonical repo.
//
//     The canonical repo is: KORALINK_CANONICAL_REPO if set, else the repo
//     recorded in the deploy root (written on the first publish from the real
//     checkout), else this repo.
let canonicalRepo = process.env.KORALINK_CANONICAL_REPO || '';
if (!canonicalRepo && existsSync(canonicalRepoFile)) {
    canonicalRepo = readFileSync(canonicalRepoFile, 'utf8').trim();
}
if (!canonicalRepo) canonicalRepo = repoRoot;
const canonicalReal = safeRealpath(canonicalRepo) || canonicalRepo;
const repoReal = safeRealpath(repoRoot) || repoRoot;
// The build tree must be the canonical repo ITSELF or a git WORKTREE of it
// (the staging deploy runs from a worktree: /home/ubuntu/worktrees/koralink-staging).
// A git worktree shares the canonical repo's object store, so the reliable
// identity is the repo's own `git rev-parse --git-common-dir`, which resolves
// to the SAME directory for the canonical checkout and for every worktree of
// it — while an unrelated clone has its own.
const gitCommonDir = (p) => {
    try {
        return realpathSync(join(run('git', ['-C', p, 'rev-parse', '--path-format=absolute', '--git-common-dir']).trim()));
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

// (c) systemd must be reachable AND the unit must actually EXIST —
//     otherwise this is CI / Docker, where the standalone tree is copied
//     into the image by the Dockerfile instead.
//     NOTE: `systemctl --user show --property=LoadState <unit>` exits 0 even
//     for a unit that does not exist (it prints LoadState=not-found), so the
//     exit code alone is NOT a usable guard — the VALUE is.
let loadState = '';
try {
    loadState = run(systemctlBin, ['--user', 'show', '--property=LoadState', appConfig.service]).trim();
} catch {
    log(`⏭  ${systemctlBin} --user is not usable here — publish skipped (CI / Docker / local dev).`);
    process.exit(0);
}
if (!/^LoadState=loaded$/m.test(loadState)) {
    log(`⏭  ${appConfig.service} is not a loaded user unit (${loadState || 'unknown'}) — publish skipped.`);
    process.exit(0);
}

if (!existsSync(standaloneRoot)) {
    fail(`No standalone output at ${standaloneRoot} — run \`next build\` first.`);
}

// ── 1. Release identity (BUILD_ID → stable, idempotent release id) ──────────
const buildIdPath = join(standaloneRoot, standaloneAppPath, '.next', 'BUILD_ID');
if (!existsSync(buildIdPath)) fail(`No BUILD_ID at ${buildIdPath} — the build output is incomplete.`);
const buildId = readFileSync(buildIdPath, 'utf8').trim();
if (!buildId) fail('The build output has an empty BUILD_ID.');

let sha = '';
try {
    sha = run('git', ['-C', repoRoot, 'rev-parse', '--short=12', 'HEAD']).trim();
} catch {
    sha = '';
}
const releaseId = `${buildId}-${sha || 'nosha'}`;
const releaseDir = join(releasesDir, releaseId);

// Idempotency: the same BUILD_ID already served → nothing to do.
const currentTarget = existsSync(currentLink) ? safeRealpath(currentLink) : null;
if (!force && currentTarget && basenameOf(currentTarget) === releaseId) {
    log(`⏭  The served release is already ${releaseId} — nothing to publish.`);
    process.exit(0);
}

log(`── publishing ${appName} → ${releaseId} ──`);

// ── 2. Copy the finished build into a NEW release dir ───────────────────────
// The served tree is NEVER written in place: a release dir is built from
// scratch, so there is no partially-written window for a reader to hit.
mkdirSync(releasesDir, { recursive: true });
rmSync(releaseDir, { recursive: true, force: true });
mkdirSync(releaseDir, { recursive: true });

// The standalone tree does NOT carry public/ or .next/static/ — the sync
// script adds those. They are excluded from the copy and overlaid fresh
// below, so a release can never inherit stale files from a previous build
// (the postbuild restore puts the OLD chunks back into the work tree for the
// work-tree fallback path — a release must not carry them).
run('rsync', [
    '-a',
    '--delete',
    `--exclude=/${standaloneAppPath}/public/`,
    `--exclude=/${standaloneAppPath}/.next/static/`,
    `${standaloneRoot}/`,
    `${releaseDir}/`,
]);

// Fresh client assets (JS/CSS chunks) + fresh public/ (icons, sw.js).
const staticSrc = join(appDir, '.next', 'static');
if (!existsSync(staticSrc)) fail(`No .next/static in ${appDir} — the build produced no client assets.`);
const staticDst = join(releaseDir, standaloneAppPath, '.next', 'static');
mkdirSync(staticDst, { recursive: true });
run('rsync', ['-a', '--delete', `${staticSrc}/`, `${staticDst}/`]);

const publicSrc = join(appDir, 'public');
if (existsSync(publicSrc)) {
    const publicDst = join(releaseDir, standaloneAppPath, 'public');
    mkdirSync(publicDst, { recursive: true });
    run('rsync', ['-a', '--delete', `${publicSrc}/`, `${publicDst}/`]);
} else {
    log('   (no public/ directory — skipped)');
}

// ── 3. Validate the release BEFORE it can be served ─────────────────────────
const required = [
    join(releaseDir, standaloneAppPath, 'server.js'),
    join(releaseDir, standaloneAppPath, '.next', 'BUILD_ID'),
    join(releaseDir, standaloneAppPath, '.next', 'static'),
    join(releaseDir, 'node_modules', 'next'),
];
for (const p of required) {
    if (!existsSync(p)) {
        fail(
            `Release ${releaseId} is incomplete — missing ${p.replace(releaseDir, '<release>')}. Not swapping.`,
        );
    }
}
const releaseBuildId = readFileSync(join(releaseDir, standaloneAppPath, '.next', 'BUILD_ID'), 'utf8').trim();
if (releaseBuildId !== buildId) {
    fail(`Release BUILD_ID mismatch (${releaseBuildId} ≠ ${buildId}) — not swapping.`);
}
log(`✔ Release validated (${required.length} required paths present).`);

// ── 4. Remember the current release (for rollback) ──────────────────────────
// previousTarget = the RESOLVED path of the release being served now.
// previousLink  = the symlink's own target, so the rollback can restore the
//                 SAME relative form the normal swap writes (a relative link
//                 survives a moved deploy root; an absolute one does not).
let previousTarget = currentTarget;
let previousLink = null;
if (existsSync(currentLink)) {
    try {
        previousLink = readlinkSync(currentLink);
    } catch {
        previousLink = null;
    }
}

// ── 5. ATOMIC swap: one rename(2) moves the served tree ─────────────────────
mkdirSync(deployRoot, { recursive: true });
try {
    unlinkSync(tmpLink);
} catch {
    /* no stale temp link */
}
// symlink() creates the temp symlink; `mv -T` then renames it over `current`.
// rename(2) is atomic: a reader either sees the old target or the new one.
// -T is REQUIRED: without it mv would follow `current` (a symlink to a dir)
// and move the link INTO the release dir instead of replacing it.
symlinkSync(join('releases', releaseId), tmpLink);
// P2-501 (Reviewer A run #282): write the marker BEFORE the rename — the old
// order left a sub-second window where the swap had happened but the watchdog
// was not yet suppressed (false-alarm window). If the rename itself fails we
// clean the marker up below, so the watchdog suppression never outlives the
// swap it exists to excuse.
mkdirSync(inProgressDir, { recursive: true });
writeFileSync(inProgressMarker, `${releaseId} ${new Date().toISOString()}\n`);
try {
    run('mv', ['-T', tmpLink, currentLink]);
} catch (swapErr) {
    try {
        unlinkSync(inProgressMarker);
    } catch {
        /* marker may not exist */
    }
    throw swapErr;
}
log(`✔ Swapped current → releases/${releaseId} (atomic rename).`);

// Record the canonical repo (the ONE repo allowed to publish here).
try {
    writeFileSync(canonicalRepoFile, `${canonicalReal}\n`);
} catch {
    /* non-fatal */
}

// The marker was written BEFORE the swap above (P2-501) — nothing to do here.

// ── 6. Restart + health gate ────────────────────────────────────────────────
let serving = false;
if (skipRestart) {
    log('⏭  KORALINK_PUBLISH_SKIP_RESTART=1 — not restarting the service (the caller owns the restart order).');
    serving = true;
} else {
    try {
        run(systemctlBin, ['--user', 'restart', appConfig.service]);
        log(`✔ Restarted ${appConfig.service}`);
    } catch (err) {
        // P2-500 (Reviewer A run #282): the old `⚠ Could not restart` line read
        // as success. The catch stays NON-FATAL (the health gate + served-tree
        // proof below own the verdict and roll back if the new release never
        // comes up) but the line must carry the greppable [FAIL] marker.
        log(`[FAIL] restart of ${appConfig.service} failed: ${err.message}`);
        log(`       → the health gate + served-tree proof now decide whether the swap sticks (they roll back if the new release never comes up).`);
    }
    for (let i = 0; i < HEALTH_ATTEMPTS; i++) {
        let code = '';
        try {
            code = run(curlBin, ['-s', '-o', '/dev/null', '-w', '%{http_code}', '--max-time', '3', healthUrl]).trim();
        } catch {
            code = '';
        }
        if (HEALTHY_CODES.has(code)) {
            log(`✔ Health gate: ${healthUrl} answered ${code} — the new release is serving.`);
            serving = true;
            break;
        }
        log(`   [..] health gate try ${i + 1}/${HEALTH_ATTEMPTS}: answered ${code || 'nothing'} — waiting 2s`);
        await new Promise((r) => setTimeout(r, HEALTH_WAIT_MS));
    }

    // Prove the SERVED tree IS the new release — a health probe alone only
    // proves "something answered". The unit's WorkingDirectory is the
    // `current` symlink, so the running process's cwd (via /proc) is the
    // resolved release path. If it still points at the old release, the
    // restart did not pick up the swap and the publish must not be claimed
    // as done (this is the claim-vs-fact check the 2026-12-16 outage class
    // demands: the probe was green while the served chunks were gone).
    if (serving) {
        const servedRelease = readServedRelease();
        if (servedRelease && servedRelease !== releaseId) {
            log(`⚠ The service answered but its working directory resolves to ${servedRelease}, not ${releaseId}.`);
            serving = false;
        } else if (servedRelease) {
            log(`✔ Served-tree proof: the process runs from releases/${releaseId}.`);
        } else {
            log('   (could not read the process working directory — served-tree proof skipped)');
        }
    }
}

// ── 7. Roll back if the new release never answered ──────────────────────────
if (!serving) {
    console.error('⚠ Health gate FAILED — rolling back to the previous release.');
    if (previousTarget) {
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
            run(systemctlBin, ['--user', 'restart', appConfig.service]);
        } catch {
            /* the old process may still be running */
        }
    } else {
        console.error('❌ No previous release to roll back to.');
    }
    try {
        unlinkSync(inProgressMarker);
    } catch {
        /* marker may not exist */
    }
    fail(`Publish of ${releaseId} did not come up — the previous release keeps serving.`);
}

// ── 8. Prune old releases (keep the current one + the previous for rollback) ─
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

try {
    unlinkSync(inProgressMarker);
} catch {
    /* marker may not exist */
}

log(`✅ Published ${appName} ${releaseId}.`);
