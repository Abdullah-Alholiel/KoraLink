import { describe, it, expect } from 'vitest';
import {
  LEGAL_PAGE_SEGMENTS,
  PUBLIC_PAGE_SEGMENTS,
  isPublicPagePathname,
  isLegalPagePathname,
} from '@/lib/public-routes';

// t_8040555a: the public-surface list is a security-relevant seam — everything
// NOT listed here must stay protected (fail-closed). These pins keep the
// segment semantics exact: next-intl middleware forces /{locale}/<segment>,
// so pathname[2] is the page segment and anything else is NOT public.

describe('public-routes seam (t_8040555a)', () => {
  it('lists exactly the legal/contact pages + the auth-flow trio', () => {
    expect([...LEGAL_PAGE_SEGMENTS].sort()).toEqual(['contact', 'privacy', 'terms']);
    expect([...PUBLIC_PAGE_SEGMENTS].sort()).toEqual([
      'complete-profile',
      'contact',
      'login',
      'privacy',
      'terms',
      'verify',
    ]);
  });

  it('legal pages are public in BOTH locales (the consent surfaces)', () => {
    for (const locale of ['en', 'ar']) {
      expect(isPublicPagePathname(`/${locale}/terms`)).toBe(true);
      expect(isPublicPagePathname(`/${locale}/privacy`)).toBe(true);
      expect(isPublicPagePathname(`/${locale}/contact`)).toBe(true);
      expect(isLegalPagePathname(`/${locale}/terms`)).toBe(true);
      expect(isLegalPagePathname(`/${locale}/privacy`)).toBe(true);
      expect(isLegalPagePathname(`/${locale}/contact`)).toBe(true);
    }
  });

  it('auth-flow trio is public but NOT in the legal (overlay-exempt) subset', () => {
    for (const locale of ['en', 'ar']) {
      expect(isPublicPagePathname(`/${locale}/login`)).toBe(true);
      expect(isPublicPagePathname(`/${locale}/verify`)).toBe(true);
      expect(isPublicPagePathname(`/${locale}/complete-profile`)).toBe(true);
      expect(isLegalPagePathname(`/${locale}/login`)).toBe(false);
      expect(isLegalPagePathname(`/${locale}/verify`)).toBe(false);
      expect(isLegalPagePathname(`/${locale}/complete-profile`)).toBe(false);
    }
  });

  it('fail-closed: every other route is NOT public (protected as before)', () => {
    expect(isPublicPagePathname('/en/wallet')).toBe(false);
    expect(isPublicPagePathname('/ar/play')).toBe(false);
    expect(isPublicPagePathname('/en/match/123')).toBe(false);
    expect(isPublicPagePathname('/en/clubs')).toBe(false);
    // Segment must match EXACTLY — no prefix/suffix sneaking in.
    expect(isPublicPagePathname('/en/termsy')).toBe(false);
    expect(isPublicPagePathname('/en/admin/terms')).toBe(false);
  });

  it('fail-closed on malformed/null pathnames (Next 15 null contract)', () => {
    expect(isPublicPagePathname(null)).toBe(false);
    expect(isPublicPagePathname(undefined)).toBe(false);
    expect(isPublicPagePathname('')).toBe(false);
    expect(isPublicPagePathname('/')).toBe(false);
    expect(isPublicPagePathname('/terms')).toBe(false); // no locale segment
    expect(isLegalPagePathname(null)).toBe(false);
    expect(isLegalPagePathname('/terms')).toBe(false);
  });
});
