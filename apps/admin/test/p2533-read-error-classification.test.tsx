// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { render } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { useLiveAdminData } from '@/lib/use-live-data';
import { ApiError } from '@/lib/api';

/**
 * P2-533 (Reviewer A run #306, parent-verified) — admin READ-path errors are
 * classified + locale-aware, never raw.
 *
 * Before this row, `useLiveAdminData` (the fetch hook behind ~15 dashboard
 * pages) set `error` to the raw `e.message` — a dead API rendered Chromium's
 * "Failed to fetch" or a bare "Request failed (500)" to operators, while every
 * MUTATION surface already classified through `apiErrorToMessage` (the P2-522
 * census). The fix classifies inside the hook with the hook's own
 * `useTranslations()` root translator (AR parity per PR-Agent r1 on PR #434 —
 * the first cut shipped an EN-only catalog); the shared `LoadError` render
 * needed no change.
 *
 * Contract pinned here:
 * 1. BEHAVIORAL (EN): a 500 → `errors.server`; a fetch TypeError →
 *    `errors.network`; the apiFetch OFFLINE code → `errors.offline` (truthful
 *    on a read: apiFetch rejects pre-flight, nothing was sent); an
 *    unclassified Error → `errors.generic` (fallbackKey) and NEVER the raw
 *    message. Success path unchanged (data set, error null).
 * 2. LOCALE (AR): the same failures render the AR `errors.*` copy.
 * 3. DEAD TWIN: `lib/use-data.ts` (zero consumers, same raw-message idiom)
 *    stays deleted; no `useAdminData` re-introduction anywhere in src.
 */
const ROOT = join(__dirname, '..', '..', '..');
const HOOK = join(ROOT, 'apps', 'admin', 'src', 'lib', 'use-live-data.ts');
const DEAD = join(ROOT, 'apps', 'admin', 'src', 'lib', 'use-data.ts');
const MESSAGES = join(ROOT, 'apps', 'admin', 'src', 'messages');
const EN = JSON.parse(readFileSync(join(MESSAGES, 'en.json'), 'utf8')) as {
  errors: Record<string, string>;
};
const AR = JSON.parse(readFileSync(join(MESSAGES, 'ar.json'), 'utf8')) as {
  errors: Record<string, string>;
};

const fetchMock = vi.fn();

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  // The admin vitest config has NO vitest globals — without explicit cleanup
  // earlier hooks stay mounted with live focus/interval listeners (same
  // discipline as use-health-signals.test.tsx).
  cleanup();
  vi.unstubAllGlobals();
});

function withLocale(locale: 'en' | 'ar', messages: { errors: Record<string, string> }) {
  return function Wrapper({ children }: { children: React.ReactNode }) {
    return (
      <NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Riyadh">
        {children}
      </NextIntlClientProvider>
    );
  };
}

async function mount(locale: 'en' | 'ar') {
  const { result } = renderHook(() => useLiveAdminData<{ ok: boolean }>('/admin/things'), {
    wrapper: withLocale(locale, locale === 'ar' ? AR : EN),
  });
  await waitFor(() => expect(result.current.loading).toBe(false));
  return result;
}

describe('P2-533 — read-path errors are classified (useLiveAdminData)', () => {
  it('EN: a 500 renders errors.server copy, not the raw status message', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: 'Internal server error' }), { status: 500 }),
    );
    const result = await mount('en');
    expect(result.current.error).toBe(EN.errors.server);
    expect(result.current.error).not.toContain('Internal server error');
  });

  it('EN: a fetch TypeError renders errors.network (never "Failed to fetch")', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const result = await mount('en');
    expect(result.current.error).toBe(EN.errors.network);
    expect(result.current.error).not.toContain('Failed to fetch');
  });

  it('EN: the apiFetch OFFLINE code renders errors.offline (truthful on a read)', async () => {
    fetchMock.mockRejectedValue(
      new ApiError('You are offline. Reconnect to make changes.', 0, 'OFFLINE'),
    );
    const result = await mount('en');
    expect(result.current.error).toBe(EN.errors.offline);
  });

  it('EN: an unclassified Error falls back to errors.generic, never the raw message', async () => {
    fetchMock.mockRejectedValue(new Error('boom: secret internals'));
    const result = await mount('en');
    expect(result.current.error).toBe(EN.errors.generic);
    expect(result.current.error).not.toContain('boom');
  });

  it('AR: the same failures render the Arabic errors.* copy (PR-Agent r1 parity pin)', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: 'Internal server error' }), { status: 500 }),
    );
    const result = await mount('ar');
    expect(result.current.error).toBe(AR.errors.server);
    expect(result.current.error).not.toBe(EN.errors.server);
    expect(result.current.error).not.toContain('Internal server error');
  });

  it('success path is unchanged: data set, error null', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    const result = await mount('en');
    expect(result.current.data).toEqual({ ok: true });
    expect(result.current.error).toBeNull();
  });

  it('uses the locale translator (no hardcoded EN catalog left in the hook)', () => {
    const src = readFileSync(HOOK, 'utf8');
    expect(src).toContain('useTranslations');
    expect(src).toContain("apiErrorToMessage(e, t, 'errors.generic')");
    // The r1 EN-only catalog must not come back.
    expect(src).not.toContain("liveDataTranslate");
    expect(src).not.toContain("'errors.server':");
  });

  it('DEAD TWIN: lib/use-data.ts stays deleted; no useAdminData re-introduction', () => {
    expect(existsSync(DEAD)).toBe(false);
    const walk = (dir: string, acc: string[] = []): string[] => {
      for (const e of readdirSync(dir)) {
        const p = join(dir, e);
        if (statSync(p).isDirectory()) walk(p, acc);
        else acc.push(p);
      }
      return acc;
    };
    const srcFiles = walk(join(ROOT, 'apps', 'admin', 'src')).filter((f) =>
      /\.(ts|tsx)$/.test(f),
    );
    const offenders = srcFiles.filter(
      (f) => /useAdminData|use-data/.test(readFileSync(f, 'utf8')),
    );
    expect(offenders).toEqual([]);
  });
});
