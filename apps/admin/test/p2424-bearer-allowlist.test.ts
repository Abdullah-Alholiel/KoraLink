import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { MANAGED_API_PATH_RE } from '../src/lib/api';

/**
 * P2-424(a) — admin bearer path-allowlist (Strix MEDIUM `koralink-src_a28e`).
 *
 * The admin console's long-lived Admin JWT must ride ONLY the managed route
 * families this console consumes (/admin, /auth, /partner). The allowlist is
 * enforced by three layers pinned here:
 *  1. REGEX CONTRACT — exact match/no-match matrix incl. the prefix
 *     confusion cases and the dual-credential endpoints the console calls.
 *  2. SOURCE TRIPWIRE — api.ts source keeps the guard shape (regex-gated
 *     attach + cookie-first credentials), so a refactor that restores
 *     universal bearer attach fails this suite.
 *  3. PATH PINS — the auth-surface path literals that ride the allowlist
 *     stay in-family (build-time source scan, fails loud on drift).
 */
describe('P2-424(a) admin bearer path-allowlist', () => {
  describe('regex contract', () => {
    it('matches the managed families incl. query strings', () => {
      expect(MANAGED_API_PATH_RE.test('/auth/login')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/auth/logout')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/auth/refresh')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/admin/users')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/admin/users?page=2&perPage=5')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/admin/venues/abc')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/partner/dashboard')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/partner/venues')).toBe(true);
    });

    it('does NOT match player-scoped or unmanaged paths', () => {
      expect(MANAGED_API_PATH_RE.test('/users/me')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/matches')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/settings/public')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/media/chat/x')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/health')).toBe(false);
      // Prefix confusion: /administer vs /admin, /authentication vs /auth,
      // /partnerX vs /partner must all be EXCLUDED.
      expect(MANAGED_API_PATH_RE.test('/administer/users')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/authentication/whoami')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/partnerX/list')).toBe(false);
      // Relative paths, bare slash, and empty path: cookie-only (no leak).
      expect(MANAGED_API_PATH_RE.test('')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('/')).toBe(false);
      expect(MANAGED_API_PATH_RE.test('users/me')).toBe(false);
    });

    it('keeps the dual-credential endpoints matched (console login/logout/refresh)', () => {
      // t_fab64da1 logout + t_5b44559a ops login call these with BOTH cookie
      // and bearer present — the cookie stays the console's session proof,
      // the header rides only inside the managed /auth family.
      expect(MANAGED_API_PATH_RE.test('/auth/logout')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/auth/login')).toBe(true);
      expect(MANAGED_API_PATH_RE.test('/auth/refresh')).toBe(true);
    });
  });

  describe('source tripwire — the api.ts guard shape', () => {
    const src = readFileSync(resolve(__dirname, '../src/lib/api.ts'), 'utf-8');

    it('api.ts gates the bearer attach behind the allowlist + cookie-first credentials', () => {
      // PR-Agent r5 MINOR: pin SEMANTIC FRAGMENTS, not an exact multiline
      // string — a cosmetic prettier reformat must not fail CI while the
      // guard semantics are unchanged.
      expect(src).toContain('token != null &&');
      expect(src).toContain("token !== '' &&");
      expect(src).toContain('MANAGED_API_PATH_RE.test(path) &&');
      expect(src).toContain('!pathHasDotSegment(path);');
      // PR-Agent r2–r4 MINORs: dot-segment paths are rejected via the named
      // helper on the DECODED path (the browser normalizes /admin/../x AND
      // /admin/%2e%2e/x to a player-scoped path before sending); malformed
      // encoding rejects FAIL-CLOSED (the helper returns true on throw —
      // the r4 dead-branch finding).
      expect(src).toContain('function pathHasDotSegment(path: string): boolean {');
      expect(src).toContain('decodeURIComponent(p)');
      expect(src).toContain('!pathHasDotSegment(path);');
      // credentials stays 'include' FIRST (cookie is the console's session
      // proof; the header is additive, never a replacement).
      expect(src).toContain("credentials: 'include'");
      // PR-Agent r6+r7 MINOR: the strip guard must cover the FULL attach
      // condition — unmanaged paths AND dot-segment paths both lose any
      // caller-supplied Authorization header.
      expect(src).toContain(
        'if (!MANAGED_API_PATH_RE.test(path) || pathHasDotSegment(path)) {',
      );
      // A future refactor restoring the old universal attach must fail here.
      expect(src).not.toContain('...(token ? { Authorization: `Bearer ${token}` } : {})');
    });
  });

  describe('build-time path pins', () => {
    it('the health probe rides api.ts fetchHealthSignals (no raw fetch in the hook, no auth header)', () => {
      const hookSrc = readFileSync(
        resolve(__dirname, '../src/lib/use-health-signals.ts'),
        'utf-8',
      );
      // P2-436: the hook no longer calls fetch directly — it goes through
      // api.ts's documented apiFetch-bypass helper. /health needs NO auth
      // header at all, so neither side may ever gain one.
      expect(hookSrc).toContain('fetchHealthSignals(controller.signal)');
      expect(hookSrc).not.toMatch(/(^|[^\w])fetch\(/);
      expect(hookSrc).not.toContain('Authorization');

      const apiSrc = readFileSync(resolve(__dirname, '../src/lib/api.ts'), 'utf-8');
      const start = apiSrc.indexOf('export async function fetchHealthSignals(');
      expect(start).toBeGreaterThan(-1);
      // PR-Agent r1 MINOR (run #290): a bare indexOf('\n}\n') anchor degrades
      // the slice to whole-rest-of-file when the blank line after the helper
      // disappears — the no-Authorization/no-apiFetch assertions would then
      // read apiFetch's OWN legitimate tokens and fail confusingly. Fail-safe:
      // fall back to a bounded window, never the whole file remainder.
      const endIdx = apiSrc.indexOf('\n}\n', start);
      const body =
        endIdx === -1
          ? apiSrc.slice(start, start + 2000)
          : apiSrc.slice(start, endIdx);
      expect(body).toContain('fetch(`${base}/health`, { signal })');
      expect(body).not.toContain('Authorization');
      expect(body).not.toContain('apiFetch');
    });
  });
});
