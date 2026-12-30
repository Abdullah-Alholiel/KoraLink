import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { useConversationMessages } from '@/hooks/useConversations';
import { useAppStore } from '@/store/useAppStore';
import { fetcher } from '@/lib/fetcher';
import { getRealtime } from '@/lib/realtime';

/**
 * P2-520 (run #299): REST read-cursor fallback. When the socket is down the
 * hook PATCHes /conversations/:id/read instead of silently skipping the
 * mark-read; when connected the WS path is the only one.
 */

vi.mock('@/lib/fetcher', () => ({
  fetcher: vi.fn(),
  FetchError: class FetchError extends Error {},
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  captureError: vi.fn(),
  trackEvent: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

// Same RealtimeClient-seam transport double as useConversationReadReceipts;
// `connected` is settable so the test can simulate a dropped socket while
// still delivering server events through the onAny bridge.
function makeSocketStub(connected: boolean) {
  const emitted: { event: string; payload: unknown }[] = [];
  let onAnyCb: ((event: string, ...args: unknown[]) => void) | null = null;
  const socket = {
    connected,
    on: vi.fn(),
    onAny: vi.fn((cb: (event: string, ...args: unknown[]) => void) => {
      onAnyCb = cb;
    }),
    emit: vi.fn((event: string, payload?: unknown) => {
      emitted.push({ event, payload });
    }),
    disconnect: vi.fn(() => {
      socket.connected = false;
    }),
    __fireServerEvent: (event: string, payload: unknown) =>
      onAnyCb?.(event, payload),
  };
  return { socket, emitted };
}

let sock: ReturnType<typeof makeSocketStub>;

const OTHER_MESSAGE = {
  id: 'msg-from-other',
  conversationId: 'conv-1',
  sender: { id: 'user-other', fullName: 'Other', handle: 'other', avatarUrl: '' },
  content: 'hi from other',
  createdAt: new Date().toISOString(),
  clientMessageId: null,
};

const READ_URL = '/conversations/conv-1/read';

const wrapper = (queryClient: QueryClient) => {
  const Wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return Wrapper;
};

function seedCaches(queryClient: QueryClient) {
  queryClient.setQueryData(['conversations', 'infinite'], {
    pages: [
      {
        conversations: [{ id: 'conv-1', unreadCount: 3, lastMessage: 'hi from other' }],
        total: 1,
        hasMore: false,
      },
    ],
    pageParams: [1],
  });
}

function convUnread(queryClient: QueryClient): number | undefined {
  const cache = queryClient.getQueryData<{
    pages: { conversations: { id: string; unreadCount: number }[] }[];
  }>(['conversations', 'infinite']);
  return cache?.pages[0].conversations.find((c) => c.id === 'conv-1')?.unreadCount;
}

/** URL+method-routed fetcher stub; every branch returns a promise. */
function routeFetcher(opts: { patchRejects?: boolean } = {}) {
  vi.mocked(fetcher).mockImplementation(((url: string, init?: RequestInit) => {
    if (url === READ_URL && init?.method === 'PATCH') {
      return opts.patchRejects
        ? Promise.reject(new Error('network down'))
        : Promise.resolve({ ok: true });
    }
    if (url === '/conversations/conv-1/messages') {
      return Promise.resolve({ messages: [] });
    }
    return Promise.resolve({});
  }) as never);
}

function patchCalls() {
  return vi
    .mocked(fetcher)
    .mock.calls.filter(
      ([url, init]) => url === READ_URL && (init as RequestInit | undefined)?.method === 'PATCH',
    );
}

function setup(connected: boolean) {
  const rt = getRealtime();
  rt.teardown();
  sock = makeSocketStub(connected);
  rt.setSocketFactory(() => sock.socket as never);
}

function render(queryClient: QueryClient) {
  return renderHook(() => useConversationMessages('conv-1'), {
    wrapper: wrapper(queryClient),
  });
}

describe('useConversationMessages — offline REST read fallback (P2-520)', () => {
  beforeEach(() => {
    vi.mocked(fetcher).mockReset();
    useAppStore.setState({
      user: {
        id: 'user-me',
        fullName: 'Me',
        handle: 'me',
        avatarUrl: '',
        phone: '+966500000001',
      } as never,
    });
  });

  it('connected → WS mark-read only, zero REST PATCH calls (incl. unmount)', async () => {
    setup(true);
    routeFetcher();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCaches(queryClient);

    const { unmount } = render(queryClient);
    await waitFor(() => expect(getRealtime().isConnected()).toBe(true));
    act(() => sock.socket.__fireServerEvent('new-dm', OTHER_MESSAGE));
    await waitFor(() =>
      expect(sock.emitted.some((e) => e.event === 'mark-read')).toBe(true),
    );
    unmount();

    expect(patchCalls()).toHaveLength(0);
  });

  it('disconnected → exactly one PATCH, then unread cleared (cache zeroed)', async () => {
    setup(false);
    routeFetcher();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCaches(queryClient);

    const { result } = render(queryClient);
    await waitFor(() => expect(result.current.messages).toBeDefined());
    act(() => sock.socket.__fireServerEvent('new-dm', OTHER_MESSAGE));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    const [, init] = patchCalls()[0];
    expect((init as RequestInit).body).toBe(JSON.stringify({}));
    await waitFor(() => expect(convUnread(queryClient)).toBe(0));
    // Cleared set → the effect settles; no second PATCH.
    await new Promise((r) => setTimeout(r, 20));
    expect(patchCalls()).toHaveLength(1);
    expect(sock.emitted.some((e) => e.event === 'mark-read')).toBe(false);
  });

  it('disconnected + PATCH rejects → unread NOT cleared (retry semantics)', async () => {
    setup(false);
    routeFetcher({ patchRejects: true });
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCaches(queryClient);

    const { result } = render(queryClient);
    await waitFor(() => expect(result.current.messages).toBeDefined());
    act(() => sock.socket.__fireServerEvent('new-dm', OTHER_MESSAGE));

    await waitFor(() => expect(patchCalls()).toHaveLength(1));
    await new Promise((r) => setTimeout(r, 20));
    // Success-only cache work never ran: the badge still shows the unread.
    expect(convUnread(queryClient)).toBe(3);

    // A second incoming message re-runs the effect — the kept set retries.
    act(() =>
      sock.socket.__fireServerEvent('new-dm', { ...OTHER_MESSAGE, id: 'msg-2' }),
    );
    await waitFor(() => expect(patchCalls()).toHaveLength(2));
  });

  it('unmount while disconnected → one fire-and-forget PATCH', async () => {
    setup(false);
    routeFetcher();
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCaches(queryClient);

    const { result, unmount } = render(queryClient);
    await waitFor(() => expect(result.current.messages).toBeDefined());
    expect(patchCalls()).toHaveLength(0);

    unmount();
    expect(patchCalls()).toHaveLength(1);
    expect(sock.emitted.some((e) => e.event === 'mark-read')).toBe(false);
  });

  // PR-Agent r1 (PR #426): the hook instance PERSISTS across thread switches
  // (App Router reuses the page component across dynamic-param navigation), so
  // an offline PATCH fired for thread A can resolve AFTER the user switched to
  // thread B. Without the stale-guard, the resolution cleared B's pending
  // unread set — B's mark-read effect then early-returned and B never got
  // marked read server-side (the exact resurrection bug this fallback fixes).
  it('stale-guard: PATCH resolving after a thread switch leaves the NEW thread pending', async () => {
    setup(false);
    let resolvePatch: (v: unknown) => void = () => {};
    vi.mocked(fetcher).mockImplementation(((url: string, init?: RequestInit) => {
      if (url === '/conversations/conv-1/read' && init?.method === 'PATCH') {
        return new Promise((resolve) => {
          resolvePatch = resolve;
        });
      }
      if (url === '/conversations/conv-2/read' && init?.method === 'PATCH') {
        return Promise.resolve({ ok: true });
      }
      if (url.startsWith('/conversations/conv-') && url.endsWith('/messages')) {
        return Promise.resolve({ messages: [] });
      }
      return Promise.resolve({});
    }) as never);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    seedCaches(queryClient);

    const { result, rerender } = renderHook(
      ({ convId }: { convId: string }) => useConversationMessages(convId),
      {
        initialProps: { convId: 'conv-1' },
        wrapper: wrapper(queryClient),
      },
    );
    await waitFor(() => expect(result.current.messages).toBeDefined());

    // Incoming on conv-1 while offline → PATCH fires but hangs (in flight).
    act(() => sock.socket.__fireServerEvent('new-dm', OTHER_MESSAGE));
    await waitFor(() => expect(patchCalls()).toHaveLength(1));

    // User switches to conv-2 while conv-1's PATCH is still in flight.
    seedCaches(queryClient);
    rerender({ convId: 'conv-2' });
    await waitFor(() => expect(result.current.messages).toBeDefined());

    // conv-1's PATCH now resolves — the stale-guard must make it a no-op,
    // then conv-2's own read path runs cleanly (fires conv-2's PATCH).
    act(() => resolvePatch({ ok: true }));
    await new Promise((r) => setTimeout(r, 20));

    expect(patchCalls()).toHaveLength(1); // only conv-1's; conv-2 fires via its own effect below
    // A new incoming on conv-2 must still trigger the mark-read effect (the
    // set was NOT wrongly cleared by conv-1's stale resolution).
    act(() =>
      sock.socket.__fireServerEvent('new-dm', {
        ...OTHER_MESSAGE,
        id: 'msg-conv2',
        conversationId: 'conv-2',
      }),
    );
    await waitFor(() =>
      expect(
        vi
          .mocked(fetcher)
          .mock.calls.some(([url]) => url === '/conversations/conv-2/read'),
      ).toBe(true),
    );
  });
});
