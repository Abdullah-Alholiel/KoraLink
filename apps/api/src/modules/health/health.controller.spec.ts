import { Test } from '@nestjs/testing';
import { HealthController } from './health.controller';
import { ReadinessService } from './readiness.service';
import { TurnstileService } from '../../common/captcha/turnstile.service';
import { UnifonicService } from '../auth/unifonic.service';
import { ConfigService } from '@nestjs/config';

/**
 * Health controller spec.
 *
 * Part 1 — build identity (D-20261119-03, run #217): the commit stamp contract
 * release-verify fails deploys on.
 * Part 2 — sms availability signal (t_73b5b0dd, owner P1 2026-12-02):
 * `/health` advertises whether a phone login code can actually be DELIVERED in
 * this environment so the PWA login can open on Email when it cannot. The
 * signal must mirror the send path's OWN decision (provider SID configured OR
 * non-prod-like env) and must never leak provider names, ids or env details.
 */
describe('HealthController', () => {
  // The controller reads RENDER_GIT_COMMIT at request time (per-call), so the
  // env slice must wrap the check() call — not the construction. Restore is
  // delete-when-unset (run-#213 lesson: assigning undefined leaks the literal
  // string 'undefined' to sibling specs).
  const withEnv = (env: Record<string, string | undefined>, fn: () => unknown) => {
    const saved = { ...process.env };
    for (const [k, v] of Object.entries(env)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
    try {
      return fn();
    } finally {
      process.env = saved;
    }
  };

  async function build(opts: { appSid: string; nodeEnv: string | undefined }) {
    const moduleRef = await Test.createTestingModule({
      controllers: [HealthController],
      providers: [
        { provide: TurnstileService, useValue: { getStatus: () => ({ enabled: false, siteKey: null }) } },
        // Mirror the REAL service semantics: it trims the SID before judging
        // configured (PR-Agent r1 on PR #268). The controller must be free to
        // trust isConfigured() — this double carries the trim, not the ctrl.
        { provide: UnifonicService, useValue: { isConfigured: () => opts.appSid.trim() !== '' } },
        {
          provide: ConfigService,
          useValue: { get: (key: string) => (key === 'NODE_ENV' ? opts.nodeEnv : undefined) },
        },
        // t_21195f09: /health/ready delegates to ReadinessService — these
        // liveness tests never call it; the ready contract has its own spec
        // (health.ready.spec.ts). A throwing double doubles as a canary:
        // if a refactor ever routes check() through readiness, every test
        // here fails loudly instead of silently probing the DB.
        {
          provide: ReadinessService,
          useValue: { checkDatabase: () => { throw new Error('readiness must not be called by /health liveness'); } },
        },
      ],
    }).compile();
    return moduleRef.get(HealthController);
  }

  // ─────────────────────────────────────────────────────────────────────
  // Build identity (D-20261119-03, run #217)
  // ─────────────────────────────────────────────────────────────────────
  describe('build identity', () => {
    let ctrl: HealthController;

    beforeAll(async () => {
      ctrl = await build({ appSid: '', nodeEnv: 'test' });
    });

    it('reports commit when RENDER_GIT_COMMIT is set (Render boot)', () => {
      const body = withEnv({ RENDER_GIT_COMMIT: 'abc123def4567890' }, () => ctrl.check()) as Record<string, unknown>;
      expect(body).toMatchObject({ status: 'ok', commit: 'abc123def4567890' });
    });

    it('omits commit when RENDER_GIT_COMMIT is unset (local boot)', () => {
      const body = withEnv({ RENDER_GIT_COMMIT: undefined }, () => ctrl.check()) as Record<string, unknown>;
      expect(body).not.toHaveProperty('commit');
    });

    it('omits commit when RENDER_GIT_COMMIT is an empty string', () => {
      const body = withEnv({ RENDER_GIT_COMMIT: '' }, () => ctrl.check()) as Record<string, unknown>;
      expect(body).not.toHaveProperty('commit');
    });

    // D-20261121-01 (run #221): Coolify/Docker builds carry GIT_SHA (Dockerfile
    // ARG), other PaaS images use SOURCE_COMMIT. First set wins; an EMPTY value
    // never satisfies — a half-configured platform must fall through to the next
    // variable, never ship an empty commit stamp release-verify treats as truth.
    it('falls back to SOURCE_COMMIT when RENDER_GIT_COMMIT is absent', () => {
      const body = withEnv(
        { RENDER_GIT_COMMIT: undefined, SOURCE_COMMIT: 'src0c0mm1t', GIT_SHA: undefined },
        () => ctrl.check(),
      ) as Record<string, unknown>;
      expect(body.commit).toBe('src0c0mm1t');
    });

    it('falls back to GIT_SHA when only it is set (Coolify/Docker ARG)', () => {
      const body = withEnv(
        { RENDER_GIT_COMMIT: undefined, SOURCE_COMMIT: undefined, GIT_SHA: 'g1tshabu1ld' },
        () => ctrl.check(),
      ) as Record<string, unknown>;
      expect(body.commit).toBe('g1tshabu1ld');
    });

    it('prefers RENDER_GIT_COMMIT when several identity vars are set', () => {
      const body = withEnv(
        { RENDER_GIT_COMMIT: 'render0comm1t', SOURCE_COMMIT: 'src0c0mm1t', GIT_SHA: 'g1tshabu1ld' },
        () => ctrl.check(),
      ) as Record<string, unknown>;
      expect(body.commit).toBe('render0comm1t');
    });

    it('empty fallback values never satisfy — falls through and omits', () => {
      const body = withEnv(
        { RENDER_GIT_COMMIT: undefined, SOURCE_COMMIT: '', GIT_SHA: '' },
        () => ctrl.check(),
      ) as Record<string, unknown>;
      expect(body).not.toHaveProperty('commit');
    });

    it('always carries status ok + timestamp + turnstile status', () => {
      const body = withEnv({ RENDER_GIT_COMMIT: undefined }, () => ctrl.check()) as Record<string, unknown>;
      expect(body.status).toBe('ok');
      expect(typeof body.timestamp).toBe('string');
      expect(body.turnstile).toEqual({ enabled: false, siteKey: null });
    });
  });

  // ─────────────────────────────────────────────────────────────────────
  // sms availability signal (t_73b5b0dd)
  // ─────────────────────────────────────────────────────────────────────
  describe('sms availability signal', () => {
    it('prod-like + no UNIFONIC_APP_SID → sms.enabled=false (today prod)', async () => {
      const ctrl = await build({ appSid: '', nodeEnv: 'production' });
      const body = ctrl.check() as Record<string, unknown>;
      expect(body.sms).toEqual({ enabled: false });
    });

    it('prod-like + UNIFONIC_APP_SID set → sms.enabled=true', async () => {
      const ctrl = await build({ appSid: 'real-sid', nodeEnv: 'production' });
      const body = ctrl.check() as Record<string, unknown>;
      expect(body.sms).toEqual({ enabled: true });
    });

    it('non-prod-like (dev) + no SID → sms.enabled=true (log-only fallback still accepts codes)', async () => {
      const ctrl = await build({ appSid: '', nodeEnv: 'development' });
      const body = ctrl.check() as Record<string, unknown>;
      expect(body.sms).toEqual({ enabled: true });
    });

    it('staging + no SID → sms.enabled=false (prod-like; today staging truth)', async () => {
      const ctrl = await build({ appSid: '', nodeEnv: 'staging' });
      const body = ctrl.check() as Record<string, unknown>;
      expect(body.sms).toEqual({ enabled: false });
    });

    it('whitespace-only SID counts as unconfigured (matches UnifonicService trim rule)', async () => {
      const ctrl = await build({ appSid: '   ', nodeEnv: 'production' });
      const body = ctrl.check() as Record<string, unknown>;
      expect(body.sms).toEqual({ enabled: false });
    });

    it('payload stays coarse: no provider name, no ids, no env values', async () => {
      const ctrl = await build({ appSid: 'real-sid', nodeEnv: 'production' });
      const raw = JSON.stringify(ctrl.check());
      expect(raw).not.toMatch(/unifonic/i);
      expect(raw).not.toMatch(/real-sid/);
      expect(raw).not.toMatch(/NODE_ENV/);
      expect(raw).not.toMatch(/production/);
      expect((JSON.parse(raw) as { sms: { enabled: boolean } }).sms).toEqual({ enabled: true });
    });

    it('back-compat: status/timestamp/turnstile ride alongside sms', async () => {
      const ctrl = await build({ appSid: '', nodeEnv: 'production' });
      const body = withEnv({ RENDER_GIT_COMMIT: undefined }, () => ctrl.check()) as Record<string, unknown>;
      expect(body.status).toBe('ok');
      expect(typeof body.timestamp).toBe('string');
      expect(body.turnstile).toEqual({ enabled: false, siteKey: null });
      expect(body.sms).toEqual({ enabled: false });
    });
  });
});
