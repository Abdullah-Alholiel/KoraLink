/**
 * Run #277 (worker request D-20261216-02): indexing gate — the app is
 * invite-beta and must stay out of search indexes until the owner flips
 * launch. ONE build variable controls it: NEXT_PUBLIC_INDEXING_ENABLED
 * (baked at build time like every NEXT_PUBLIC_* — flipping it = redeploy,
 * same rule as the VAPID/Vercel build-variables).
 *
 * robots.ts (crawl directives) AND layout metadata `robots` (page-level
 * noindex) both read this — belt and suspenders: a disallow in robots.txt
 * alone can still leave orphan URLs indexed without a crawl.
 *
 * Kept dependency-free (no env.mjs import) so tests can import it in a bare
 * node environment.
 */
export const INDEXING_ENABLED = process.env.NEXT_PUBLIC_INDEXING_ENABLED === 'true';

/**
 * Canonical app origin for metadata (PR-Agent r2 on PR #387): the SINGLE
 * source of the fallback domain — layout.tsx (metadataBase) and robots.ts
 * (sitemap URL) both read this, so they can never diverge. Guards the
 * parse: a malformed NEXT_PUBLIC_APP_URL (scheme-less, junk) must fall
 * back, never throw in generateMetadata, and a trailing slash must not
 * produce a double-slashed sitemap URL.
 */
export const FALLBACK_APP_URL = 'https://app.koralink.sa';

export function canonicalAppUrl(): string {
  const raw = (process.env.NEXT_PUBLIC_APP_URL || '').trim() || FALLBACK_APP_URL;
  if (!URL.canParse(raw)) return FALLBACK_APP_URL;
  const u = new URL(raw);
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return FALLBACK_APP_URL;
  const path = u.pathname.replace(/\/+$/, '');
  return `${u.protocol}//${u.host}${path}`;
}
