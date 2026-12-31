// @vitest-environment jsdom
import { describe, expect, it, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, cleanup } from '@testing-library/react';
import { readFileSync, existsSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { useLiveAdminData } from '@/lib/use-live-data';
import { ApiError } from '@/lib/api';

/**
 * P2-533 (Reviewer A run #306, parent-verified) — admin READ-path errors are
 * classified, never raw.
 *
 * Before this row, `useLiveAdminData` (the fetch hook behind ~15 dashboard
 * pages) set `error` to the raw `e.message` — a dead API rendered Chromium's
 * "Failed to fetch" or a bare "Request failed (500)" to operators, while every
 * MUTATION surface already classified through `apiErrorToMessage` (the P2-522
 * census). The fix classifies inside the hook; the shared `LoadError` render
 * needed no change.
 *
 * Contract pinned here:
 * 1. BEHAVIORAL: a 500 → `errors.server` copy; a fetch TypeError →
 *    `errors.network`; the apiFetch OFFLINE code → the read-adapted offline
 *    line; an unclassified Error → `errors.generic` (fallbackKey) and NEVER
 *    the raw message. Success path unchanged (data set, error null).
 * 2. DRIFT: the hook's verbatim catalog entries stay byte-equal to
 *    `messages/en.json` `errors.*`; the read-adapted entries stay the
 *    documented read-flavored rewordings (a fetch never "sends" anything).
 * 3. DEAD TWIN: `lib/use-data.ts` (zero consumers, same raw-message idiom)
 *    stays deleted; no `useAdminData` re-introduction anywhere in src.
 */
const ROOT = join(__dirname, '..', '..', '..');
const HOOK = join(ROOT, 'apps', 'admin', 'src', 'lib', 'use-live-data.ts');
const DEAD = join(ROOT, 'apps', 'admin', 'src', 'lib', 'use-data.ts');
const EN = JSON.parse(
  readFileSync(join(ROOT, 'apps', 'admin', 'src', 'messages', 'en.json'), 'utf8'),
) as { errors: Record<string, string> };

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

async function renderHookWithData() {
  const { result } = renderHook(() => useLiveAdminData<{ ok: boolean }>('/admin/things'));
  await waitFor(() => expect(result.current.loading).toBe(false));
  return result;
}

describe('P2-533 — read-path errors are classified (useLiveAdminData)', () => {
  it('a 500 renders the errors.server copy, not the raw status message', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ message: 'Internal server error' }), { status: 500 }),
    );
    const result = await renderHookWithData();
    expect(result.current.error).toBe(EN.errors.server);
    expect(result.current.error).not.toContain('Internal server error');
  });

  it('a fetch TypeError renders the errors.network copy (never "Failed to fetch")', async () => {
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    const result = await renderHookWithData();
    expect(result.current.error).toBe(EN.errors.network);
    expect(result.current.error).not.toContain('Failed to fetch');
  });

  it('the apiFetch OFFLINE code renders the read-adapted offline line', async () => {
    fetchMock.mockRejectedValue(
      new ApiError('You are offline. Reconnect to make changes.', 0, 'OFFLINE'),
    );
    const result = await renderHookWithData();
    expect(result.current.error).toBe("You're offline — reconnect to load this data.");
  });

  it('an unclassified Error falls back to errors.generic and NEVER the raw message', async () => {
    fetchMock.mockRejectedValue(new Error('boom: secret internals'));
    const result = await renderHookWithData();
    expect(result.current.error).toBe(EN.errors.generic);
    expect(result.current.error).not.toContain('boom');
  });

  it('success path is unchanged: data set, error null', async () => {
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), { status: 200 }),
    );
    const result = await renderHookWithData();
    expect(result.current.data).toEqual({ ok: true });
    expect(result.current.error).toBeNull();
  });

  it('DRIFT: verbatim catalog entries stay byte-equal to messages/en.json errors.*', () => {
    const src = readFileSync(HOOK, 'utf8');
    // VERBATIM set: the buckets whose en.json copy is already true for a fetch.
    const verbatim: Array<[string, string]> = [
      ['errors.auth', EN.errors.auth],
      ['errors.generic', EN.errors.generic],
      ['errors.network', EN.errors.network],
      ['errors.rate', EN.errors.rate],
      ['errors.server', EN.errors.server],
    ];
    for (const [key, copy] of verbatim) {
      expect(src).toContain(`'${key}': '${copy.replace(/'/g, "\\'")}'`);
    }
    // READ-ADAPTED set: mutation-flavored copy must NOT leak into the read path.
    expect(src).toContain("reconnect to load this data.");
    expect(src).not.toContain('Nothing was sent');
    expect(src).not.toContain('no changes were saved');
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
    const offenders = srcFiles.filter((f) => /useAdminData|use-data/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
