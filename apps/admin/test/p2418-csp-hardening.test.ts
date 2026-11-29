import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import path from 'node:path';

/**
 * P2-418 (run #241): the admin CSP must NEVER whitelist the dev-only doop
 * design-sync origin (:9460) in a PRODUCTION build. The gate keys on
 * NEXT_PHASE=phase-production-build — the signal `next build` itself sets —
 * because container runtime NODE_ENV is not a truthful built-for signal
 * (staging runs NODE_ENV=development from the env copy).
 *
 * We exercise the REAL config module twice in child processes (env must differ
 * per import; the config reads process.env at headers() call time inside the
 * same process).
 */
const CONFIG = path.resolve(__dirname, '../next.config.mjs');

function renderCsp(): string {
  const script = `
    import(CONFIG_PATH).then(async (m) => {
      const h = await m.default.headers();
      const csp = h[0].headers.find((x) => x.key === 'Content-Security-Policy').value;
      console.log('__CSP__' + csp);
    });
  `.replace('CONFIG_PATH', JSON.stringify(CONFIG));
  return execFileSync('node', ['--input-type=module', '-e', script], {
    encoding: 'utf8',
    env: { ...process.env, NEXT_PHASE: 'phase-production-build' },
  })
    .split('\n')
    .find((l) => l.startsWith('__CSP__'))!
    .slice('__CSP__'.length);
}

describe('admin CSP hardening (P2-418, run #241)', () => {
  it('production build: design-sync origin :9460 absent from script-src AND connect-src', () => {
    const csp = renderCsp();
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    const connectSrc = csp.split('; ').find((d) => d.startsWith('connect-src'))!;
    expect(scriptSrc).not.toContain('9460');
    expect(connectSrc).not.toContain('9460');
    // sanity: the strict base directives survive
    expect(scriptSrc).toContain("'self'");
    expect(connectSrc).toContain("'self'");
  });

  it('production build: unsafe-eval remainder is DOCUMENTED, not silent (rider marker)', () => {
    // The 'unsafe-eval'/'unsafe-inline' drop is gated on a real-browser CSP
    // violation pass (posthog-js/recharts eval risk) — pin that the remainder
    // is still there so the rider cannot be forgotten silently.
    const csp = renderCsp();
    const scriptSrc = csp.split('; ').find((d) => d.startsWith('script-src'))!;
    expect(scriptSrc).toContain("'unsafe-eval'");
    expect(scriptSrc).toContain("'unsafe-inline'");
  });
});
