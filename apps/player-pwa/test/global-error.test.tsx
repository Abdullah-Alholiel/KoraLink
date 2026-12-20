import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import GlobalError from '@/app/global-error';
import { captureError } from '@/providers/ObservabilityProvider';
import {
    crashLocale,
    resolveCrashCopy,
} from '@/lib/crash-copy';
import { SUPPORT_EMAIL } from '@/lib/support-contact';

// The reporter is an integration point, not the unit under test.
vi.mock('@/providers/ObservabilityProvider', () => ({
    captureError: vi.fn(),
}));

const setUrl = (path: string) => {
    window.history.pushState({}, '', path);
};

const setCookieLocale = (locale: 'ar' | 'en' | null) => {
    if (locale === null) {
        document.cookie = 'NEXT_LOCALE=; path=/; max-age=0';
    } else {
        document.cookie = `NEXT_LOCALE=${locale}; path=/`;
    }
};

beforeEach(() => {
    setCookieLocale(null);
    window.localStorage.clear();
    vi.clearAllMocks();
});

afterEach(() => {
    cleanup();
    setUrl('/');
});

describe('crashLocale detection order', () => {
    it('URL path prefix wins (strongest intent) — /en', () => {
        setUrl('/en/matches');
        expect(crashLocale()).toBe('en');
    });

    it('URL path prefix wins — /ar', () => {
        setUrl('/ar/matches');
        expect(crashLocale()).toBe('ar');
    });

    it('falls back to the NEXT_LOCALE cookie on unprefixed URLs', () => {
        setUrl('/some-crashed-page');
        setCookieLocale('en');
        expect(crashLocale()).toBe('en');
    });

    it('falls back to the localStorage mirror when the cookie is absent', () => {
        setUrl('/some-crashed-page');
        setCookieLocale(null);
        window.localStorage.setItem('koralink_locale', 'en');
        expect(crashLocale()).toBe('en');
    });

    it('defaults to ar (app default locale) with no signals', () => {
        setUrl('/some-crashed-page');
        setCookieLocale(null);
        expect(crashLocale()).toBe('ar');
    });
});

describe('resolveCrashCopy', () => {
    it('returns rtl + ar for the ar locale', () => {
        setUrl('/ar');
        const copy = resolveCrashCopy();
        expect(copy.lang).toBe('ar');
        expect(copy.dir).toBe('rtl');
        expect(copy.heading).toBe(arMessages.errors.crashTitle);
    });

    it('returns ltr + en for the en locale', () => {
        setUrl('/en');
        const copy = resolveCrashCopy();
        expect(copy.lang).toBe('en');
        expect(copy.dir).toBe('ltr');
        expect(copy.heading).toBe(enMessages.errors.crashTitle);
    });

    it('replaces the {email} placeholder with SUPPORT_EMAIL (single source)', () => {
        setUrl('/en');
        const copy = resolveCrashCopy();
        expect(copy.whatNext).toContain(SUPPORT_EMAIL);
        expect(copy.whatNext).not.toContain('{email}');
    });

    it('static map stays string-identical to the errors.crash* i18n keys (both locales)', () => {
        // The component renders from the static map (no next-intl in this
        // boundary); this pin makes the parity walk govern crash copy too.
        // whatNext compares the FULL string after substituting the email
        // (PR-Agent r2 on PR #408: a prefix-only pin lets the tail drift).
        setUrl('/en');
        expect(resolveCrashCopy().body).toBe(enMessages.errors.crashBody);
        expect(resolveCrashCopy().retry).toBe(enMessages.errors.crashRetry);
        expect(resolveCrashCopy().whatNext).toBe(
            enMessages.errors.crashWhatNext.replaceAll('{email}', SUPPORT_EMAIL),
        );
        setUrl('/ar');
        expect(resolveCrashCopy().body).toBe(arMessages.errors.crashBody);
        expect(resolveCrashCopy().retry).toBe(arMessages.errors.crashRetry);
        expect(resolveCrashCopy().whatNext).toBe(
            arMessages.errors.crashWhatNext.replaceAll('{email}', SUPPORT_EMAIL),
        );
    });
});

describe('GlobalError render', () => {
    const boom = (digest?: string): Error & { digest?: string } => {
        const err = new Error('simulated root crash') as Error & { digest?: string };
        if (digest) err.digest = digest;
        return err;
    };

    it('EN user gets EN copy, lang=en, dir=ltr, h1 heading (P2-490)', () => {
        setUrl('/en/matches');
        render(<GlobalError error={boom()} reset={() => {}} />);
        // jsdom hoists <html> attributes onto the document root element.
        expect(document.documentElement.getAttribute('lang')).toBe('en');
        expect(document.documentElement.getAttribute('dir')).toBe('ltr');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
            enMessages.errors.crashTitle,
        );
    });

    it('ar default gets Arabic copy, lang=ar, dir=rtl', () => {
        setUrl('/matches');
        render(<GlobalError error={boom()} reset={() => {}} />);
        expect(document.documentElement.getAttribute('lang')).toBe('ar');
        expect(document.documentElement.getAttribute('dir')).toBe('rtl');
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(
            arMessages.errors.crashTitle,
        );
    });

    it('crash region is announced (role=alert)', () => {
        setUrl('/en');
        render(<GlobalError error={boom()} reset={() => {}} />);
        expect(screen.getByRole('alert')).toBeInTheDocument();
    });

    it('shows the digest code + what-next sentence when a digest exists', () => {
        setUrl('/en');
        render(<GlobalError error={boom('abc123')} reset={() => {}} />);
        expect(screen.getByText('abc123')).toBeInTheDocument();
        expect(screen.getByText((_, el) => el?.textContent === `Send this code to ${SUPPORT_EMAIL} — it helps us find your report and fix what broke.`)).toBeInTheDocument();
    });

    it('omits the digest code + what-next sentence when there is no digest (truthful copy)', () => {
        setUrl('/en');
        render(<GlobalError error={boom()} reset={() => {}} />);
        expect(screen.queryByText(SUPPORT_EMAIL)).not.toBeInTheDocument();
    });

    it('retry is a real button (type=button) and flips aria-busy after click', async () => {
        const user = userEvent.setup();
        setUrl('/en');
        const { rerender } = render(<GlobalError error={boom()} reset={() => {}} />);
        const retry = screen.getByRole('button', { name: enMessages.errors.crashRetry });
        expect(retry).toHaveAttribute('type', 'button');
        expect(retry).toHaveAttribute('aria-busy', 'false');
        await user.click(retry);
        expect(retry).toHaveAttribute('aria-busy', 'true');
    });

    it('a re-crash after retry re-enables the button (no stuck aria-busy)', async () => {
        const user = userEvent.setup();
        setUrl('/en');
        const first = boom('d-first');
        const { rerender } = render(<GlobalError error={first} reset={() => {}} />);
        const retry = screen.getByRole('button', { name: enMessages.errors.crashRetry });
        await user.click(retry);
        expect(retry).toHaveAttribute('aria-busy', 'true');
        // The retried render throws again with a NEW error object.
        rerender(<GlobalError error={boom('d-second')} reset={() => {}} />);
        expect(retry).toHaveAttribute('aria-busy', 'false');
    });

    it('reports the error through captureError exactly once per error', () => {
        setUrl('/en');
        const err = boom('d1');
        render(<GlobalError error={err} reset={() => {}} />);
        expect(vi.mocked(captureError)).toHaveBeenCalledTimes(1);
        expect(vi.mocked(captureError)).toHaveBeenCalledWith(err, { scope: 'global-error' });
    });
});
