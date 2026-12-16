/**
 * Structure regression guard — ROUTE BOUNDARIES (P2-138).
 *
 * Every hot (main) route and match/[id] ships a route-level loading skeleton,
 * and the (main) group + match/[id] ship scoped error boundaries that report
 * via captureError and render classified copy through the shared RouteError.
 */
import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const PWA_ROOT = join(__dirname, '../../');
const src = (p: string) => readFileSync(join(PWA_ROOT, p), 'utf8');

const LOADING = [
  'src/app/[locale]/(main)/play/loading.tsx',
  'src/app/[locale]/(main)/wallet/loading.tsx',
  'src/app/[locale]/(main)/messages/loading.tsx',
  'src/app/[locale]/(main)/my-games/loading.tsx',
  'src/app/[locale]/(main)/clubs/loading.tsx',
  'src/app/[locale]/(main)/profile/loading.tsx',
  'src/app/[locale]/(main)/settings/loading.tsx',
  'src/app/[locale]/match/[id]/loading.tsx',
  // P2-180 (run #124): standalone club-detail route ships its own skeleton.
  'src/app/[locale]/clubs/[id]/loading.tsx',
  // Run #192 (Reviewer B 5-state gap): reports was the last (main) route
  // without one — first paint flashed empty before the page spinner.
  'src/app/[locale]/(main)/reports/loading.tsx',
  // P2-472 (run #272, Reviewer B M-1): personal-info was the last (main)
  // route without a skeleton — first paint flashed unstyled before the
  // sticky header + form rows mounted.
  'src/app/[locale]/(main)/personal-info/loading.tsx',
];

const ERRORS = [
  'src/app/[locale]/(main)/error.tsx',
  'src/app/[locale]/match/[id]/error.tsx',
  // P2-180 (run #124): clubs/[id] is OUTSIDE (main) — the (main)/layout
  // surface boundary never covers it, so it needs its own scoped boundary.
  'src/app/[locale]/clubs/[id]/error.tsx',
  // Run #192 (Reviewer B P1): wallet is a money surface and my-games a hot
  // route — a crash there must stay scoped with classified copy + retry
  // (RouteError), not fall to the generic group boundary.
  'src/app/[locale]/(main)/wallet/error.tsx',
  'src/app/[locale]/(main)/my-games/error.tsx',
  // P2-472 (run #272, Reviewer B M-2): play is the landing feed — a crash
  // there gets a scoped boundary with classified copy + retry, matching the
  // clubs/wallet/my-games matrix.
  'src/app/[locale]/(main)/play/error.tsx',
];

const ROUTE_ERROR = 'src/components/layout/RouteError.tsx';

describe('route boundaries (P2-138)', () => {
  it.each(LOADING)('%s exists as a status skeleton with localized label', (file) => {
    expect(existsSync(join(PWA_ROOT, file))).toBe(true);
    const s = src(file);
    expect(s).toContain('role="status"');
    // PR-Agent r1: aria-label must come from i18n (common.loading), never a
    // hardcoded English string — Arabic screen-reader users hear Arabic.
    expect(s).toContain("useTranslations('common')");
    expect(s).toContain("aria-label={t('loading')}");
    expect(s).not.toContain('aria-label="Loading"');
  });

  it.each(ERRORS)('%s is a client boundary wired to reset + RouteError', (file) => {
    expect(existsSync(join(PWA_ROOT, file))).toBe(true);
    const s = src(file);
    expect(s).toContain("'use client'");
    expect(s).toContain('reset={reset}');
    expect(s).toContain("from '@/components/layout/RouteError'");
    expect(s).not.toContain('common.error');
  });

  it('RouteError reports via captureError and renders classified copy', () => {
    const s = src(ROUTE_ERROR);
    expect(s).toContain('captureError(error');
    expect(s).toContain('errorKey(classifyError(error))');
    expect(s).toContain('onClick={reset}');
    expect(s).not.toContain('common.error');
  });
});
