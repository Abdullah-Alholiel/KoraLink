import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import enMessages from '@/messages/en.json';
import MyGamesPage from '@/app/[locale]/(main)/my-games/page';
import { classifyError, errorKey } from '@/lib/error-classify';

// ── P2-510: the my-games stats strip renders ErrorState + retry when the
// stats query fails (previously the whole card silently vanished).

const mockFetcher = vi.fn();
vi.mock('@/lib/fetcher', () => ({
  fetcher: (...args: unknown[]) => mockFetcher(...args),
  FetchError: class FetchError extends Error {},
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ back: vi.fn(), push: vi.fn() }),
  usePathname: () => '/en/my-games',
}));

vi.mock('@/components/mygames/CalendarSubscribeRow', () => ({
  CalendarSubscribeRow: () => null,
}));

const STATS = { games_played: 12, matches_hosted: 3, potm_wins: 1 };

function renderPage() {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider messages={enMessages} locale="en">
        <MyGamesPage />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

function getT(key: string): string {
  return key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], enMessages) as string;
}

describe('MyGamesPage — stats strip states (P2-510)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('renders the error title + retry when the stats query rejects, and retry refetches', async () => {
    const err = new Error('boom');
    let statsCalls = 0;
    mockFetcher.mockImplementation(async (path: string) => {
      if (path === '/users/me/matches') return [];
      if (path === '/users/me/stats') {
        statsCalls += 1;
        if (statsCalls === 1) throw err;
        return STATS;
      }
      return {};
    });
    renderPage();
    const stats = await screen.findByTestId('my-games-stats');
    const title = getT(errorKey(classifyError(err)));
    await waitFor(() => expect(stats.textContent).toContain(title));
    const retry = screen.getByRole('button', { name: enMessages.common.retry });
    expect(stats.contains(retry)).toBe(true);
    fireEvent.click(retry);
    await waitFor(() => expect(stats.textContent).toContain(enMessages.myGames.statsPlayed));
    expect(statsCalls).toBe(2);
  });

  it('renders the stats card when the stats query resolves', async () => {
    mockFetcher.mockImplementation(async (path: string) => {
      if (path === '/users/me/matches') return [];
      if (path === '/users/me/stats') return STATS;
      return {};
    });
    renderPage();
    const stats = await screen.findByTestId('my-games-stats');
    await waitFor(() => expect(stats.textContent).toContain(enMessages.myGames.statsPlayed));
    expect(stats.textContent).toContain(enMessages.myGames.statsHosted);
    expect(stats.textContent).toContain('12');
    expect(stats.textContent).not.toContain(enMessages.common.retry);
  });
});
