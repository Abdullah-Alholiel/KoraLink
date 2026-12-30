import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * P2-436 — fetchHealthSignals (api.ts): the console's one unauthenticated
 * probe. Pins: env-derived URL, null on non-2xx, network errors rethrown,
 * and NO Authorization header ever (P2-424(a) bearer-allowlist invariant).
 */
describe('P2-436 fetchHealthSignals', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    window.localStorage.clear();
  });

  async function load() {
    return import('../src/lib/api');
  }

  it('builds the URL from NEXT_PUBLIC_API_URL when set and passes the signal', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ sms: { enabled: false } }), { status: 200 }),
    );
    const { fetchHealthSignals } = await load();
    const controller = new AbortController();

    const data = await fetchHealthSignals(controller.signal);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.example.test/api/v1/health');
    expect(init.signal).toBe(controller.signal);
    expect(data).toEqual({ sms: { enabled: false } });
  });

  it('returns null on a non-2xx response', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    fetchMock.mockResolvedValue(new Response('nope', { status: 503 }));
    const { fetchHealthSignals } = await load();

    await expect(fetchHealthSignals()).resolves.toBeNull();
  });

  it('rethrows network errors instead of swallowing them', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    const err = new TypeError('Failed to fetch');
    fetchMock.mockRejectedValue(err);
    const { fetchHealthSignals } = await load();

    await expect(fetchHealthSignals()).rejects.toBe(err);
  });

  it('never attaches an Authorization header, even with an admin token stored', async () => {
    vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.example.test/api/v1');
    window.localStorage.setItem('koralink_admin_token', 'header.payload.sig');
    fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
    const { fetchHealthSignals } = await load();

    await fetchHealthSignals();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit | undefined];
    const headers = new Headers(init?.headers);
    expect(headers.has('Authorization')).toBe(false);
    expect(init?.credentials).toBeUndefined();
  });
});
