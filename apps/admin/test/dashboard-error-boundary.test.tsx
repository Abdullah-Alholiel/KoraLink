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
  const { container } = render(
    <NextIntlClientProvider locale={locale} messages={locale === 'en' ? en : ar} now={new Date('2026-12-14T00:00:00Z')}>
      <DashboardError error={error} reset={reset} />
    </NextIntlClientProvider>,
  );
  return { reset, error, container };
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

  it('P2-523: technical line is the LOCALIZED digest ref, digest-scoped LTR — never the raw error message', () => {
    const { container } = renderBoundary('en', 'abc123');
    // t.rich splits the line: the {digest} placeholder chunk renders inside a
    // dedicated span; the paragraph carries the combined localized text.
    const span = screen.getByText('abc123');
    expect(span.getAttribute('dir')).toBe('ltr');
    const p = span.closest('p');
    expect(p?.textContent).toBe('Technical reference: abc123');
    // PR-Agent r1: dir=ltr is NOT on the paragraph — the AR label keeps the
    // card's base direction.
    expect(p?.getAttribute('dir')).toBeNull();
    // the raw, unlocalized error text must not appear anywhere in the card
    expect(container.textContent).not.toContain('boom: render failed');
  });

  it('P2-523: AR renders its own localized ref (parity), raw message still hidden', () => {
    const { container } = renderBoundary('ar', 'xyz789');
    const span = screen.getByText('xyz789');
    expect(span.getAttribute('dir')).toBe('ltr');
    const p = span.closest('p');
    expect(p?.textContent).toBe(ar.common.pageErrorRef.replace('<code>', '').replace('</code>', '').replace('{digest}', 'xyz789'));
    expect(ar.common.pageErrorRef).toContain('{digest}');
    expect(ar.common.pageErrorRef).toContain('<code>');
    expect(container.textContent).not.toContain('boom: render failed');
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
