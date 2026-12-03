import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * P2-418 (run #241, r2): the admin CSP gate is FAIL-CLOSED — the dev-only
 * doop design-sync origin (:9460) appears ONLY when NEXT_PHASE positively
 * identifies a dev server (`next dev` → phase-development-server). Any other
 * env — a prod build (`next build` → phase-production-build), a SCRUBBED env
 * (no NEXT_PHASE at all), or any custom pipeline — gets the STRICT CSP.
 *
 * We exercise the REAL config module in child processes (one process per env
 * shape; the config reads process.env at headers() call time).
 */
const CONFIG = path.resolve(__dirname, '../next.config.mjs');

function renderCsp(extraEnv: Record<string, string | undefined> = {}): string {
  const script = `
    import(CONFIG_PATH).then(async (m) => {
      const h = await m.default.headers();
      const csp = h[0].headers.find((x) => x.key === 'Content-Security-Policy').value;
      console.log('__CSP__' + csp);
    });
  `.replace('CONFIG_PATH', JSON.stringify(CONFIG));
  const env: NodeJS.ProcessEnv = { ...process.env };
  // start from a SCRUBBED env: the default path under test is "no signal".
  delete env.NEXT_PHASE;
  for (const [k, v] of Object.entries(extraEnv)) {
    if (v === undefined) delete env[k];
    else env[k] = v;
  }
  return execFileSync('node', ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env,
  })
    .split('\n')
    .find((l) => l.startsWith('__CSP__'))!
    .slice('__CSP__'.length);
}

describe('admin CSP hardening (P2-418, run #241 — fail-closed)', () => {
  it('scrubbed env (no NEXT_PHASE): :9460 absent — fail-closed default', () => {
    const csp = renderCsp();
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    const connectSrc = csp.split('; ').find((d) => d.startsWith('connect-src'))!;
    expect(scriptSrc).not.toContain('9460');
    expect(connectSrc).not.toContain('9460');
    expect(scriptSrc).toContain("'self'");
    expect(connectSrc).toContain("'self'");
  });

  it('production build phase: :9460 absent', () => {
    const csp = renderCsp({ NEXT_PHASE: 'phase-production-build' });
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    const connectSrc = csp.split('; ').find((d) => d.startsWith('connect-src'))!;
    expect(scriptSrc).not.toContain('9460');
    expect(connectSrc).not.toContain('9460');
  });

  it('dev server phase: design-sync origin PRESENT (dev canvas keeps working)', () => {
    const csp = renderCsp({ NEXT_PHASE: 'phase-development-server' });
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    const connectSrc = csp.split('; ').find((d) => d.startsWith('connect-src'))!;
    expect(scriptSrc).toContain('9460');
    expect(connectSrc).toContain('9460');
  });

  it('unsafe-eval/inline remainder is DOCUMENTED, not silent (P2-418b rider pin)', () => {
    const csp = renderCsp({ NEXT_PHASE: 'phase-production-build' });
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).toContain("'unsafe-inline'");
  });
});

// ── t_5b44559a (admin prod login): the Turnstile widget is the ONLY third-
// party script/frame the login page loads — CSP must allow
// challenges.cloudflare.com in script-src (api.js loader), frame-src (the
// challenge iframe), and connect-src (token fetch), in BOTH env shapes
// (unlike the dev-only :9460 origin, Turnstile is a production surface).
describe('admin CSP turnstile allowances (t_5b44559a)', () => {
  it.each([
    ['scrubbed env (no NEXT_PHASE)', {}],
    ['production build phase', { NEXT_PHASE: 'phase-production-build' }],
    ['dev server phase', { NEXT_PHASE: 'phase-development-server' }],
  ])('%s: challenges.cloudflare.com allowed in script/frame/connect-src', (_label, env) => {
    const csp = renderCsp(env as Record<string, string>);
    const directive = (name: string) => csp.split('; ').find((d) => d.startsWith(name))!;
    expect(directive('script-src')).toContain('https://challenges.cloudflare.com');
    expect(directive('frame-src')).toContain('https://challenges.cloudflare.com');
    expect(directive('connect-src')).toContain('https://challenges.cloudflare.com');
    // The widget iframe is the only sanctioned embed — frame-src must not
    // regress to 'none' (the player app carries the identical allowance).
    expect(directive('frame-src')).not.toContain("'none'");
  });

  it('the layout ships the deferred turnstile loader and the page arms per /health only', () => {
    const { readFileSync } = require('fs') as typeof import('fs');
    const { resolve } = require('path') as typeof import('path');
    const layout = readFileSync(resolve(__dirname, '../src/app/layout.tsx'), 'utf8');
    const page = readFileSync(resolve(__dirname, '../src/app/login/page.tsx'), 'utf8');
    expect(layout).toContain('challenges.cloudflare.com/turnstile/v0/api.js?render=explicit');
    expect(layout).toContain('defer');
    // The page mounts the widget ONLY from the health signal (never unconditionally).
    // t_2b34eebe: the same hook also carries sms.enabled (default-tab decision).
    expect(page).toContain('useHealthSignals');
    expect(page).toContain('turnstileArmed');
  });
});
