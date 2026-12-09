/**
 * P2-455 (run #262): bell sheet Announcements tab.
 *
 * Pins:
 *  1. Segmented tabs render with aria-pressed state (a11y standard).
 *  2. The broadcasts tab fetches /users/me/notifications?verb=broadcast
 *     (the server-side filter — a client-side-only filter would lie about
 *     pagination) and shows the announcements-specific empty copy.
 *  3. The default view fetches the unfiltered endpoint (behavior unchanged).
 *  4. Broadcast bodies render UNCLAMPED in the announcements view.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import NotificationSheet from '@/components/layout/NotificationSheet';
import type { FeedItem } from '@/hooks/useFeed';
import type { NotificationsFeedResponse } from '@/hooks/useNotificationsFeed';

let fetchCalls: string[] = [];

vi.mock('@/lib/fetcher', () => ({
  fetcher: vi.fn((url: string) => {
    fetchCalls.push(url);
    if (url.includes('/unread-count')) return Promise.resolve({ unreadCount: 0 });
    if (url.includes('/notifications/read')) return Promise.resolve({ updated: 0 });
    return Promise.resolve(makePage(url));
  }),
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  trackEvent: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

function makePage(url: string): NotificationsFeedResponse {
  const isBroadcastView = url.includes('verb=broadcast');
  const items: FeedItem[] = (isBroadcastView
    ? [
        {
          id: 'fi-b1',
          isRead: true,
          verb: 'broadcast_sent',
          createdAt: new Date().toISOString(),
          actor: { id: 'admin-1', name: 'KoraLink Ops' },
          match: null,
          content: { body: 'FULL BODY LINE ONE. FULL BODY LINE TWO.' },
        },
      ]
    : [
        {
          id: 'fi-n1',
          isRead: false,
          verb: 'followed',
          createdAt: new Date().toISOString(),
          actor: { id: 'u2', name: 'Sara' },
          match: null,
          content: null,
        },
        {
          id: 'fi-b1',
          isRead: true,
          verb: 'broadcast_sent',
          createdAt: new Date().toISOString(),
          actor: { id: 'admin-1', name: 'KoraLink Ops' },
          match: null,
          content: { body: 'CLAMPED BODY' },
        },
      ]) as FeedItem[];
  return { items, total: items.length, hasMore: false };
}

import en from '@/messages/en.json';
const messages = { notifications: en.notifications, common: en.common };

function renderSheet() {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={qc}>
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <NotificationSheet open onClose={() => {}} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

describe('NotificationSheet announcements tab (P2-455)', () => {
  beforeEach(() => {
    fetchCalls = [];
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('renders the two view tabs with aria-pressed state', async () => {
    renderSheet();
    const allTab = await screen.findByRole('button', { name: 'All' });
    const annTab = screen.getByRole('button', { name: 'Announcements' });
    expect(allTab).toHaveAttribute('aria-pressed', 'true');
    expect(annTab).toHaveAttribute('aria-pressed', 'false');
  });

  it('default view fetches the UNFILTERED endpoint (behavior unchanged)', async () => {
    renderSheet();
    await waitFor(() => expect(fetchCalls.some((u) => u.includes('/notifications?'))).toBe(true));
    const feedCalls = fetchCalls.filter((u) => u.includes('perPage='));
    expect(feedCalls.length).toBeGreaterThan(0);
    expect(feedCalls[0]).not.toContain('verb=');
    // All view keeps the 3-line clamp on broadcast bodies.
    await screen.findByText('CLAMPED BODY');
    const p = screen.getByText('CLAMPED BODY').closest('p');
    expect(p?.className).toContain('line-clamp-3');
  });

  it('switching to Announcements fetches verb=broadcast (server-side filter)', async () => {
    const user = userEvent.setup();
    renderSheet();
    await waitFor(() => expect(fetchCalls.some((u) => u.includes('perPage='))).toBe(true));
    fetchCalls = [];
    await user.click(screen.getByRole('button', { name: 'Announcements' }));
    await waitFor(() =>
      expect(fetchCalls.some((u) => u.includes('verb=broadcast'))).toBe(true),
    );
    // aria-pressed flips
    expect(screen.getByRole('button', { name: 'Announcements' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    expect(screen.getByRole('button', { name: 'All' })).toHaveAttribute('aria-pressed', 'false');
    // Announcements view renders the body UNCLAMPED.
    await screen.findByText('FULL BODY LINE ONE. FULL BODY LINE TWO.');
    const p = screen.getByText('FULL BODY LINE ONE. FULL BODY LINE TWO.').closest('p');
    expect(p?.className).not.toContain('line-clamp-3');
  });

  it('announcements empty state uses the announcements-specific copy', async () => {
    renderSheet();
    const user = userEvent.setup();
    await waitFor(() => expect(fetchCalls.some((u) => u.includes('perPage='))).toBe(true));
    // Override subsequent fetches (the broadcasts tab) to return an empty page.
    const { fetcher } = await import('@/lib/fetcher');
    (fetcher as ReturnType<typeof vi.fn>).mockImplementation((url: string) => {
      fetchCalls.push(url);
      if (url.includes('/unread-count')) return Promise.resolve({ unreadCount: 0 });
      if (url.includes('verb=broadcast'))
        return Promise.resolve({ items: [], total: 0, hasMore: false });
      return Promise.resolve(makePage(url));
    });
    await user.click(screen.getByRole('button', { name: 'Announcements' }));
    await screen.findByText('No announcements yet');
    expect(screen.getByText('No announcements yet')).toBeTruthy();
  });
});
