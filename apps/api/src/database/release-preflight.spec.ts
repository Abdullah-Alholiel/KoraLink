import { readFileSync, writeFileSync, unlinkSync, statSync } from 'node:fs';
import { execSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * D-20261203-02 tripwire (run #251): the release preflight + prod-probe path
 * must stay coherent. The worker request that produced these scripts asked for
 * (1) a release preflight that fails when a production-required setting is
 * missing — REDIS_HOST/REDIS_PORT/REDIS_PASSWORD became boot-critical when PR
 * #335 made a non-redis store a prod-like BOOT REFUSAL (assertCacheStore) —
 * and (2) health + commit probes for the three public production addresses in
 * the uptime watchdog. These pins stop the known failure modes from silently
 * returning:
 *  - a required-setting name drifting out of DEFAULT_REQUIRED;
 *  - the preflight ever printing a VALUE (secrets must never reach stdout);
 *  - the watchdog prod probes landing AFTER the final `exit 0` (dead code —
 *    the standing rule: new checks go BEFORE the final alert block);
 *  - launch-sitting-check.sh regressing to the pre-#251 wrong env names
 *    (MOYASAR_SECRET_KEY_LIVE / NEXT_PUBLIC_TURNSTILE_SITE_KEY — no code
 *    consumer reads either) or the dead .deploy-tokens offsite path.
 *
 * Static, mirrors db-backup-floor.spec.ts (scripts are shell — jest runs no
 * behavior here; the live execution proof lives in the run report).
 */

const repoRoot = join(__dirname, '..', '..', '..', '..');
const read = (p: string) => readFileSync(join(repoRoot, p), 'utf8');

describe('release-preflight.sh (D-20261203-02)', () => {
  const scriptPath = 'scripts/release-preflight.sh';
  let src: string;

  beforeAll(() => {
    src = read(scriptPath);
  });

  it('exists and is executable', () => {
    const mode = statSync(join(repoRoot, scriptPath)).mode & 0o111;
    expect(mode).not.toBe(0);
  });

  it('passes bash -n (syntax valid)', () => {
    execSync(`bash -n ${join(repoRoot, scriptPath)}`);
  });

  it('requires the PR #335 boot-critical set by default', () => {
    expect(src).toContain('REDIS_HOST');
    expect(src).toContain('REDIS_PORT');
    expect(src).toContain('REDIS_PASSWORD');
    expect(src).toContain('DATABASE_URL');
    // order inside DEFAULT_REQUIRED is the contract — assert the block itself
    expect(src).toMatch(/DEFAULT_REQUIRED=\(\s*\n\s*REDIS_HOST\s*\n\s*REDIS_PORT\s*\n\s*REDIS_PASSWORD\s*\n\s*DATABASE_URL,?\s*\n\)/);
  });

  it('never leaks a sentinel value to stdout (BEHAVIORAL: runs the script, greps the output)', () => {
    // The static no-echo greps are vacuous (the value vars are V_VAL/line, not
    // $val — r2 review). Behavioral form: run the preflight against a temp env
    // file whose values carry a unique sentinel; the sentinel must never
    // appear in stdout/stderr.
    const os = require('node:os');
    const sentinel = 'SKsentinel9f3ab';
    const tmp = join(os.tmpdir(), `preflight-sentinel-${Date.now()}.env`);
    writeFileSync(
      tmp,
      [
        `DATABASE_URL='postgres://u:${sentinel}@h:5432/db?x=1&y=2'`,
        `REDIS_HOST=redis-${sentinel}.internal`,
        `REDIS_PORT="63${sentinel.slice(0, 2)}"`,
        `REDIS_PASSWORD=`,
        `CACHE_STORE=memory`,
      ].join('\n'),
    );
    try {
      const out = execSync(
        `bash ${join(repoRoot, scriptPath)} --env-file ${tmp} --allow-empty REDIS_PASSWORD 2>&1; true`,
        { encoding: 'utf8' },
      );
      expect(out).not.toContain(sentinel);
      expect(out).toContain("is not 'redis'; a prod-like boot");
    } finally {
      unlinkSync(tmp);
    }
  });

  it('allows an explicitly EMPTY secret but still FAILs an ABSENT one', () => {
    const os = require('node:os');
    const tmp = join(os.tmpdir(), `preflight-absent-${Date.now()}.env`);
    writeFileSync(tmp, 'REDIS_HOST=h\nREDIS_PORT=6379\nDATABASE_URL=postgres://x\n');
    try {
      // REDIS_PASSWORD ABSENT + --allow-empty → still FAIL (r2: the flag
      // promises "may be empty", not "may be undefined")
      const out = execSync(
        `bash ${join(repoRoot, scriptPath)} --env-file ${tmp} --allow-empty REDIS_PASSWORD 2>&1; true`,
        { encoding: 'utf8' },
      );
      expect(out).toContain('REDIS_PASSWORD=ABSENT');
    } finally {
      unlinkSync(tmp);
    }
  });

  it('documents its usage line for the promote-flow precondition', () => {
    expect(src).toContain('--env-file');
  });
});

describe('uptime-watchdog.sh production probes (D-20261203-02)', () => {
  let src: string;

  beforeAll(() => {
    src = read('scripts/uptime-watchdog.sh');
  });

  it('probes all three public production addresses', () => {
    expect(src).toContain('api.145.241.109.213.sslip.io');
    expect(src).toContain('app.145.241.109.213.sslip.io');
    expect(src).toContain('admin.145.241.109.213.sslip.io');
  });

  it('keeps ar/en monitoring parity (PR-Agent r1: /ar probe alongside /en)', () => {
    expect(src).toContain('PROD_PWA_AR');
    expect(src).toContain('pwa-ar');
  });

  it('uses mktemp for the API body (never a predictable /tmp path)', () => {
    expect(src).toContain('mktemp');
    expect(src).not.toContain('/tmp/uw-prod-api.json');
  });

  it('prod-probe section lands BEFORE the final FAIL block (not dead code)', () => {
    const probesIdx = src.indexOf('PRODUCTION health + identity probes');
    const finalBlockIdx = src.indexOf('=== WATCHDOG: FAILURES DETECTED ===');
    expect(probesIdx).toBeGreaterThan(-1);
    expect(finalBlockIdx).toBeGreaterThan(-1);
    expect(probesIdx).toBeLessThan(finalBlockIdx);
  });

  it('compares the served commit against KORALINK_PROD_SHA (WARN, not FAIL, on mismatch)', () => {
    expect(src).toContain('KORALINK_PROD_SHA');
    // the mismatch path must say() a WARN line, never FAIL on it (mid-deploy window)
    expect(src).toMatch(/WARN prod api serving commit/);
  });

  it('passes bash -n (syntax valid)', () => {
    execSync(`bash -n ${join(repoRoot, 'scripts/uptime-watchdog.sh')}`);
  });
});

describe('launch-sitting-check.sh env-name truth (D-20261203-02)', () => {
  let src: string;
  // code only — comments mention the retired names to document WHY they are gone
  let code: string;

  beforeAll(() => {
    src = read('scripts/launch-sitting-check.sh');
    code = src
      .split('\n')
      .filter((l) => !/^\s*#/.test(l))
      .join('\n');
  });

  it('watches the CANONICAL Moyasar secret name (exact code row, not the comment mention)', () => {
    expect(code).toContain('MOYASAR_SECRET_KEY)');
    expect(code).toContain('MOYASAR_SECRET_KEY_TEST)');
  });

  it('no longer watches the dead MOYASAR_SECRET_KEY_LIVE name', () => {
    expect(code).not.toContain('MOYASAR_SECRET_KEY_LIVE');
  });

  it('watches the real Turnstile names (exact code rows)', () => {
    expect(code).toContain('TURNSTILE_SECRET_KEY)');
    expect(code).toContain('TURNSTILE_SITE_KEY)');
  });

  it('no longer watches the NEXT_PUBLIC_TURNSTILE_SITE_KEY name (no code consumer)', () => {
    expect(code).not.toContain('NEXT_PUBLIC_TURNSTILE_SITE_KEY');
  });

  it('reads GH_BACKUP_REPO from the real offsite.env location', () => {
    expect(src).toContain('.config/koralink/offsite.env');
    expect(src).toContain('GH_BACKUP_REPO');
    expect(code).not.toContain('.deploy-tokens');
  });

  it('reads live prod Turnstile truth from the public /health (no secrets)', () => {
    expect(src).toContain('/health');
    expect(src).toContain('sslip.io');
  });

  it('passes bash -n (syntax valid)', () => {
    execSync(`bash -n ${join(repoRoot, 'scripts/launch-sitting-check.sh')}`);
  });
});

describe('promote-flow + env.example carry the release precondition', () => {
  it('promote-flow.md lists the preflight precondition + dedicated prod redis', () => {
    const doc = read('docs/plans/environment-segregation/runbooks/promote-flow.md');
    expect(doc).toContain('scripts/release-preflight.sh');
    expect(doc).toContain('DEDICATED production redis');
    expect(doc).toContain('REDIS_PASSWORD');
  });

  it('apps/api/.env.example points production at the preflight + dedicated redis', () => {
    const example = read('apps/api/.env.example');
    expect(example).toContain('scripts/release-preflight.sh');
    expect(example).toContain('DEDICATED prod redis');
  });
});

describe('release-verify.sh push-key bake check (D-20261209-01, run #263)', () => {
  const script = () => read('scripts/release-verify.sh');

  it('accepts the VAPID key prefix as the 5th argument', () => {
    expect(script()).toContain('VAPID_KEY_PREFIX="${5:-}"');
  });

  it('greps the SERVED chunks for the literal key prefix (value-bake semantics)', () => {
    const src = script();
    expect(src).toContain('grep -qF -- "$VAPID_KEY_PREFIX"');
    expect(src).toContain('_next/static/chunks/');
  });

  it('FAILS with the Build-Variable guidance when the prefix is absent', () => {
    const src = script();
    expect(src).toContain('push key prefix NOT found in served chunks');
    expect(src).toContain('Coolify BUILD variable');
  });

  it('SKIPS cleanly when no prefix is given (keyless staging releases)', () => {
    expect(script()).toContain('SKIPPED (no VAPID_KEY_PREFIX given)');
  });

  it('CORS probe parses header_json WITHOUT python3 (Reviewer A run #263 false-pass)', () => {
    const src = script();
    // the sed parse must be present…
    expect(src).toContain('sed -n \'s/.*"access-control-allow-origin"');
    // …the ACAO assignment line itself must carry NO python3 parse…
    expect(src).not.toMatch(/^ACAO=\$.*python3/m);
    // …and a FAILED curl (code 000) must FAIL the probe, never false-pass
    // (PR-Agent r1 on #365: same false-pass class, curl-failure layer)
    expect(src).toContain('CORS probe could not complete');
    expect(src).toContain('CORS_CODE');
  });

  it('rejects short/generic VAPID prefixes (PR-Agent r1 on #365: minified-JS collision false-pass)', () => {
    const src = script();
    expect(src).toContain('VAPID_KEY_PREFIX too short');
    expect(src).toContain('must be plain base64url characters');
  });

  it('documents the runtime-vs-build trap in promote-flow.md + env-matrices.md', () => {
    const flow = read('docs/plans/environment-segregation/runbooks/promote-flow.md');
    expect(flow).toContain('VAPID_KEY_PREFIX');
    expect(flow).toContain('Coolify Build Variable');
    const matrices = read('docs/plans/environment-segregation/env-matrices.md');
    expect(matrices).toContain('NEXT_PUBLIC_VAPID_PUBLIC_KEY');
    expect(matrices).toContain('Build Variable on the PWA app');
  });

  it('passes bash -n (syntax valid)', () => {
    execSync(`bash -n ${join(repoRoot, 'scripts/release-verify.sh')}`);
  });
});
