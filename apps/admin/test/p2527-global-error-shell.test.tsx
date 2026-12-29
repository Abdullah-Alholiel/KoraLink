import { readFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import en from '@/messages/en.json';
import ar from '@/messages/ar.json';

// P2-527 (run #302): the GLOBAL error boundary (own <html>/<body>, rendered
// outside the root layout, no provider ancestor) used to be hardcoded English
// ("Something went wrong / The error has been reported / Try again") with no
// i18n and no correlation ref — PR #428 (P2-523) fixed the (dashboard)
// boundary but the outer shell was left behind. Pins:
//  1. localized title/hint/ref/button from the shared `common` keys (EN+AR),
//     self-provided via the boundary's own NextIntlClientProvider;
//  2. digest-scoped LTR correlation line, never the raw error.message;
//  3. copy truth: no "reported" claim (the Sentry capture is env-gated —
//     admin production ships no client DSN) and no sidebar promise (the
//     shell-level error blanks the sidebar) — `common.pageErrorShellHint`;
//  4. source tripwire: the hardcoded-English shell never comes back.

const captureException = vi.hoisted(() => vi.fn());
vi.mock('@sentry/nextjs', () => ({ captureException }));

import GlobalError from '@/app/global-error';

function renderShell(locale: 'en' | 'ar', digest?: string) {
  const reset = vi.fn();
  const error = Object.assign(new Error('boom: shell failed'), {
    digest,
  }) as Error & { digest?: string };
  if (locale === 'ar') {
    window.localStorage.setItem('admin_locale', 'ar');
  }
  const { container } = render(<GlobalError error={error} reset={reset} />);
  return { reset, error, container };
}

describe('global error shell boundary (P2-527)', () => {
  afterEach(() => {
    cleanup();
    captureException.mockClear();
    window.localStorage.clear();
  });

  it('EN: localized title + shell hint render, retry calls reset, no false claims', () => {
    const { reset } = renderShell('en');
    expect(screen.getByText(en.common.pageErrorTitle).textContent).toBe(
      en.common.pageErrorTitle,
    );
    expect(screen.getByText(en.common.pageErrorShellHint).textContent).toBe(
      en.common.pageErrorShellHint,
    );
    // copy-truth: the env-gated capture must never be described as a report,
    // the shell hint must not promise the sidebar (it is blanked here), and
    // no positional reference word (the ref line may not render at all)
    expect(en.common.pageErrorShellHint).not.toMatch(/sidebar|reported|notified|above|below/i);
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(reset).toHaveBeenCalledTimes(1);
  });

  it('AR: parity — localized shell renders in Arabic after the locale store init', () => {
    renderShell('ar');
    expect(screen.getByText(ar.common.pageErrorTitle).textContent).toBe(
      ar.common.pageErrorTitle,
    );
    expect(screen.getByText(ar.common.pageErrorShellHint).textContent).toBe(
      ar.common.pageErrorShellHint,
    );
    expect(ar.common.pageErrorShellHint).not.toMatch(
      /القائمة الجانبية|أُبلغ|تم إبلاغ|أعلاه|أدناه/,
    );
  });

  it('PR-Agent r1: direction is owned — the document flips rtl for ar, and the self-owned <html> renders dir', () => {
    // jsdom cannot host a nested <html> (attributes are stripped), so the
    // static attribute is pinned at source level and the RUNTIME behavior
    // via the mount effect (initAdminLocale -> applyDocumentLocale).
    const src = readFileSync(join(__dirname, '../src/app/global-error.tsx'), 'utf8');
    // tolerant of reformat/quote-style (PR-Agent r2 MINOR) while still
    // pinning the intent: the JSX <html> tag carries lang AND a
    // locale-driven dir (bare-word/negative forms false-positive on this
    // docblock, which quotes <html> as history)
    expect(src).toMatch(/<html\s+lang=\{locale\}[^>]*dir=\{[^}]*'rtl'[^}]*\}/);
    // runtime: mount effect applies the direction to the real document
    renderShell('en');
    expect(document.documentElement.dir).toBe('ltr');
    cleanup();
    document.documentElement.dir = '';
    renderShell('ar');
    expect(document.documentElement.dir).toBe('rtl');
    expect(document.documentElement.lang).toBe('ar');
  });

  it('digest ref: localized, digest-scoped LTR — never the raw error message', () => {
    const { container } = renderShell('en', 'shell-d1');
    const span = screen.getByText('shell-d1');
    expect(span.getAttribute('dir')).toBe('ltr');
    const p = span.closest('p');
    expect(p?.textContent).toBe('Technical reference: shell-d1');
    expect(p?.getAttribute('dir')).toBeNull();
    expect(container.textContent).not.toContain('boom: shell failed');
  });

  it('no-digest errors render no reference line and no raw message', () => {
    renderShell('en');
    expect(screen.queryByText(/Technical reference/)).toBeNull();
    expect(screen.queryByText(/boom: shell failed/)).toBeNull();
    expect(screen.getByText(en.common.pageErrorTitle)).toBeTruthy();
  });

  it('Sentry capture receives the shell error with the global-boundary tag', () => {
    const { error } = renderShell('en', 'd9');
    expect(captureException).toHaveBeenCalledWith(error, {
      tags: { area: 'admin-global-boundary' },
    });
  });

  it('source tripwire: the hardcoded English shell never returns', () => {
    const src = readFileSync(join(__dirname, '../src/app/global-error.tsx'), 'utf8');
    // JSX text-node forms only — bare-word regexes would false-positive on
    // this file's own docblock, which QUOTES the old shell copy as history.
    expect(src).not.toMatch(/>Something went wrong</);
    expect(src).not.toMatch(/>The error has been reported</);
    expect(src).not.toMatch(/>Try again</);
    // and the shell hint key is wired from i18n, not an inline literal
    expect(src).toContain('pageErrorShellHint');
  });

  it('copy parity: pageErrorShellHint exists in BOTH locales, same shape', () => {
    expect(typeof en.common.pageErrorShellHint).toBe('string');
    expect(typeof ar.common.pageErrorShellHint).toBe('string');
    expect(en.common.pageErrorShellHint.length).toBeGreaterThan(10);
    expect(ar.common.pageErrorShellHint.length).toBeGreaterThan(10);
  });
});
