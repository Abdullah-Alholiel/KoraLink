/**
 * P2-457 (run #264): CalendarSubscribeRow polish — design-lens pins.
 *  1. State restore: mount fetches GET /users/me/calendar-token and renders
 *     the ON state + the subscribed hint (no OFF flash for subscribers).
 *  2. The capability URL is NEVER rendered into the DOM (the in-app view is
 *     an OS handoff via window.location, never an href/text node).
 *  3. The Subscribe/Revoke buttons are ACTIONS, not a toggle: they carry
 *     NO aria-pressed (r3 #366); the persistent state is announced by the
 *     aria-live subscribed hint instead.
 *  4. Failures render the classified errors.* copy (errors.network for an
 *     offline fetch), not a hardcoded generic line.
 *  5. i18n parity: the new keys exist in BOTH en.json and ar.json.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, waitFor, cleanup } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CalendarSubscribeRow } from '@/components/mygames/CalendarSubscribeRow';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';

const toastSpy = vi.fn();
let fetchImpl: (path: string, init?: RequestInit) => Promise<unknown>;

vi.mock('@/store/useAppStore', () => ({
  useAppStore: Object.assign(
    vi.fn((selector: (s: unknown) => unknown) =>
      selector({ showToast: toastSpy }),
    ),
    { getState: () => ({ showToast: toastSpy }) },
  ),
}));

vi.mock('@/lib/fetcher', () => ({
  fetcher: (path: string, init?: RequestInit) => fetchImpl(path, init),
}));

// next-intl: resolve against the REAL message files (missing key → fails).
// Dotted keys resolve by walking the path (root-scope translator contract,
// RouteError pattern); bare keys resolve inside the myGames namespace.
vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => {
    if (key.includes('.')) {
      let node: unknown = enMessages;
      for (const seg of key.split('.')) {
        node = (node as Record<string, unknown>)?.[seg];
      }
      return typeof node === 'string' ? node : key;
    }
    const found = (enMessages.myGames as Record<string, unknown>)?.[key] ?? key;
    return typeof found === 'string' ? found : key;
  },
}));

function apiJson(body: unknown) {
  // The mock replaces the whole fetcher module — the component consumes the
  // PARSED body directly (the real fetcher returns parsed JSON).
  return Promise.resolve(body);
}

beforeEach(() => {
  toastSpy.mockClear();
  // jsdom: clipboard exists but rejects unless stubbed.
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: vi.fn().mockResolvedValue(undefined) },
    configurable: true,
  });
});

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('CalendarSubscribeRow — state restore (P2-457)', () => {
  it('renders the ON state + subscribed hint when the status read says enabled', async () => {
    fetchImpl = vi.fn((path: string) => {
      if (path === '/users/me/calendar-token') {
        return apiJson({ enabled: true });
      }
      return apiJson({ feedUrl: 'https://x/api/v1/users/calendar/tok', webcalUrl: 'webcal://x/tok' });
    }) as unknown as (path: string, init?: RequestInit) => Promise<unknown>;

    render(<CalendarSubscribeRow />);
    await waitFor(() =>
      expect(screen.getByText(enMessages.myGames.calendarFeedHintOn)).toBeInTheDocument(),
    );
    // Revoke affordance appears with the ON state.
    expect(screen.getByRole('button', { name: enMessages.myGames.calendarRevoke })).toBeInTheDocument();
  });

  it('keeps the OFF state when the status read says enabled=false', async () => {
    fetchImpl = vi.fn(() => apiJson({ enabled: false })) as unknown as (
      path: string,
      init?: RequestInit,
    ) => Promise<unknown>;

    render(<CalendarSubscribeRow />);
    await waitFor(() => expect(fetchImpl).toHaveBeenCalled());
    expect(screen.queryByText(enMessages.myGames.calendarFeedHintOn)).not.toBeInTheDocument();
    expect(screen.getByText(enMessages.myGames.calendarFeedHint)).toBeInTheDocument();
  });
});

describe('CalendarSubscribeRow — capability-URL discipline (P2-446 contract, pinned)', () => {
  it('never renders the token URL into the DOM on enable', async () => {
    const user = userEvent.setup();
    let posted = false;
    fetchImpl = vi.fn((path: string, init?: RequestInit) => {
      if (init?.method === 'POST') {
        posted = true;
        return apiJson({
          feedUrl: 'https://x/api/v1/users/calendar/SECRET43CHARCAPABILITYTOKEN',
          webcalUrl: 'webcal://x/api/v1/users/calendar/SECRET43CHARCAPABILITYTOKEN',
        });
      }
      if (posted) return apiJson({ enabled: true });
      return apiJson({ enabled: false });
    }) as unknown as (path: string, init?: RequestInit) => Promise<unknown>;

    const { container } = render(<CalendarSubscribeRow />);
    await user.click(screen.getByRole('button', { name: enMessages.myGames.calendarSubscribe }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(enMessages.myGames.calendarCopied, 'success'));
    expect(container.innerHTML).not.toContain('SECRET43CHARCAPABILITYTOKEN');
    expect(container.innerHTML).not.toMatch(/webcal:\/\//);
  });
});

describe('CalendarSubscribeRow — a11y (design lens)', () => {
  it('actions carry NO aria-pressed — the aria-live hint announces state (r3 #366)', async () => {
    fetchImpl = vi.fn((path: string, init?: RequestInit) =>
      init?.method === 'POST'
        ? apiJson({ feedUrl: 'https://x/f', webcalUrl: 'webcal://x/t' })
        : apiJson({ enabled: false }),
    ) as unknown as (path: string, init?: RequestInit) => Promise<unknown>;

    const user = userEvent.setup();
    render(<CalendarSubscribeRow />);
    await user.click(screen.getByRole('button', { name: enMessages.myGames.calendarSubscribe }));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: enMessages.myGames.calendarSubscribe }),
      ).toBeInTheDocument(),
    );
    // No toggle semantics on the action buttons:
    expect(
      screen.queryByRole('button', { name: enMessages.myGames.calendarSubscribe, pressed: true }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: enMessages.myGames.calendarRevoke, pressed: true }),
    ).not.toBeInTheDocument();
    // The persistent state lives on the aria-live hint:
    expect(screen.getByText(enMessages.myGames.calendarFeedHintOn)).toHaveAttribute(
      'aria-live',
      'polite',
    );
    expect(
      screen.getByRole('button', { name: enMessages.myGames.calendarOpenApp }),
    ).toBeInTheDocument();
  });

  it('Open reuses the URL minted in this mount — no second throttled POST (r2 #366)', async () => {
    const postSpy = vi.fn(() =>
      apiJson({ feedUrl: 'https://x/f', webcalUrl: 'webcal://x/t' }),
    );
    fetchImpl = vi.fn((_path: string, init?: RequestInit) =>
      init?.method === 'POST' ? postSpy() : apiJson({ enabled: false }),
    ) as unknown as (path: string, init?: RequestInit) => Promise<unknown>;

    const user = userEvent.setup();
    render(<CalendarSubscribeRow />);
    await user.click(screen.getByRole('button', { name: enMessages.myGames.calendarSubscribe }));
    await waitFor(() => expect(postSpy).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('button', { name: enMessages.myGames.calendarOpenApp }));
    // The second action MUST NOT mint again (3/min POST throttle).
    expect(postSpy).toHaveBeenCalledTimes(1);
  });
});

describe('CalendarSubscribeRow — classified failure copy (error standards)', () => {
  it('network-shaped failures render errors.network, not the generic line', async () => {
    fetchImpl = vi.fn(() =>
      Promise.reject(new TypeError('Failed to fetch')),
    ) as unknown as (path: string, init?: RequestInit) => Promise<unknown>;

    const user = userEvent.setup();
    render(<CalendarSubscribeRow />);
    await user.click(screen.getByRole('button', { name: enMessages.myGames.calendarSubscribe }));
    await waitFor(() => expect(toastSpy).toHaveBeenCalledWith(enMessages.errors.network, 'error'));
    expect(toastSpy).not.toHaveBeenCalledWith(enMessages.myGames.calendarEnableFail, 'error');
  });
});

describe('CalendarSubscribeRow — i18n parity (P2-457 keys)', () => {
  it('new keys exist in BOTH locales with same leaf count', () => {
    const en = enMessages.myGames as Record<string, unknown>;
    const ar = arMessages.myGames as Record<string, unknown>;
    for (const key of [
      'calendarFeedHintOn',
      'calendarOpenApp',
      'calendarOpenFail',
      'calendarEnableFail',
      'calendarRevokeFail',
    ]) {
      expect(typeof en[key]).toBe('string');
      expect(typeof ar[key]).toBe('string');
    }
    expect(Object.keys(en).length).toBe(Object.keys(ar).length);
  });
});
