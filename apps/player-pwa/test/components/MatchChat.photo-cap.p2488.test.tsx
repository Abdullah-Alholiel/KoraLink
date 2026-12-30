/**
 * P2-488 — chat-photo upload rejections render TRUTHFUL copy.
 *
 * The API's per-match photo cap is a 409 { code: 'CHAT_UPLOAD_CAP' }. It must
 * render chatSheet.photoCapReached, never the generic photoSendFail copy that
 * blames the network. The authored 400s keep their dedicated notices, and an
 * unknown (network) failure keeps the generic copy.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import React from 'react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';
import { FetchError } from '@/lib/fetcher';
import fs from 'node:fs';
import path from 'node:path';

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

const mockFetcher = vi.fn();
vi.mock('@/lib/fetcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/fetcher')>();
  return { ...actual, fetcher: (...args: unknown[]) => mockFetcher(...args) };
});

import MatchChat from '@/components/matches/MatchChat';

const chat = enMessages.chatSheet as Record<string, string>;

function renderChat() {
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

async function pickPhotoAndFailWith(err: unknown) {
  mockFetcher.mockRejectedValueOnce(err);
  const { container } = renderChat();
  const input = container.querySelector('input[type="file"]') as HTMLInputElement;
  expect(input).toBeTruthy();
  const file = new File([new Uint8Array(1024)], 'pic.jpg', { type: 'image/jpeg' });
  fireEvent.change(input, { target: { files: [file] } });
  await waitFor(() => expect(mockFetcher).toHaveBeenCalledTimes(1));
}

beforeEach(() => {
  vi.clearAllMocks();
  window.HTMLElement.prototype.scrollIntoView = vi.fn();
  URL.createObjectURL = vi.fn(() => 'blob:mock');
  URL.revokeObjectURL = vi.fn();
  mockUseMatchChat.mockReturnValue({
    messages: [],
    isLoading: false,
    error: null,
    refetch: vi.fn(),
    isConnected: false,
    sendMessage: { mutate: vi.fn(), isPending: false, isError: false },
    retryMessage: vi.fn(),
    typingUserIds: new Set<string>(),
    emitTyping: vi.fn(),
  });
});

describe('P2-488 chat photo upload rejection copy', () => {
  it('(a) 409 CHAT_UPLOAD_CAP renders the cap notice, not the network-blame copy', async () => {
    await pickPhotoAndFailWith(
      new FetchError(
        "This match's chat already holds the maximum of 20 photos.",
        409,
        '/media/chat',
        'CHAT_UPLOAD_CAP',
      ),
    );
    expect(await screen.findByText(chat.photoCapReached)).toBeTruthy();
    expect(screen.queryByText(chat.photoSendFail)).toBeNull();
  });

  it('(b) 400 with the 3 MB message renders photoTooLarge', async () => {
    await pickPhotoAndFailWith(new FetchError('Photo exceeds the 3 MB limit.', 400, '/media/chat'));
    expect(await screen.findByText(chat.photoTooLarge)).toBeTruthy();
  });

  it('(c) 400 unsupported type renders photoUnsupported', async () => {
    await pickPhotoAndFailWith(
      new FetchError('Only JPEG, PNG or WebP images are accepted.', 400, '/media/chat'),
    );
    expect(await screen.findByText(chat.photoUnsupported)).toBeTruthy();
  });

  it('(d) an unknown network error renders photoSendFail', async () => {
    await pickPhotoAndFailWith(new TypeError('Failed to fetch'));
    expect(await screen.findByText(chat.photoSendFail)).toBeTruthy();
    expect(screen.queryByText(chat.photoCapReached)).toBeNull();
  });

  it('(e) photoCapReached exists in BOTH en.json and ar.json (Arabic-Indic numerals in AR)', () => {
    const en = (enMessages.chatSheet as Record<string, string>).photoCapReached;
    const ar = (arMessages.chatSheet as Record<string, string>).photoCapReached;
    expect(typeof en).toBe('string');
    expect(en.length).toBeGreaterThan(0);
    expect(en).toContain('20');
    expect(typeof ar).toBe('string');
    expect(ar.length).toBeGreaterThan(0);
    expect(ar).toContain('٢٠');
    expect(ar).not.toMatch(/[0-9]/);
  });

  it('the cap branch does not depend on English message text', () => {
    const src = fs.readFileSync(
      path.resolve(__dirname, '../../src/components/matches/MatchChat.tsx'),
      'utf8',
    );
    expect(src).toContain("code === 'CHAT_UPLOAD_CAP'");
    // PR-Agent r1 (#401): the bare status fallback must never return — it
    // would misrender cap copy for any future non-cap 409.
    expect(src).not.toContain('|| status === 409');
    expect(src).not.toContain('status === 413');
    expect(src).not.toContain('maximum of 20');
  });
});
