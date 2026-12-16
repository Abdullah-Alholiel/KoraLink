import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync, existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

// Run #277 (worker request D-20261216-02): invite-beta indexing gate + share
// card. Pins the noindex default, the env flip, the OG image wiring, and the
// asset itself — a revert or an accidental indexing flip must fail CI.

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf-8');

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('robots + OG metadata (run #277, D-20261216-02)', () => {
  it('robots.ts defaults to disallow-all while NEXT_PUBLIC_INDEXING_ENABLED is unset', async () => {
    vi.stubEnv('NEXT_PUBLIC_INDEXING_ENABLED', '');
    vi.resetModules();
    const robots = (await import('../src/app/robots')).default;
    const route = robots();
    expect(route.rules).toEqual([{ userAgent: '*', disallow: '/' }]);
    expect((route as { sitemap?: string }).sitemap).toBeUndefined();
  });

  it('robots.ts flips to allow + sitemap when NEXT_PUBLIC_INDEXING_ENABLED=true', async () => {
    vi.stubEnv('NEXT_PUBLIC_INDEXING_ENABLED', 'true');
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.koralink.sa');
    vi.resetModules();
    const robots = (await import('../src/app/robots')).default;
    const route = robots();
    expect(route.rules).toEqual([{ userAgent: '*', allow: '/', disallow: ['/api/'] }]);
    expect((route as { sitemap?: string }).sitemap).toBe('https://app.koralink.sa/sitemap.xml');
  });

  it('canonicalAppUrl(): guards malformed env + strips trailing slashes (PR-Agent r2)', async () => {
    const mod = await import('../src/lib/indexing');
    // canonical form passes through
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.koralink.sa/');
    vi.resetModules();
    expect((await import('../src/lib/indexing')).canonicalAppUrl()).toBe('https://app.koralink.sa');
    // scheme-less junk falls back
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'app.koralink.sa');
    vi.resetModules();
    expect((await import('../src/lib/indexing')).canonicalAppUrl()).toBe(mod.FALLBACK_APP_URL);
    // unset falls back
    vi.stubEnv('NEXT_PUBLIC_APP_URL', '');
    vi.resetModules();
    expect((await import('../src/lib/indexing')).canonicalAppUrl()).toBe(mod.FALLBACK_APP_URL);
  });

  it('layout metadata carries og:image + metadataBase (source pins)', () => {
    const layout = read('src/app/[locale]/layout.tsx');
    expect(layout).toContain("url: '/og-default.png'");
    expect(layout).toContain('width: 1200');
    expect(layout).toContain('height: 630');
    // PR-Agent r1 (PR #387): the URL parse is guarded — malformed
    // NEXT_PUBLIC_APP_URL must fall back, not throw in generateMetadata.
    // PR-Agent r2: the fallback domain is SINGLE-SOURCED in lib/indexing.ts
    // (shared with robots.ts) — the literal appears exactly once there.
    expect(layout).toContain('canonicalAppUrl()');
    const indexing = read('src/lib/indexing.ts');
    expect(indexing).toContain('URL.canParse');
    // the literal domain is declared exactly ONCE (the single-source point)
    expect(indexing.match(/app\.koralink\.sa/g)?.length).toBe(1);
    expect(read('src/app/robots.ts')).toContain('canonicalAppUrl()');
    // PR-Agent r1 (PR #387): og:image alt IS localized.
    expect(layout).toContain("'كورا لينك — نظّم وانضم إلى مباريات كرة القدم والبادل'");
    expect(layout).toContain('INDEXING_ENABLED');
    // page-level noindex mirrors robots.ts — both layers present
    expect(layout).toContain('index: false');
  });

  it('og-default.png exists at exactly 1200×630 and is a real PNG', () => {
    const p = resolve(ROOT, 'public/og-default.png');
    expect(existsSync(p)).toBe(true);
    const buf = readFileSync(p);
    // PNG magic bytes
    expect(buf[0]).toBe(0x89);
    expect(buf[1]).toBe(0x50); // 'P'
    expect(buf[2]).toBe(0x4e); // 'N'
    expect(buf[3]).toBe(0x47); // 'G'
    // IHDR width/height at fixed offsets (bytes 16-23, big-endian)
    const w = buf.readUInt32BE(16);
    const h = buf.readUInt32BE(20);
    expect(w).toBe(1200);
    expect(h).toBe(630);
    // sanity: a real card, not a 1px stub
    expect(statSync(p).size).toBeGreaterThan(5000);
  });

  it('middleware matcher keeps *.png out of the locale router (no 307 on /og-default.png)', () => {
    const mw = read('src/middleware.ts');
    expect(mw).toContain('.*\\\\.png');
  });

  it('env.example documents the indexing flag', () => {
    const envExample = read('.env.example');
    expect(envExample).toContain('NEXT_PUBLIC_INDEXING_ENABLED=');
  });
});
