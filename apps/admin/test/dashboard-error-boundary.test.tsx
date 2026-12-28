import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import en from '@/messages/en.json';
import ar from '@/messages/ar.json';
import DashboardError from '@/app/(dashboard)/error';

// P2-471 (run #272): the (dashboard) route-level error boundary.
//
// Pins the three contract points the PR-Agent review called out plus the
// parity/truth invariants:
//  1. copy never claims the error was "reported" — the Sentry capture is
//     env-gated (no-ops without a client DSN), so a report claim would be
//     false on any DSN-less deployment (admin production ships none);
//  2. the reset affordance calls the Next-provided reset();
//  3. the technical correlation line renders LTR.
//
// P2-523 (run #301): the raw `error.message` NEVER reaches the DOM — the
// technical line is a localized opaque correlation code (`pageErrorRef`)
// built from the Next.js digest, not from the error text. The full message
// stays with the Sentry capture for engineers.
//
// Sentry is mocked so the boundary's captureEffect can't touch the real SDK.

const captureException = vi.hoisted(() => vi.fn());
vi.mock('@sentry/nextjs', () => ({ captureException }));

function renderBoundary(locale: 'en' | 'ar', digest?: string) {
  const reset = vi.fn();
  const error = Object.assign(new Error('boom: render failed'), {
    digest,
  }) as Error & { digest?: string };
  render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar} now={new Date('2026-12-14T00:00:00Z')}>
      <DashboardError error={error} reset={reset} />
    </NextIntlClientProvider>,
  );
  return { reset, error };
}

describe('(dashboard) route error boundary (P2-471)', () => {
  afterEach(() => {
    cleanup();
    captureException.mockClear();
  });

  it('EN: title + hint render, retry calls reset, no "reported" claim', () => {
    const { reset } = renderBoundary('en');
    expect(screen.getByText(en.common.pageErrorTitle).textContent).toBe(en.common.pageErrorTitle);
    expect(screen.getByText(en.common.pageErrorHint).textContent).toBe(en.common.pageErrorHint);
    // copy-truth: the env-gated capture must never be described as a report
    expect(en.common.pageErrorHint).not.toMatch(/reported|report|notified/i);
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('AR: parity + rtl hint copy carries the same truth', () => {
    renderBoundary('ar');
    expect(screen.getByText(ar.common.pageErrorTitle).textContent).toBe(ar.common.pageErrorTitle);
    expect(screen.getByText(ar.common.pageErrorHint).textContent).toBe(ar.common.pageErrorHint);
    expect(ar.common.pageErrorHint).not.toMatch(/أُبلغ|أُبلِغ|تم إبلاغ|أبلغنا/);
  });

  it('P2-523: technical line is the LOCALIZED digest ref, LTR — never the raw error message', () => {
    renderBoundary('en', 'abc123');
    const ref = screen.getByText(en.common.pageErrorRef.replace('{digest}', 'abc123'));
    expect(ref.textContent).toBe('Technical reference: abc123');
    expect(ref.getAttribute('dir')).toBe('ltr');
    // the raw, unlocalized error text must not appear anywhere in the card
    expect(screen.queryByText(/boom: render failed/)).toBeNull();
  });

  it('P2-523: AR renders its own localized ref (parity), raw message still hidden', () => {
    renderBoundary('ar', 'xyz789');
    expect(screen.getByText(ar.common.pageErrorRef.replace('{digest}', 'xyz789')).textContent).toBe(
      ar.common.pageErrorRef.replace('{digest}', 'xyz789'),
    );
    expect(ar.common.pageErrorRef).toContain('{digest}');
    expect(screen.queryByText(/boom: render failed/)).toBeNull();
  });

  it('P2-523: no-digest errors render no reference line and no raw message', () => {
    renderBoundary('en');
    expect(screen.queryByText(/Technical reference/)).toBeNull();
    expect(screen.queryByText(/boom: render failed/)).toBeNull();
    // the localized shell still renders
    expect(screen.getByText(en.common.pageErrorTitle)).toBeTruthy();
  });

  it('Sentry capture receives the boundary error (full message preserved for engineers)', () => {
    const { error } = renderBoundary('en', 'd1');
    expect(captureException).toHaveBeenCalledWith(error, { tags: { area: 'admin-dashboard-boundary' } });
  });
});
