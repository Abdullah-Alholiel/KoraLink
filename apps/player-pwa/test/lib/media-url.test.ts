import { describe, it, expect, beforeAll } from 'vitest';
import {
  mediaUrl,
  avatarUrl,
  disputeUrl,
  chatUrl,
  firstVenueImage,
} from '@/lib/media-url';

/**
 * P2-269 (run #171): managed media path → cross-origin media URL.
 * The managed-prefix guard is the XSS/foreign-content contract: values in
 * admin/partner-writable columns that are NOT `/media/<kind>/…` paths must
 * never become <img src>.
 *
 * t_a473d50a: builders prepend the FULL NEXT_PUBLIC_API_URL INCLUDING the
 * `/api/v1` suffix — every media serve route lives under the API global
 * prefix (`/api/v1/media/*`), and there is NO root-level `/media/*` route.
 * The old strip behavior produced origin-level `/media/…` 404s (and
 * ERR_BLOCKED_BY_ORB on the cross-origin 404 JSON).
 */
const API_BASE = 'https://media.example/api/v1';
const url = (p: string) => `${API_BASE}${p}`;

beforeAll(() => {
  // trailing slash + /api/v1 suffix both present — pins the KEEP-prefix
  // behavior (trailing slash normalized, /api/v1 preserved verbatim)
  process.env.NEXT_PUBLIC_API_URL = 'https://media.example/api/v1/';
});

describe('mediaUrl', () => {
  it('builds the full API URL (api/v1 kept) for a managed venue path', () => {
    expect(mediaUrl('/media/venues/abc-123/def.jpg')).toBe(url('/media/venues/abc-123/def.jpg'));
  });

  it('rejects foreign paths (no managed prefix)', () => {
    expect(mediaUrl('https://evil.example/x.jpg')).toBeNull();
    expect(mediaUrl('/uploads/sneaky.jpg')).toBeNull();
    expect(mediaUrl('javascript:alert(1)')).toBeNull();
    // a managed path of a DIFFERENT kind is still foreign for this builder
    expect(mediaUrl('/media/avatars/u1/a.png')).toBeNull();
  });

  it('rejects empty/null/undefined', () => {
    expect(mediaUrl('')).toBeNull();
    expect(mediaUrl(null)).toBeNull();
    expect(mediaUrl(undefined)).toBeNull();
  });

  it('rejects paths with traversal or stray characters', () => {
    expect(mediaUrl('/media/venues/../secret')).toBeNull();
    expect(mediaUrl('/media/venues/a b.jpg')).toBeNull();
  });
});

describe('avatarUrl', () => {
  it('builds the full API URL for a managed avatar path', () => {
    expect(avatarUrl('/media/avatars/u1/sha256.png')).toBe(url('/media/avatars/u1/sha256.png'));
  });

  it('rejects foreign paths (incl. other managed kinds)', () => {
    expect(avatarUrl('https://evil.example/a.png')).toBeNull();
    expect(avatarUrl('/media/venues/abc-123/def.jpg')).toBeNull();
    expect(avatarUrl('/en/media/avatars/u1/a.png')).toBeNull();
  });

  it('rejects empty/null/undefined', () => {
    expect(avatarUrl('')).toBeNull();
    expect(avatarUrl(null)).toBeNull();
    expect(avatarUrl(undefined)).toBeNull();
  });

  it('rejects traversal and stray characters', () => {
    expect(avatarUrl('/media/avatars/../secret')).toBeNull();
    expect(avatarUrl('/media/avatars/a b.png')).toBeNull();
  });
});

describe('disputeUrl', () => {
  it('builds the full API URL for a managed dispute-evidence path', () => {
    expect(disputeUrl('/media/disputes/d1/sha256.jpg')).toBe(url('/media/disputes/d1/sha256.jpg'));
  });

  it('rejects foreign paths (incl. other managed kinds)', () => {
    expect(disputeUrl('/media/chat/m1/sha256.jpg')).toBeNull();
    expect(disputeUrl('javascript:alert(1)')).toBeNull();
  });
});

describe('chatUrl', () => {
  it('builds the full API URL for a managed chat photo path', () => {
    expect(chatUrl('/media/chat/m1/sha256.webp')).toBe(url('/media/chat/m1/sha256.webp'));
  });

  it('rejects foreign paths (incl. other managed kinds)', () => {
    expect(chatUrl('/media/avatars/u1/sha256.png')).toBeNull();
    expect(chatUrl('/media/venues/abc-123/def.jpg')).toBeNull();
  });
});

describe('firstVenueImage', () => {
  it('returns the first renderable URL', () => {
    expect(
      firstVenueImage(['/media/venues/v1/a.jpg', '/media/venues/v1/b.jpg']),
    ).toBe(url('/media/venues/v1/a.jpg'));
  });

  it('returns null (not a PWA-relative URL) when the API env is unset (PR-Agent r2)', () => {
    const saved = process.env.NEXT_PUBLIC_API_URL;
    delete process.env.NEXT_PUBLIC_API_URL;
    try {
      expect(mediaUrl('/media/venues/v1/a.jpg')).toBeNull();
      expect(avatarUrl('/media/avatars/u1/a.png')).toBeNull();
      expect(firstVenueImage(['/media/venues/v1/a.jpg'])).toBeNull();
    } finally {
      process.env.NEXT_PUBLIC_API_URL = saved;
    }
  });

  it('skips foreign entries and finds the first managed one', () => {
    expect(firstVenueImage(['https://evil.example/x.jpg', '/media/venues/v1/ok.jpg'])).toBe(
      url('/media/venues/v1/ok.jpg'),
    );
  });

  it('returns null for empty array / missing / malformed shapes', () => {
    expect(firstVenueImage([])).toBeNull();
    expect(firstVenueImage(undefined)).toBeNull();
    expect(firstVenueImage(null)).toBeNull();
    expect(firstVenueImage('not-an-array')).toBeNull();
    expect(firstVenueImage([42])).toBeNull();
  });
});
