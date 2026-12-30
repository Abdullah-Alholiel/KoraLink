/**
 * useDmUpload — DM photo-upload flow extracted from the conversation page
 * (P2-519 companion). Covers the 3 MB pre-check, the authored rejection
 * branches, draft restore-on-failure, the optimistic send + blob preview
 * ownership transfer, and unmount revocation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, act, cleanup } from '@testing-library/react';
import React from 'react';
import type { ChangeEvent } from 'react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import { FetchError } from '@/lib/fetcher';

const mockFetcher = vi.fn();
vi.mock('@/lib/fetcher', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/fetcher')>();
  return { ...actual, fetcher: (...args: unknown[]) => mockFetcher(...args) };
});

let uuidCounter = 0;
vi.mock('@/lib/uuid', () => ({ uuid: () => `cid-${++uuidCounter}` }));

import { useDmUpload, MAX_CLIENT_DM_PHOTO_BYTES } from '@/hooks/useDmUpload';
import type { UseDmUploadDeps } from '@/hooks/useDmUpload';

const chat = enMessages.chatSheet as Record<string, string>;
const CONV_ID = 'conv 1/x';
const UPLOAD_URL = `/media/dm?conversationId=${encodeURIComponent(CONV_ID)}`;
const MANAGED_PATH = 'dm/conv-1/photo.webp';

// ── In-memory blob URL registry (jsdom lacks createObjectURL/revokeObjectURL) ──
let blobSeq = 0;
let created: string[] = [];
let revoked: string[] = [];
const origCreate = URL.createObjectURL;
const origRevoke = URL.revokeObjectURL;

/** Route fetcher calls by URL — never Once-chains. */
function routeUpload(impl: () => Promise<unknown>) {
  mockFetcher.mockImplementation((url: string) =>
    url === UPLOAD_URL ? impl() : Promise.reject(new Error(`unexpected url ${url}`)),
  );
}

function makeDeps(initialDraft = '') {
  const state = { draft: initialDraft };
  const setDraft = vi.fn((v: string | ((prev: string) => string)) => {
    state.draft = typeof v === 'function' ? v(state.draft) : v;
  });
  const mutate = vi.fn();
  const deps: UseDmUploadDeps = {
    draft: initialDraft,
    setDraft: setDraft as UseDmUploadDeps['setDraft'],
    sendMessage: { mutate } as unknown as UseDmUploadDeps['sendMessage'],
    messages: [],
  };
  return { deps, state, setDraft, mutate };
}

function renderUpload(deps: UseDmUploadDeps) {
  const wrapper = ({ children }: { children: React.ReactNode }) => (
    <NextIntlClientProvider messages={enMessages} locale="en">
      {children}
    </NextIntlClientProvider>
  );
  return renderHook((props: UseDmUploadDeps) => useDmUpload(CONV_ID, props), {
    wrapper,
    initialProps: deps,
  });
}

function pickEvent(file: File | null) {
  const target = { files: file ? [file] : [], value: 'C:\\fakepath\\pic.jpg' };
  return { target } as unknown as ChangeEvent<HTMLInputElement>;
}

const smallFile = () => new File([new Uint8Array(1024)], 'pic.jpg', { type: 'image/jpeg' });

beforeEach(() => {
  mockFetcher.mockReset();
  uuidCounter = 0;
  blobSeq = 0;
  created = [];
  revoked = [];
  URL.createObjectURL = vi.fn(() => {
    const url = `blob:mock-${++blobSeq}`;
    created.push(url);
    return url;
  });
  URL.revokeObjectURL = vi.fn((url: string) => {
    revoked.push(url);
  });
});

afterEach(() => {
  // Unmount any still-mounted hooks while the stubs are live (RTL's own
  // auto-cleanup would run after the restore below).
  cleanup();
  URL.createObjectURL = origCreate;
  URL.revokeObjectURL = origRevoke;
});

describe('useDmUpload', () => {
  it('rejects a file over 3 MB client-side without calling the upload', async () => {
    const { deps, mutate } = makeDeps('hello');
    const { result } = renderUpload(deps);
    const big = new File([new Uint8Array(MAX_CLIENT_DM_PHOTO_BYTES + 1)], 'big.jpg', { type: 'image/jpeg' });
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(big));
    });
    expect(result.current.notice).toBe(chat.photoTooLarge);
    expect(mockFetcher).not.toHaveBeenCalled();
    expect(mutate).not.toHaveBeenCalled();
    expect(created).toEqual([]);
  });

  it('renders the DM cap copy for a FetchError with code DM_UPLOAD_CAP', async () => {
    routeUpload(() => Promise.reject(new FetchError('Upload limit reached', 409, UPLOAD_URL, 'DM_UPLOAD_CAP')));
    const { deps, mutate } = makeDeps();
    const { result } = renderUpload(deps);
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    expect(result.current.notice).toBe(chat.dmPhotoCapReached);
    expect(result.current.isUploading).toBe(false);
    expect(mutate).not.toHaveBeenCalled();
    // The blob created for the attempt is revoked on failure.
    expect(revoked).toEqual(created);
  });

  it("maps a '3 MB' rejection to photoTooLarge", async () => {
    routeUpload(() => Promise.reject(new FetchError('File exceeds 3 MB', 400, UPLOAD_URL)));
    const { deps } = makeDeps();
    const { result } = renderUpload(deps);
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    expect(result.current.notice).toBe(chat.photoTooLarge);
  });

  it("maps a 'JPEG, PNG or WebP' rejection to photoUnsupported", async () => {
    routeUpload(() => Promise.reject(new FetchError('Only JPEG, PNG or WebP allowed', 400, UPLOAD_URL)));
    const { deps } = makeDeps();
    const { result } = renderUpload(deps);
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    expect(result.current.notice).toBe(chat.photoUnsupported);
  });

  it('maps any other rejection to photoSendFail and restores the draft', async () => {
    routeUpload(() => Promise.reject(new TypeError('Failed to fetch')));
    const { deps, state, setDraft } = makeDeps('  my caption  ');
    const { result } = renderUpload(deps);
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    expect(result.current.notice).toBe(chat.photoSendFail);
    // Cleared before the await, then restored (trimmed caption) on failure.
    expect(setDraft).toHaveBeenNthCalledWith(1, '');
    expect(state.draft).toBe('my caption');
  });

  it('uploads, sends optimistically with the path, and records the blob preview', async () => {
    routeUpload(() => Promise.resolve({ path: MANAGED_PATH, bytes: 1024 }));
    const { deps, mutate, state } = makeDeps(' look at this ');
    const { result } = renderUpload(deps);
    const file = smallFile();
    const evt = pickEvent(file);
    await act(async () => {
      await result.current.handlePhotoPick(evt);
    });
    expect(evt.target.value).toBe('');
    expect(mockFetcher).toHaveBeenCalledTimes(1);
    const [url, init] = mockFetcher.mock.calls[0] as [string, { method: string; body: FormData }];
    expect(url).toBe(UPLOAD_URL);
    expect(init.method).toBe('POST');
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get('file')).toBe(file);
    expect(mutate).toHaveBeenCalledWith({
      content: 'look at this',
      clientMessageId: 'cid-1',
      attachmentPath: MANAGED_PATH,
    });
    expect(state.draft).toBe('');
    expect(result.current.notice).toBeNull();
    expect(result.current.isUploading).toBe(false);
    expect(result.current.previews).toEqual({ 'cid-1': 'blob:mock-1' });
    expect(revoked).toEqual([]);
  });

  it('revokes a preview once its authoritative row reconciles', async () => {
    routeUpload(() => Promise.resolve({ path: MANAGED_PATH, bytes: 1024 }));
    const { deps } = makeDeps();
    const { result, rerender } = renderUpload(deps);
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    // Still optimistic → kept.
    rerender({ ...deps, messages: [{ id: 'local-cid-1', clientMessageId: 'cid-1' }] });
    expect(result.current.previews).toEqual({ 'cid-1': 'blob:mock-1' });
    expect(revoked).toEqual([]);
    // Authoritative echo → revoked and dropped.
    rerender({ ...deps, messages: [{ id: 'msg-42', clientMessageId: 'cid-1' }] });
    expect(result.current.previews).toEqual({});
    expect(revoked).toEqual(['blob:mock-1']);
  });

  it('unmount with a pending upload does not throw; only transferred-but-unreconciled blobs are revoked', async () => {
    let call = 0;
    routeUpload(() => {
      call += 1;
      return call === 1
        ? Promise.resolve({ path: MANAGED_PATH, bytes: 1024 })
        : new Promise<never>(() => {}); // never resolves
    });
    const { deps } = makeDeps();
    const { result, unmount } = renderUpload(deps);
    // First pick completes → blob:mock-1 transferred to the previews map.
    await act(async () => {
      await result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    // Second pick hangs mid-upload → blob:mock-2 still owned by the handler.
    act(() => {
      void result.current.handlePhotoPick(pickEvent(smallFile()));
    });
    expect(result.current.isUploading).toBe(true);
    expect(created).toEqual(['blob:mock-1', 'blob:mock-2']);
    expect(() => unmount()).not.toThrow();
    expect(revoked).toEqual(['blob:mock-1']);
  });
});
