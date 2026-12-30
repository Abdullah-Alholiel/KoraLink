import type { MetadataRoute } from 'next';
import { INDEXING_ENABLED, canonicalAppUrl } from '@/lib/indexing';

/**
 * Run #277 (worker request D-20261216-02): robots directives for the
 * invite-beta PWA. Default = disallow everything (noindex while invite-only).
 * When NEXT_PUBLIC_INDEXING_ENABLED=true (build-time), allow public pages and
 * point at the sitemap (sitemap.xml itself lands with the indexing flip).
 * The layout metadata carries the matching page-level noindex — see
 * src/lib/indexing.ts for why both layers exist.
 */
export default function robots(): MetadataRoute.Robots {
  if (INDEXING_ENABLED) {
    return {
      rules: [
        {
          userAgent: '*',
          allow: '/',
          disallow: ['/api/'],
        },
      ],
      // PR-Agent r2 (PR #387): guarded + trailing-slash-safe via the shared
      // canonicalAppUrl() — the sitemap directive must be an absolute URL.
      sitemap: `${canonicalAppUrl()}/sitemap.xml`,
    };
  }
  return {
    rules: [
      {
        userAgent: '*',
        disallow: '/',
      },
    ],
  };
}
