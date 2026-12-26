/**
 * P2-497 (run #282) — the API publish + ops-scripts sync tripwire.
 *
 * These pins are STATIC (readFileSync source assertions) following the
 * offsite-sharded-push.spec.ts convention: they fail the gate if a future
 * edit re-opens the gap this item closed. The live behaviors themselves were
 * proven on the VPS (see kanban/RUNS/ run #282): the deploy published a real
 * API release through the new path with the served-tree /proc proof green,
 * and the scripts sync landed cmp+bash-n verified copies in the shared
 * checkout.
 *
 * The regression class being pinned shut:
 *  - deploy-staging.sh STEP 6 used to `systemctl --user restart koralink-api`
 *    while the deploy NEVER updated the tree that unit serves (the shared
 *    checkout's apps/api/dist) — a deploy shipped API code only via manual
 *    rsync (run #281 live catch), and a `sleep 4` could not catch a crash at
 *    t=6s (Reviewer A run #282).
 *  - The backup/offsite timer units ExecStart the SHARED checkout's scripts,
 *    so merged script fixes only went live when the shared tree synced by
 *    hand (the P2-470 month-dir fix sat un-synced for 3 days).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const ROOT = join(__dirname, '..', '..', '..', '..');
const DEPLOY = readFileSync(join(ROOT, 'scripts', 'deploy-staging.sh'), 'utf8');
const PUBLISH = readFileSync(join(ROOT, 'apps', 'api', 'scripts', 'publish-api.mjs'), 'utf8');
const UNIT = readFileSync(join(ROOT, 'apps', 'api', 'deploy', 'koralink-api.service'), 'utf8');
const PWA_PUBLISH = readFileSync(
    join(ROOT, 'apps', 'player-pwa', 'scripts', 'publish-standalone.mjs'),
    'utf8',
);
const ADMIN_PUBLISH = readFileSync(
    join(ROOT, 'apps', 'admin', 'scripts', 'publish-standalone.mjs'),
    'utf8',
);

describe('P2-497 deploy publishes the API + syncs ops scripts', () => {
  it('deploy-staging.sh publishes the API through publish-api.mjs', () => {
    expect(DEPLOY).toContain('node apps/api/scripts/publish-api.mjs');
  });

  it('the API publish runs AFTER the DB migration and BEFORE the service verification', () => {
    // Order contract: migrate (STEP 4) < publish (STEP 5) < verify (STEP 6).
    const migrateAt = DEPLOY.indexOf('node scripts/migrate-vps.mjs');
    const publishAt = DEPLOY.indexOf('publish-api.mjs');
    const verifyAt = DEPLOY.indexOf('STEP 6: verify the three services');
    expect(migrateAt).toBeGreaterThan(-1);
    expect(publishAt).toBeGreaterThan(migrateAt);
    expect(verifyAt).toBeGreaterThan(publishAt);
  });

  it('no bare API restart remains in the deploy script (the served tree moves inside publish-api.mjs)', () => {
    expect(DEPLOY).not.toMatch(/systemctl --user restart koralink-api/);
  });

  it('no fixed sleep before the service verification (crash-at-t=6s class, Reviewer A run #282)', () => {
    expect(DEPLOY).not.toMatch(/^sleep 4$/m);
  });

  it('the deploy worktree syncs the timer-exec scripts into the shared checkout', () => {
    for (const f of ['db-backup.sh', 'db-backup-prod.sh', 'db-offsite-push.sh', 'uploads-offsite-push.sh']) {
      expect(DEPLOY).toContain(f);
    }
  });

  it('the scripts sync lands each file via atomic rename with ALL checks pre-rename', () => {
    // mv -T over the destination = rename(2): a timer firing mid-write can
    // never exec a half-written script. bash -n AND cmp both run on the TEMP
    // file BEFORE the rename (PR-Agent r1+r3 on PR #406) so a syntax-broken
    // OR truncated source never replaces the live script at all.
    expect(DEPLOY).toMatch(/mv -T "\$TMP" "\$DST"/);
    expect(DEPLOY).toMatch(/bash -n "\$TMP" \|\| die/);
    expect(DEPLOY).toMatch(/cmp -s "\$SRC" "\$TMP" \|\| die/);
  });

  it('P2-501: the sync REFUSES a dirty sync source before comparing bytes', () => {
    // Runs #282+#283 incident class: a worktree that sat on an older tree
    // keeps OLD bytes in its dirty working tree even after HEAD moves — the
    // cmp then reads "already in sync" while shipping the pre-merge script.
    // Drill-proven hole (run #284): untracked strays escape `git diff HEAD`,
    // so a tracked-ness guard runs first (either layer refuses the sync).
    expect(DEPLOY).toMatch(/git ls-files --error-unmatch "\$SRC"/);
    expect(DEPLOY).toMatch(/if ! git diff HEAD --quiet -- "\$SRC"; then/);
    expect(DEPLOY).toMatch(/bytes-over-HEAD trap/);
  });

  it('P2-501: a missing sync source logs [FAIL], not a quiet [warn]', () => {
    expect(DEPLOY).not.toMatch(/\[warn\] \$SRC missing in the deploy worktree/);
    expect(DEPLOY).toMatch(/\[FAIL\] \$SRC missing in the deploy worktree/);
  });

  it('P2-501: publish-api.mjs PROVES the unit after a failed-publish rollback', () => {
    // Reviewer A run #283: a failed rollback must not exit claiming "the
    // previous release keeps serving" — the post-rollback is-active proof
    // parses the TRUE unit state even when is-active exits non-zero
    // (PR-Agent r1 on PR #409: run() throws → stdout comes off the error).
    expect(PUBLISH).toMatch(/Rollback proof/);
    expect(PUBLISH).toMatch(/is-active', APP_CONFIG\.service/);
    expect(PUBLISH).toMatch(/proofErr\.stdout/);
  });

  it('P2-501: publish-standalone writes the .in-progress marker BEFORE the swap', () => {
    // Both twins: marker write must precede the mv -T rename, with cleanup on
    // rename failure (suppression never outlives the swap it excuses).
    for (const twin of [PWA_PUBLISH, ADMIN_PUBLISH]) {
      const markerIdx = twin.indexOf('writeFileSync(inProgressMarker');
      const swapIdx = twin.indexOf("run('mv', ['-T', tmpLink, currentLink]");
      expect(markerIdx).toBeGreaterThan(-1);
      expect(swapIdx).toBeGreaterThan(-1);
      expect(markerIdx).toBeLessThan(swapIdx);
      expect(twin).toMatch(/catch \(swapErr\)/);
    }
  });

  it('publish-api.mjs swaps the served tree with one atomic rename(2)', () => {
    expect(PUBLISH).toContain("run('mv', ['-T', tmpLink, currentLink])");
    expect(PUBLISH).toContain("symlinkSync(join('releases', releaseId), tmpLink)");
  });

  it('publish-api.mjs health-gates with a poll loop, not a fixed sleep', () => {
    expect(PUBLISH).toContain('HEALTH_ATTEMPTS');
    expect(PUBLISH).toContain('healthNeedle');
    // PR-Agent r2 on PR #406: a single ok probe is not the verdict — the
    // delayed-crash class answers once, then dies. Three consecutive ok
    // probes are required before the release is credited.
    expect(PUBLISH).toContain('okStreak');
    expect(PUBLISH).toMatch(/okStreak < 3/);
    expect(PUBLISH).not.toMatch(/sleep 4/);
  });

  it('publish-api.mjs proves the SERVED tree via the process /proc cwd (claim-vs-fact)', () => {
    expect(PUBLISH).toContain('/proc/${mainPid}/cwd');
    expect(PUBLISH).toContain('readServedRelease');
  });

  it('publish-api.mjs rolls the symlink back when the release never comes up', () => {
    expect(PUBLISH).toContain('rolling back to the previous release');
  });

  it('publish-api.mjs skips on KORALINK_NO_RESTART=1 (gate/Docker builds never move the served tree)', () => {
    expect(PUBLISH).toMatch(/KORALINK_NO_RESTART === '1'/);
  });

  it('publish-api.mjs refuses non-canonical repos (a lane worktree must never ship to staging)', () => {
    expect(PUBLISH).toContain('git-common-dir');
    expect(PUBLISH).toContain('KORALINK_CANONICAL_REPO');
  });

  it('publish-api.mjs serves the release from ~/koralink-deploy/api (never from any work tree)', () => {
    expect(PUBLISH).toContain("'/home/ubuntu/koralink-deploy'");
    expect(PUBLISH).toContain("join(deployRoot, appName)");
  });

  it('publish-api.mjs keys the deps cache on BOTH the api package.json and the root lockfile', () => {
    expect(PUBLISH).toContain("readFileSync(join(appDir, 'package.json'))");
    expect(PUBLISH).toContain("readFileSync(join(repoRoot, 'package-lock.json'))");
  });

  it('publish-api.mjs carries the env file INTO the release with previous-release precedence', () => {
    expect(PUBLISH).toContain('.env.release');
    // Previous release first, then the build tree, then the shared checkout.
    expect(PUBLISH.indexOf('envCandidates')).toBeGreaterThan(-1);
    expect(PUBLISH).toMatch(/prevEnv/);
  });

  it('publish-api.mjs migrates the unit off the shared checkout exactly once (repo copy + daemon-reload)', () => {
    expect(PUBLISH).toContain('daemon-reload');
    expect(PUBLISH).toContain('deploy');
    expect(PUBLISH).toContain('koralink-api.service');
  });
});

describe('P2-497 koralink-api unit serves the release dir', () => {
  it('WorkingDirectory is the deploy-dir current symlink (not any checkout)', () => {
    expect(UNIT).toMatch(/^WorkingDirectory=\/home\/ubuntu\/koralink-deploy\/api\/current$/m);
    expect(UNIT).not.toContain('/home/ubuntu/projects/koralink');
  });

  it('EnvironmentFile lives INSIDE the release so env follows the served tree', () => {
    expect(UNIT).toMatch(/^EnvironmentFile=\/home\/ubuntu\/koralink-deploy\/api\/current\/\.env\.release$/m);
  });

  it('ExecStart uses the absolute node path (systemd user units have a stripped PATH)', () => {
    expect(UNIT).toMatch(/^ExecStart=\/home\/ubuntu\/\.local\/bin\/node dist\/src\/main\.js$/m);
  });

  it('StartLimit keys live in the [Unit] section (ignored under [Service] on modern systemd)', () => {
    expect(UNIT).toMatch(/StartLimitIntervalSec=60/);
    expect(UNIT).toMatch(/StartLimitBurst=3/);
    // Line-anchored: the [Unit]-section header, not any mention in a comment.
    expect(UNIT.indexOf('StartLimitIntervalSec')).toBeLessThan(UNIT.search(/^\[Service\]$/m));
  });
});

describe('P2-500 restart truthfulness + deploy index-divergence guard (run #287)', () => {
  it('ALL THREE publish scripts log a [FAIL]-class restart failure — never the success-reading warn', () => {
    // Reviewer A run #282 (P2-500): `⚠ Could not restart` logged and proceeded
    // into the health loop — correct outcome, misleading line. The line must
    // carry the greppable [FAIL] marker and name who owns the verdict.
    // Run #287 PR-Agent sweep extension: publish-api.mjs carried the SAME
    // misleading line — all three scripts are pinned now.
    for (const twin of [PWA_PUBLISH, ADMIN_PUBLISH, PUBLISH]) {
      expect(twin).toMatch(/\[FAIL\] restart of \$\{(appConfig|APP_CONFIG)\.service\} failed/);
      // Pin the LOG CALL (not the whole file): the explanatory comment may
      // mention the old wording in prose, but no log line may ever emit it.
      expect(twin).not.toMatch(/log\(`⚠ Could not restart/);
      expect(twin).toMatch(/health gate \+ served-tree proof now decide/);
    }
  });

  it('the SKIP_RESTART doc carries the caller-obligation wording (skipped restart = NOT proven serving)', () => {
    for (const twin of [PWA_PUBLISH, ADMIN_PUBLISH]) {
      expect(twin).toContain('the caller owns the restart order AND the');
      expect(twin).toContain('NOT proven');
    }
  });

  it('deploy-staging.sh refuses tracked drift from HEAD, BEFORE the ff-merge sync', () => {
    // Runs #286+#287 skew class: the deploy worktree held STAGED BLOBS OF AN
    // OLDER TREE while HEAD sat ahead. Empirically verified run #287:
    // diff-index flags staged-only AND unstaged-only tracked drift; untracked
    // artifacts stay allowed (diff-index never sees them). PR-Agent r3 on
    // #413: rc 128 (index.lock / corrupt index) branches SEPARATELY so the
    // failure message names the real cause (exit 3) instead of drift (exit 7).
    expect(DEPLOY).toMatch(/git diff-index --quiet HEAD --/);
    expect(DEPLOY).toContain('tracked files diverge from HEAD');
    // rc-branching: real drift (rc 1) exits 7; a fatal git error (rc 128 —
    // index.lock / corrupt index) exits 3 with its own truthful message.
    // PR-Agent r5 on #413: the stat cache is refreshed first so an mtime-only
    // touch (content identical) cannot yield a spurious rc 1.
    expect(DEPLOY).toMatch(/git update-index -q --refresh/);
    expect(DEPLOY).toMatch(/DRIFT_RC=0/);
    expect(DEPLOY).toMatch(/git diff-index --quiet HEAD -- \|\| DRIFT_RC=\$\?/);
    expect(DEPLOY).toContain('git diff-index failed with rc');
    const guardAt = DEPLOY.indexOf('git diff-index --quiet HEAD');
    // Reviewer A run #287: pin the ordering against the STRUCTURAL marker (the
    // merge command), not the STEP 1 banner text a future reword could move.
    const syncAt = DEPLOY.indexOf('git merge --ff-only origin/staging');
    expect(guardAt).toBeGreaterThan(-1);
    expect(syncAt).toBeGreaterThan(guardAt);
  });

  it('the tracked-drift guard exit code (7) is documented in the exit-codes line (incl. the pre-existing exit 6)', () => {
    // Run #287 PR-Agent MINOR: exit 6 (factory LOCK die) was already used but
    // undocumented — the line now pins BOTH 6 and 7.
    expect(DEPLOY).toMatch(/5 migrate fail · 6 factory lock held · 7 tracked drift from HEAD/);
  });

  it('the fatal-git branch uses the DEDICATED exit 8, documented (PR-Agent r7 on #413)', () => {
    // rc 128 (index.lock / corrupt index) must NOT reuse exit 3 — that code's
    // documented meaning is "unsafe tree/diverged" and would misdiagnose an
    // unreadable index as divergence.
    expect(DEPLOY).toMatch(/nothing was built\/restarted" 8/);
    expect(DEPLOY).toMatch(/8 unreadable worktree/);
    expect(DEPLOY).not.toMatch(/corrupt index\?\) — refusing to deploy on an unreadable worktree; nothing was built\/restarted" 3/);
  });
});
