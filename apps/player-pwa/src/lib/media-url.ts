/**
 * Venue photo URL builder (P2-269, run #171).
 *
 * `venues.images` rows are MANAGED paths written exclusively by the API media
 * service (`/media/venues/<venueId>/<sha256>.<ext>` — migration 0057 jsonb,
 * admin/partner uploads through POST /media/venues). The values live in a
 * jsonb column that admins/partners can technically write arbitrary strings
 * into, so the UI accepts ONLY the managed prefix (no `..`, no stray chars)
 * and renders through React attribute binding — an injected `javascript:` or
 * off-site URL can never become an `<img src>` (it falls back to the letter
 * avatar instead).
 */

const MANAGED_IMAGE_RE = /^\/media\/venues\/[A-Za-z0-9/._-]+$/;

/**
 * P2-432 (run #248): full URL for one MANAGED dispute-evidence path
 * (`/media/disputes/<disputeId>/<sha256>.<ext>` — written exclusively by the
 * API media service; the serve route is auth-gated and the JWT cookie is
 * host-wide, so a plain <img src> renders it exactly like the admin console's
 * evidence grid). Same managed-prefix rules as mediaUrl.
 */
const MANAGED_DISPUTE_IMAGE_RE = /^\/media\/disputes\/[A-Za-z0-9/._-]+$/;

/**
 * P1-3 media leg (run #275): full URL for one MANAGED match-chat photo
 * (`/media/chat/<matchId>/<sha256>.<ext>` — written exclusively by the API
 * media service). The serve route is AUTH-GATED and member-scoped; the JWT
 * cookie is host-wide, so a plain <img src> renders exactly like the PWA's
 * dispute-evidence grid. Same managed-prefix rules as mediaUrl/disputeUrl:
 * a foreign path returns null and the caller renders its fallback state.
 */
const MANAGED_CHAT_IMAGE_RE = /^\/media\/chat\/[A-Za-z0-9/._-]+$/;

/** Full URL for one managed match-chat photo path, or null when foreign. */
export function chatUrl(path: string | undefined | null): string | null {
  if (!path || !MANAGED_CHAT_IMAGE_RE.test(path) || path.includes('..')) return null;
  const origin = (process.env.NEXT_PUBLIC_API_URL ?? '')
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '');
  if (!origin) return null;
  return `${origin}${path}`;
}

/** Full URL for one managed dispute-evidence path, or null when foreign. */
export function disputeUrl(path: string | undefined | null): string | null {
  if (!path || !MANAGED_DISPUTE_IMAGE_RE.test(path) || path.includes('..')) return null;
  const origin = (process.env.NEXT_PUBLIC_API_URL ?? '')
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '');
  if (!origin) return null;
  return `${origin}${path}`;
}

/**
 * Full URL for one managed venue-image path, or null when the path is
 * missing/foreign (caller renders its fallback state).
 */
export function mediaUrl(path: string | undefined | null): string | null {
  if (!path || !MANAGED_IMAGE_RE.test(path) || path.includes('..')) return null;
  // Resolved per call so vitest can set the env in beforeAll (module-load
  // order would otherwise bake an empty origin into the test run).
  const origin = (process.env.NEXT_PUBLIC_API_URL ?? '')
    .replace(/\/+$/, '')
    .replace(/\/api\/v1$/, '');
  // PR-Agent r2 (run #187): an unset/empty NEXT_PUBLIC_API_URL must not
  // silently degrade to PWA-relative URLs (pointless 404s that mask the
  // misconfiguration) — no origin, no renderable URL (fallback state).
  if (!origin) return null;
  return `${origin}${path}`;
}

/** First renderable photo URL for a venue images array (null = fallback). */
export function firstVenueImage(images: unknown): string | null {
  if (!Array.isArray(images)) return null;
  for (const p of images) {
    if (typeof p === 'string') {
      const url = mediaUrl(p);
      if (url) return url;
    }
  }
  return null;
}
