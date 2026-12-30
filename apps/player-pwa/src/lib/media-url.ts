/**
 * Managed media path → URL builders (P2-269, run #171; prefix fix t_a473d50a).
 *
 * MANAGED paths are written exclusively by the API media service and stored
 * path-only (`/media/venues/<venueId>/<sha256>.<ext>`, `/media/avatars/…`,
 * `/media/disputes/…`, `/media/chat/…`). EVERY serve route lives under the
 * API global prefix (`app.setGlobalPrefix('api/v1')` + `@Controller('media')`
 * → `/api/v1/media/venues|avatars|disputes|chat/*`) — there is NO root-level
 * `/media/*` route — so the builders prepend the FULL `NEXT_PUBLIC_API_URL`
 * INCLUDING its `/api/v1` suffix. The old builders stripped the suffix,
 * producing `<origin>/media/…` 404s and (on the cross-origin 404 JSON with
 * nosniff + CORP) ERR_BLOCKED_BY_ORB image failures everywhere.
 *
 * The values live in admin/partner-writable columns, so the UI accepts ONLY
 * the managed prefix per kind (no `..`, no stray chars) and renders through
 * React attribute binding — an injected `javascript:` or off-site URL can
 * never become an `<img src>` (it falls back to the letter avatar instead).
 */

const MANAGED_IMAGE_RE = /^\/media\/venues\/[A-Za-z0-9/._-]+$/;

/**
 * Managed avatar path (`/media/avatars/<userId>/<sha256>.<ext>` — written
 * exclusively by the API media service; the serve route is PUBLIC, matching
 * GET /media/avatars/* in media.controller.ts). Same managed-prefix rules as
 * the other kinds: a foreign path returns null and the caller renders its
 * fallback letter avatar.
 */
const MANAGED_AVATAR_RE = /^\/media\/avatars\/[A-Za-z0-9/._-]+$/;

/**
 * P2-432 (run #248): managed dispute-evidence path
 * (`/media/disputes/<disputeId>/<sha256>.<ext>` — the serve route is
 * auth-gated and the JWT cookie is host-wide, so a plain <img src> renders it
 * exactly like the admin console's evidence grid).
 */
const MANAGED_DISPUTE_IMAGE_RE = /^\/media\/disputes\/[A-Za-z0-9/._-]+$/;

/**
 * P1-3 media leg (run #275): managed match-chat photo
 * (`/media/chat/<matchId>/<sha256>.<ext>`). The serve route is AUTH-GATED and
 * member-scoped; the JWT cookie is host-wide, so a plain <img src> renders
 * exactly like the PWA's dispute-evidence grid. A foreign path returns null
 * and the caller renders its fallback state.
 */
const MANAGED_CHAT_IMAGE_RE = /^\/media\/chat\/[A-Za-z0-9/._-]+$/;

/**
 * P2-482 (run #294): managed DM photo
 * (`/media/dm/<conversationId>/<sha256>.<ext>`). The serve route is
 * AUTH-GATED and participant-scoped; the JWT cookie is host-wide, so a plain
 * <img src> renders exactly like the chat/dispute kinds. A foreign path
 * returns null and the caller renders its fallback state.
 */
const MANAGED_DM_IMAGE_RE = /^\/media\/dm\/[A-Za-z0-9/._-]+$/;

/**
 * FULL API base URL with the `/api/v1` suffix KEPT (t_a473d50a): the media
 * serve routes live UNDER the API prefix, so a managed path must be appended
 * to `NEXT_PUBLIC_API_URL` verbatim (trailing slash normalized). Resolved per
 * call so vitest can set the env in beforeAll (module-load order would
 * otherwise bake an empty base into the test run).
 */
function apiBase(): string {
  return (process.env.NEXT_PUBLIC_API_URL ?? '').replace(/\/+$/, '');
}

/**
 * Shared managed-path guard: null when the path is missing, does not match
 * the kind's managed prefix, or carries traversal. PR-Agent r2 (run #187): an
 * unset/empty NEXT_PUBLIC_API_URL must not silently degrade to PWA-relative
 * URLs (pointless 404s that mask the misconfiguration) — no base, no
 * renderable URL (fallback state).
 */
function managedUrl(path: string | undefined | null, re: RegExp): string | null {
  if (!path || !re.test(path) || path.includes('..')) return null;
  const base = apiBase();
  if (!base) return null;
  return `${base}${path}`;
}

/** Full URL for one managed venue-image path, or null when foreign. */
export function mediaUrl(path: string | undefined | null): string | null {
  return managedUrl(path, MANAGED_IMAGE_RE);
}

/** Full URL for one managed avatar path, or null when foreign. */
export function avatarUrl(path: string | undefined | null): string | null {
  return managedUrl(path, MANAGED_AVATAR_RE);
}

/** Full URL for one managed dispute-evidence path, or null when foreign. */
export function disputeUrl(path: string | undefined | null): string | null {
  return managedUrl(path, MANAGED_DISPUTE_IMAGE_RE);
}

/** Full URL for one managed match-chat photo path, or null when foreign. */
export function chatUrl(path: string | undefined | null): string | null {
  return managedUrl(path, MANAGED_CHAT_IMAGE_RE);
}

/** Full URL for one managed DM photo path, or null when foreign (P2-482, run #294). */
export function dmUrl(path: string | undefined | null): string | null {
  return managedUrl(path, MANAGED_DM_IMAGE_RE);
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
