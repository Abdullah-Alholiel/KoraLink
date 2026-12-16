import type { MetadataRoute } from 'next';
import { INDEXING_ENABLED } from '@/lib/indexing';

/**
 * Run #277 (worker request D-20261216-02): robots directives for the
 * invite-beta PWA. Default = disallow everything (noindex while invite-only).
 * When NEXT_PUBLIC_INDEXING_ENABLED=true (build-time), allow public pages and
 * point at the sitemap (sitemap.xml itself lands with the indexing flip).
 * The layout metadata carries the matching page-level noindex — see
 * src/lib/indexing.ts for why both layers exist.
 */
const BASE_URL = process.env.NEXT_PUBLIC_APP_URL || 'https://app.koralink.sa';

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
      sitemap: `${BASE_URL}/sitemap.xml`,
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
