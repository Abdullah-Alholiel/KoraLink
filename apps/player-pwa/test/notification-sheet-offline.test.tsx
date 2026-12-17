/**
 * P2-474: NotificationSheet truthful OFFLINE state.
 *
 * Pins:
 *  a. offline + no rows → offline copy renders, generic error card and its
 *     Retry button do NOT (a retry cannot succeed offline).
 *  a2. offline + cached rows → list stays, one slim offline hint row on top.
 *  b. online (default) → the offline card never renders.
 *  c. source tripwire: the sheet imports the standard useOnlineStatus hook.
 *  d. i18n parity for notifications.offlineTitle / offlineHint (EN + AR).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import NotificationSheet from '@/components/layout/NotificationSheet';
import type { FeedItem } from '@/hooks/useFeed';
import type { NotificationsFeedResponse } from '@/hooks/useNotificationsFeed';
import en from '@/messages/en.json';
import ar from '@/messages/ar.json';

let online = true;
let feedMode: 'error' | 'empty' | 'items' = 'items';

vi.mock('@/hooks/useOnlineStatus', () => ({
  useOnlineStatus: () => online,
}));

vi.mock('@/lib/fetcher', () => ({
  fetcher: vi.fn((url: string) => {
    if (url.includes('/unread-count')) return Promise.resolve({ unreadCount: 0 });
    if (url.includes('/notifications/read')) return Promise.resolve({ updated: 0 });
    if (feedMode === 'error') return Promise.reject(new Error('Failed to fetch'));
    return Promise.resolve(makePage());
  }),
}));

vi.mock('@/providers/ObservabilityProvider', () => ({
  trackEvent: vi.fn(),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), prefetch: vi.fn() }),
}));

function makePage(): NotificationsFeedResponse {
  const items: FeedItem[] = (feedMode === 'items'
    ? [
        {
          id: 'fi-n1',
          isRead: false,
          verb: 'followed',
          createdAt: new Date().toISOString(),
          actor: { id: 'u2', name: 'Sara' },
          match: null,
          content: null,
        },
      ]
    : []) as FeedItem[];
  return { items, total: items.length, hasMore: false };
}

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

describe('NotificationSheet offline state (P2-474)', () => {
  beforeEach(() => {
    online = true;
    feedMode = 'items';
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('(a) offline + failed fetch renders offline copy, not the error card or Retry', async () => {
    online = false;
    feedMode = 'error';
    renderSheet();
    expect(await screen.findByText(en.notifications.offlineTitle)).toBeTruthy();
    expect(screen.getByText(en.notifications.offlineHint)).toBeTruthy();
    // Give the rejected query time to settle into error status.
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
    expect(screen.queryByText(en.common.error)).toBeNull();
  });

  it('(a) offline + empty feed renders offline copy instead of the empty state', async () => {
    online = false;
    feedMode = 'empty';
    renderSheet();
    expect(await screen.findByText(en.notifications.offlineTitle)).toBeTruthy();
    await new Promise((r) => setTimeout(r, 50));
    expect(screen.queryByText(en.notifications.empty)).toBeNull();
    expect(screen.queryByRole('button', { name: en.common.retry })).toBeNull();
  });

  it('(a2) offline with cached rows keeps the list and shows one slim hint row', async () => {
    online = false;
    feedMode = 'items';
    renderSheet();
    await screen.findByTestId('notifications-offline-hint');
    await waitFor(() => expect(screen.getAllByRole('link').length).toBeGreaterThan(0));
    expect(screen.getAllByTestId('notifications-offline-hint')).toHaveLength(1);
    expect(screen.queryByText(en.notifications.offlineTitle)).toBeNull();
  });

  it('(b) online (default) never renders the offline card', async () => {
    feedMode = 'error';
    renderSheet();
    expect(await screen.findByRole('button', { name: en.common.retry })).toBeTruthy();
    expect(screen.queryByText(en.notifications.offlineTitle)).toBeNull();
    expect(screen.queryByText(en.notifications.offlineHint)).toBeNull();
  });

  it('(b) online with rows shows no offline hint row', async () => {
    renderSheet();
    await waitFor(() => expect(screen.getAllByRole('link').length).toBeGreaterThan(0));
    expect(screen.queryByTestId('notifications-offline-hint')).toBeNull();
  });

  it('(c) source tripwire: NotificationSheet imports useOnlineStatus', () => {
    const src = readFileSync(
      resolve(__dirname, '../src/components/layout/NotificationSheet.tsx'),
      'utf8',
    );
    expect(src).toMatch(/import \{ useOnlineStatus \} from '@\/hooks\/useOnlineStatus'/);
    expect(src).toContain('useOnlineStatus()');
  });

  it('(d) i18n parity: offline keys exist in EN and AR, notifications key counts equal', () => {
    for (const key of ['offlineTitle', 'offlineHint'] as const) {
      expect(typeof en.notifications[key]).toBe('string');
      expect(typeof ar.notifications[key]).toBe('string');
      expect(en.notifications[key].length).toBeGreaterThan(0);
      expect(ar.notifications[key].length).toBeGreaterThan(0);
    }
    expect(ar.notifications.offlineTitle).toBe('لا يوجد اتصال بالإنترنت');
    expect(Object.keys(en.notifications).sort()).toEqual(Object.keys(ar.notifications).sort());
  });
});
