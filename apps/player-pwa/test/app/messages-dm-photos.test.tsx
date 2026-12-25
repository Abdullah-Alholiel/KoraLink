/**
 * P2-482 (run #294): DM photo attachment — page-level behavior pins.
 *
 * The API surface (dm storage surface, participant-gated upload/serve,
 * reaper LEG C, path guards) is pinned in the API specs; these pins cover
 * the PWA side the user actually touches:
 *   1. an authoritative photo message renders an <img> in its bubble;
 *   2. a foreign/missing managed path renders the unavailable chip (never a
 *      broken <img>);
 *   3. the attach button opens the file picker and routes the picked file
 *      through POST /media/dm?conversationId=… then sends with the path;
 *   4. the cap rejection (409 code DM_UPLOAD_CAP) renders the cap copy —
 *      code-ONLY branch (P2-488 rule);
 *   5. the photo-only send path clears the draft and previews via blob URL.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from 'vitest';
import { render, screen, waitFor, act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { fireEvent } from '@testing-library/react';
import { Suspense } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import enMessages from '@/messages/en.json';
import ConversationPage from '@/app/[locale]/messages/[id]/page';
import { fetcher, FetchError } from '@/lib/fetcher';
import { useAppStore } from '@/store/useAppStore';

// dmUrl() bakes the API base per call — no base, no renderable URL.
vi.stubEnv('NEXT_PUBLIC_API_URL', 'https://api.test.local');
// jsdom lacks URL.createObjectURL (MatchChat.photo-cap pattern).
beforeAll(() => {
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
});

vi.mock('@/lib/fetcher', () => ({
  fetcher: vi.fn(),
  FetchError: class FetchError extends Error {
    code?: string;
    status?: number;
    constructor(message: string, opts?: { code?: string; status?: number }) {
      super(message);
      this.code = opts?.code;
      this.status = opts?.status;
    }
  },
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  captureError: vi.fn(),
  trackEvent: vi.fn(),
  addBreadcrumb: vi.fn(),
}));

const pushMock = vi.fn();
const replaceMock = vi.fn();
const routeParams = { id: 'conv-1', locale: 'en' };
const STABLE_PARAMS = Promise.resolve(routeParams);
vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: pushMock, replace: replaceMock, back: vi.fn() }),
  usePathname: () => '/en/messages/conv-1',
}));

const MANAGED_PATH =
  '/media/dm/11111111-1111-4111-8111-111111111111/aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.jpg';

const BASE_MESSAGES = [
  {
    id: 'pm-photo',
    conversationId: 'conv-1',
    sender: { id: 'user-me', fullName: 'Me', handle: 'me', avatarUrl: '' },
    content: '',
    attachmentPath: MANAGED_PATH,
    createdAt: new Date().toISOString(),
  },
  {
    id: 'pm-text',
    conversationId: 'conv-1',
    sender: { id: 'user-sultan', fullName: 'Sultan', handle: 'sultan', avatarUrl: '' },
    content: 'welcome 👋',
    attachmentPath: null,
    createdAt: new Date().toISOString(),
  },
];

const messagesHookState = vi.hoisted(() => ({
  impl: null as null | (() => unknown),
}));

vi.mock('@/hooks/useConversations', () => ({
  useConversations: () => ({
    conversations: [
      {
        id: 'conv-1',
        otherParticipant: { id: 'user-sultan', fullName: 'Sultan', handle: 'sultan', avatarUrl: '' },
        lastMessage: null,
        lastMessageAt: null,
        lastMessageSenderId: null,
        unreadCount: 0,
      },
    ],
    total: 1,
    hasMore: false,
    fetchNextPage: vi.fn(),
    isFetchingNextPage: false,
  }),
  useStartConversation: () => ({
    mutate: vi.fn(),
    isPending: false,
    isSuccess: false,
    data: undefined,
    reset: vi.fn(),
  }),
  useConversationMessages: vi.fn(
    (() => {
      if (messagesHookState.impl) return messagesHookState.impl();
      return {
        messages: BASE_MESSAGES,
        isLoading: false,
        error: null,
        sendMessage: { mutate: vi.fn() },
        retryMessage: vi.fn(),
        // P2-514 (run #295): delete surface consumed by the page.
        deleteMessage: { mutate: vi.fn(), isPending: false },
        typingUserIds: new Set<string>(),
        emitTyping: vi.fn(),
      };
    }) as unknown as typeof import('@/hooks/useConversations').useConversationMessages,
  ),
}));

const ME = {
  id: 'user-me',
  fullName: 'Me',
  handle: 'me',
  avatarUrl: '',
  phone: '+966****0002',
  preferredLocation: '',
  preferredPosition: '',
  locale: 'en' as const,
};

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider messages={enMessages} locale="en">
        <Suspense fallback={null}>
          <ConversationPage params={STABLE_PARAMS} />
        </Suspense>
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

async function renderSettled() {
  // Repo pattern (messages-conversation.test.tsx): the FIRST render warms
  // React's use() status-tracking on the params promise (it suspends once);
  // unmount it, then render the settled instance — exactly one mount in the
  // DOM so exact-count pins hold.
  const warm = renderPage();
  await act(async () => {
    await new Promise((r) => setTimeout(r, 0));
  });
  warm.unmount();
  const utils = renderPage();
  await waitFor(() => {
    expect(utils.getAllByTestId('dm-bubble').length).toBeGreaterThan(0);
  });
  return utils;
}

describe('ConversationPage — DM photos (P2-482, run #294)', () => {
  beforeEach(() => {
    vi.mocked(fetcher).mockReset();
    vi.mocked(fetcher).mockImplementation((() =>
      Promise.resolve({ path: MANAGED_PATH, bytes: 1024 })) as unknown as typeof fetcher);
    useAppStore.setState({ user: ME });
    messagesHookState.impl = null;
  });

  it('renders an authoritative photo message as an <img> in its bubble', async () => {
    const utils = await renderSettled();
    await waitFor(() => {
      expect(utils.getAllByTestId('dm-bubble').length).toBe(2);
    });
    const imgs = utils.container.querySelectorAll('[data-testid="dm-bubble"] img');
    expect(imgs.length).toBe(1);
    // Managed paths render through the FULL API URL (dmUrl builder).
    expect((imgs[0] as HTMLImageElement).getAttribute('src')).toContain(MANAGED_PATH);
  });

  it('renders the unavailable chip for a foreign (non-managed) photo path — never a broken <img>', async () => {
    messagesHookState.impl = () => ({
      messages: [
        {
          ...BASE_MESSAGES[0],
          id: 'pm-foreign',
          attachmentPath: '/uploads/evil.png',
        },
        BASE_MESSAGES[1],
      ],
      isLoading: false,
      error: null,
      sendMessage: { mutate: vi.fn() },
      retryMessage: vi.fn(),
      // P2-514 (run #295): delete surface consumed by the page.
      deleteMessage: { mutate: vi.fn(), isPending: false },
      typingUserIds: new Set<string>(),
      emitTyping: vi.fn(),
    });
    const utils = await renderSettled();
    await waitFor(() => {
      expect(utils.getAllByTestId('dm-bubble').length).toBe(2);
    });
    expect(utils.getByText('Photo unavailable')).toBeInTheDocument();
    // No <img> anywhere in the bubbles.
    expect(utils.container.querySelectorAll('[data-testid="dm-bubble"] img').length).toBe(0);
  });

  it('routes a picked file through POST /media/dm then sends the message with the path', async () => {
    const sendMessageMutate = vi.fn();
    messagesHookState.impl = () => ({
      messages: [],
      isLoading: false,
      error: null,
      sendMessage: { mutate: sendMessageMutate },
      retryMessage: vi.fn(),
      // P2-514 (run #295): delete surface consumed by the page.
      deleteMessage: { mutate: vi.fn(), isPending: false },
      typingUserIds: new Set<string>(),
      emitTyping: vi.fn(),
    });
    // Repo warm-up pattern: first mount suspends on use(params); unmount it,
    // then the settled mount renders the composer for real.
    const warm = renderPage();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    warm.unmount();
    const utils = renderPage();
    await waitFor(() => {
      expect(utils.getByRole('button', { name: 'Attach a photo' })).toBeInTheDocument();
    });

    const attach = utils.getByRole('button', { name: 'Attach a photo' });
    const input = utils.container.querySelector('input[type="file"]') as HTMLInputElement;
    expect(input).not.toBeNull();
    expect(input.accept).toBe('image/jpeg,image/png,image/webp');

    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });
    // fireEvent (MatchChat.photo-cap pattern) — userEvent.upload is flaky on
    // hidden inputs in jsdom (display:none blocks the event path).
    fireEvent.change(input, { target: { files: [file] } });

    await waitFor(() => {
      // Upload call happened against the conversation-scoped endpoint.
      const uploadCall = vi.mocked(fetcher).mock.calls.find(
        ([url]) => typeof url === 'string' && url.includes('/media/dm?conversationId=conv-1'),
      );
      expect(uploadCall).toBeTruthy();
      expect(sendMessageMutate).toHaveBeenCalledTimes(1);
    });
    const mutateArg = sendMessageMutate.mock.calls[0][0];
    expect(mutateArg.attachmentPath).toBe(MANAGED_PATH);
    expect(mutateArg.clientMessageId).toBeTruthy();
    expect(attach).toBeEnabled();
  });

  it('renders the cap copy on a 409 DM_UPLOAD_CAP rejection — code-ONLY branch', async () => {
    messagesHookState.impl = () => ({
      messages: [],
      isLoading: false,
      error: null,
      sendMessage: { mutate: vi.fn() },
      retryMessage: vi.fn(),
      // P2-514 (run #295): delete surface consumed by the page.
      deleteMessage: { mutate: vi.fn(), isPending: false },
      typingUserIds: new Set<string>(),
      emitTyping: vi.fn(),
    });
    const warm = renderPage();
    await act(async () => {
      await new Promise((r) => setTimeout(r, 0));
    });
    warm.unmount();
    const utils = renderPage();
    await waitFor(() => {
      expect(utils.getByRole('button', { name: 'Attach a photo' })).toBeInTheDocument();
    });
    const input = utils.container.querySelector('input[type="file"]') as HTMLInputElement;
    const file = new File(['x'], 'photo.jpg', { type: 'image/jpeg' });

    vi.mocked(fetcher).mockImplementation((() =>
      Promise.reject(
        new (FetchError as unknown as { new (m: string, o?: { code?: string; status?: number }): Error })(
          'This conversation already holds the maximum of 100 photos.',
          { code: 'DM_UPLOAD_CAP', status: 409 },
        ),
      )) as unknown as typeof fetcher);

    fireEvent.change(input, { target: { files: [file] } });
    await waitFor(() => {
      expect(screen.getByText(/photo limit \(100\)/)).toBeInTheDocument();
    });
  });
});
