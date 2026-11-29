import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchAllForExportOffset } from '@/lib/fetch-all-for-export';

/**
 * Offset-walk export primitive (run #243) — mirrors the fetchAllForExport
 * contract, on the limit/offset paging shape GET /partner/matches uses.
 * URL-routed mockResolvedValue beats Once-values (watcher-suite lesson):
 * every page fetch reads its own route key.
 */

const { api } = vi.hoisted(() => ({
  api: { get: vi.fn() },
}));

vi.mock('@/lib/api', () => ({ api }));

type Page = Record<string, unknown>;

function routePages(pages: Page[]) {
  api.get.mockImplementation((url: string) => {
    const offset = Number(new URL(url, 'https://x.test').searchParams.get('offset') ?? '0');
    const page = pages[offset / 100];
    if (page === undefined) throw new Error(`unexpected offset ${offset}`);
    return Promise.resolve(page);
  });
}

describe('fetchAllForExportOffset (run #243)', () => {
  beforeEach(() => {
    api.get.mockReset();
  });

  it('walks limit/offset pages until the envelope total is reached', async () => {
    routePages([
      { matches: [{ id: 'a' }, { id: 'b' }], total: 3 },
      { matches: [{ id: 'c' }], total: 3 },
    ]);
    const res = await fetchAllForExportOffset<{ matches: Array<{ id: string }> }, { id: string }>({
      url: '/partner/matches?scope=today&limit=20&offset=40',
      rowKey: 'matches',
    });
    expect(res.rows.map((r) => r.id)).toEqual(['a', 'b', 'c']);
    expect(res.total).toBe(3);
    expect(res.truncated).toBe(false);
    // First call must REPLACE the page's limit/offset with the walk cursor,
    // preserving the business filters (scope).
    const firstUrl = api.get.mock.calls[0][0] as string;
    expect(firstUrl).toContain('scope=today');
    expect(firstUrl).toContain('limit=100');
    expect(firstUrl).toContain('offset=0');
    // Second call advances the cursor by the walk page size, not the page's 20.
    const secondUrl = api.get.mock.calls[1][0] as string;
    expect(secondUrl).toContain('offset=100');
  });

  it('stops on an empty batch when the total regressed mid-walk', async () => {
    routePages([
      { matches: [{ id: 'a' }], total: 5 },
      { matches: [], total: 1 },
    ]);
    const res = await fetchAllForExportOffset<{ matches: Array<{ id: string }> }, { id: string }>({
      url: '/partner/matches',
      rowKey: 'matches',
    });
    expect(res.rows).toHaveLength(1);
    expect(res.truncated).toBe(false);
  });

  it('short page with NO envelope total ends the walk (unpaged endpoint safety)', async () => {
    api.get.mockResolvedValue({ matches: [{ id: 'a' }] }); // 1 row, no total
    const res = await fetchAllForExportOffset<{ matches: Array<{ id: string }> }, { id: string }>({
      url: '/partner/matches',
      rowKey: 'matches',
    });
    expect(res.rows).toHaveLength(1);
    expect(res.total).toBe(1); // "of 0 rows" guard: total falls back to rows.length
  });

  it('flags truncation when the filtered set exceeds the hard cap', async () => {
    const bigPage = {
      matches: Array.from({ length: 100 }, (_, i) => ({ id: `r${i}` })),
      total: 20_000,
    };
    routePages(Array.from({ length: 200 }, () => bigPage));
    const res = await fetchAllForExportOffset<{ matches: Array<{ id: string }> }, { id: string }>({
      url: '/partner/matches',
      rowKey: 'matches',
    });
    expect(res.rows).toHaveLength(10_000);
    expect(res.truncated).toBe(true);
    expect(res.total).toBe(20_000);
  }, 20_000);

  it('propagates a failed page fetch (the hook shows the error note)', async () => {
    api.get.mockRejectedValue(new Error('Request failed (500)'));
    await expect(
      fetchAllForExportOffset<{ matches: Array<{ id: string }> }, { id: string }>({
        url: '/partner/matches',
        rowKey: 'matches',
      }),
    ).rejects.toThrow('Request failed (500)');
  });
});
