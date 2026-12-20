/**
 * P2-483 — chat photos open a full-screen viewer.
 *
 * The bubble img capped at max-h-64 with no zoom made pitch/score screenshots
 * unreadable on small devices (Reviewer B #276). Tapping a chat photo opens a
 * full-screen overlay (z-[80] modal band) that:
 *  - renders the SAME resolved URL (served path via chatUrl; the optimistic
 *    blob preview while the message is still local);
 *  - closes via the X button, a backdrop tap (NOT an image tap) and Escape;
 *  - carries EN+AR a11y labels.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import fs from 'node:fs';
import path from 'node:path';
import type { MatchMessage } from '@/hooks/useMessages';

vi.mock('socket.io-client', () => ({
  io: vi.fn(() => ({ on: vi.fn(), emit: vi.fn(), disconnect: vi.fn(), connected: false, close: vi.fn() })),
}));

const mockUseMatchChat = vi.fn();
vi.mock('@/hooks/useMessages', () => ({
  useMatchChat: (...args: unknown[]) => mockUseMatchChat(...args),
}));

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), back: vi.fn() }),
  usePathname: () => '/en/match/test-match-id',
}));

vi.mock('@/store/useAppStore', () => ({
  useAppStore: vi.fn(() => ({ id: 'user-1', full_name: 'Test User' })),
  selectUser: () => ({ id: 'user-1', full_name: 'Test User' }),
}));

vi.mock('@/hooks/useNow', () => ({ useNow: () => 1_000_000_000 }));

import MatchChat from '@/components/matches/MatchChat';

const PHOTO_PATH = '/media/chat/test-match-id/abc123def456.png';

function photoMsg(overrides: Partial<MatchMessage> = {}): MatchMessage {
  return {
    id: 'm1',
    match_id: 'test-match-id',
    user_id: 'user-2',
    content: '',
    created_at: '2026-12-20T10:00:00.000Z',
    user: { id: 'user-2', full_name: 'Sara', handle: 'sara', avatar_url: null },
    attachment_path: PHOTO_PATH,
    ...overrides,
  };
}

function renderChatWith(messages: MatchMessage[]) {
  mockUseMatchChat.mockReturnValue({
    messages,
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    isConnected: false,
    sendMessage: { mutate: vi.fn(), isPending: false, isError: false },
    retryMessage: vi.fn(),
    typingUserIds: new Set<string>(),
    emitTyping: vi.fn(),
  });
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <NextIntlClientProvider messages={enMessages} locale="en">
        <MatchChat matchId="test-match-id" matchTitle="Friday 5v5" variant="page" onRequestClose={vi.fn()} />
      </NextIntlClientProvider>
    </QueryClientProvider>,
  );
}

beforeAll(() => {
  // media-url resolves the base PER CALL (module-load trap) — a non-empty
  // base makes chatUrl() return a renderable URL for the managed path.
  process.env.NEXT_PUBLIC_API_URL = 'http://api.test/api/v1';
});

beforeEach(() => {
  vi.clearAllMocks();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
});

describe('P2-483 chat photo lightbox', () => {
  it('(a) tapping a chat photo opens the full-screen viewer with the resolved URL', () => {
    const { container } = renderChatWith([photoMsg()]);
    // The bubble img carries the zoom cursor affordance.
    const bubbleImg = container.querySelector('img.cursor-zoom-in') as HTMLImageElement;
    expect(bubbleImg).toBeTruthy();
    fireEvent.click(bubbleImg);
    const dialog = screen.getByRole('dialog');
    expect(dialog.getAttribute('aria-label')).toBe(enMessages.chatSheet.lightboxAria);
    const overlayImg = dialog.querySelector('img') as HTMLImageElement;
    expect(overlayImg.getAttribute('src')).toBe('http://api.test/api/v1' + PHOTO_PATH);
  });

  it('(b) backdrop tap closes the viewer; tapping the photo itself does not', () => {
    const { container } = renderChatWith([photoMsg()]);
    fireEvent.click(container.querySelector('img.cursor-zoom-in') as Element);
    const dialog = screen.getByRole('dialog');
    // An image tap must NOT close (a misplaced "close" on the thing the user
    // is inspecting is the classic lightbox regression).
    fireEvent.click(dialog.querySelector('img') as Element);
    expect(screen.getByRole('dialog')).toBeTruthy();
    // The backdrop (the dialog element itself) closes.
    fireEvent.click(dialog);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(c) the X button closes the viewer', () => {
    const { container } = renderChatWith([photoMsg()]);
    fireEvent.click(container.querySelector('img.cursor-zoom-in') as Element);
    fireEvent.click(screen.getByRole('button', { name: enMessages.common.close }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(d) Escape closes the viewer', () => {
    const { container } = renderChatWith([photoMsg()]);
    fireEvent.click(container.querySelector('img.cursor-zoom-in') as Element);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('(e) a foreign attachment path never gets the zoom affordance (no overlay possible)', () => {
    const { container } = renderChatWith([
      photoMsg({ attachment_path: 'https://evil.example/x.png' }),
    ]);
    expect(container.querySelector('img.cursor-zoom-in')).toBeNull();
    expect(container.querySelector('img')).toBeNull();
  });

  it('(f) EN+AR labels + the modal z-band + id-keyed state are pinned', () => {
    const en = (enMessages.chatSheet as Record<string, string>).lightboxAria;
    const ar = (arMessages.chatSheet as Record<string, string>).lightboxAria;
    expect(en).toBe('Full-screen photo viewer');
    expect(ar).toBe('عارض الصور بملء الشاشة');
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../src/components/matches/MatchChat.tsx'),
      'utf8',
    );
    expect(src).toContain('z-[80]');
    expect(src).toContain('setLightboxId(msg.id)');
  });

  it('(g) PR-Agent a11y: the zoom trigger is a keyboard-reachable button (Enter/Space open)', () => {
    const { container } = renderChatWith([photoMsg()]);
    const img = container.querySelector('img.cursor-zoom-in') as HTMLElement;
    expect(img.getAttribute('role')).toBe('button');
    expect(img.getAttribute('tabindex')).toBe('0');
    fireEvent.keyDown(img, { key: 'Enter' });
    expect(screen.getByRole('dialog')).toBeTruthy();
  });

  it('(h) PR-Agent a11y: focus moves into the overlay on open and returns to the trigger on close', async () => {
    const { container } = renderChatWith([photoMsg()]);
    const img = container.querySelector('img.cursor-zoom-in') as HTMLElement;
    img.focus();
    expect(document.activeElement).toBe(img);
    fireEvent.click(img);
    const closeBtn = await waitFor(() => {
      const btn = screen.getByRole('button', { name: enMessages.common.close });
      expect(document.activeElement).toBe(btn);
      return btn;
    });
    fireEvent.click(closeBtn);
    await waitFor(() => expect(document.activeElement).toBe(img));
  });

  it('(i) PR-Agent r2 a11y: Tab is trapped on the overlay (single focusable = close button)', () => {
    const { container } = renderChatWith([photoMsg()]);
    fireEvent.click(container.querySelector('img.cursor-zoom-in') as HTMLElement);
    const dialog = screen.getByRole('dialog');
    const closeBtn = screen.getByRole('button', { name: enMessages.common.close });
    closeBtn.focus();
    // Tab inside the overlay must NOT move focus into the occluded chat.
    fireEvent.keyDown(dialog, { key: 'Tab' });
    expect(document.activeElement).toBe(closeBtn);
  });
});
