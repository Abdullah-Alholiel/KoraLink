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
