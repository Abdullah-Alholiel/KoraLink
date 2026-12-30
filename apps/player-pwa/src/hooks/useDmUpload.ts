'use client';

import { useEffect, useRef, useState } from 'react';
import type { ChangeEvent, Dispatch, SetStateAction } from 'react';
import { useTranslations } from 'next-intl';
import type { UseMutationResult } from '@tanstack/react-query';
import { fetcher, FetchError } from '@/lib/fetcher';
import { uuid } from '@/lib/uuid';
import type { PersonalMessage } from '@/hooks/useConversations';

/** Client-side pre-check — the API enforces the same 3 MB cap (P2-482). */
export const MAX_CLIENT_DM_PHOTO_BYTES = 3 * 1024 * 1024;

export interface DmSendVariables {
  content: string;
  clientMessageId: string;
  attachmentPath?: string;
}

/**
 * The conversation-scoped pieces the upload flow needs. These are owned by
 * the page (`draft`) and by `useConversationMessages` (`messages`,
 * `sendMessage`) — passed in rather than re-subscribed so the conversation's
 * socket/query side effects are never mounted twice.
 */
export interface UseDmUploadDeps {
  /** Current composer text — captured as the photo caption. */
  draft: string;
  setDraft: Dispatch<SetStateAction<string>>;
  /** The conversation's send mutation (from useConversationMessages). */
  sendMessage: Pick<UseMutationResult<PersonalMessage | undefined, Error, DmSendVariables>, 'mutate'>;
  /** Merged message view — used to revoke previews once they reconcile. */
  messages: ReadonlyArray<Pick<PersonalMessage, 'id' | 'clientMessageId'>>;
}

export interface UseDmUploadResult {
  isUploading: boolean;
  /** Authored, localized upload-failure copy (null when nothing to show). */
  notice: string | null;
  /** blob: preview URLs keyed by the optimistic clientMessageId. */
  previews: Record<string, string>;
  handlePhotoPick: (e: ChangeEvent<HTMLInputElement>) => Promise<void>;
}

/**
 * P2-482 (run #294) DM photo flow, extracted from the conversation page:
 * pick → upload → send-with-path (upload-then-reference, same contract as
 * MatchChat). The optimistic bubble shows the photo immediately via a blob:
 * URL; the authoritative echo swaps in the managed path. Failure copy mirrors
 * the chat leg's authored branches.
 */
export function useDmUpload(conversationId: string, deps: UseDmUploadDeps): UseDmUploadResult {
  const { draft, setDraft, sendMessage, messages } = deps;
  const t = useTranslations();
  const [isUploading, setIsUploading] = useState(false);
  // Separate from the send path so a failed upload never locks the composer
  // (MatchChat precedent).
  const [notice, setNotice] = useState<string | null>(null);
  // A MAP, not a slot — PR-Agent r2: a second photo picked before the first
  // reconciles must not strip the first bubble's preview. Revoked per-entry on
  // reconcile; the unmount cleanup revokes the remainder.
  const [previews, setPreviews] = useState<Record<string, string>>({});

  const handlePhotoPick = async (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    if (file.size > MAX_CLIENT_DM_PHOTO_BYTES) {
      setNotice(t('chatSheet.photoTooLarge'));
      return;
    }
    setNotice(null);
    setIsUploading(true);
    // PR-Agent r3 (caption race): capture the caption and clear the draft
    // BEFORE awaiting the upload — the handler reads `draft` from its render
    // closure, so a Send tap while the upload is in flight would otherwise
    // send the same text twice (once standalone, once as the photo caption).
    const caption = draft.trim();
    setDraft('');
    let blobUrl: string | null = null;
    try {
      blobUrl = URL.createObjectURL(file);
      const form = new FormData();
      form.append('file', file);
      const { path } = await fetcher<{ path: string; bytes: number }>(
        `/media/dm?conversationId=${encodeURIComponent(conversationId)}`,
        { method: 'POST', body: form },
      );
      const clientMessageId = uuid();
      sendMessage.mutate({
        content: caption,
        clientMessageId,
        attachmentPath: path,
      });
      const previewUrl: string = blobUrl;
      setPreviews((prev) => ({ ...prev, [clientMessageId]: previewUrl }));
      blobUrl = null; // ownership transferred to state
    } catch (err) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      // PR-Agent r4 (lost input): the caption was cleared before the await —
      // restore it on failure unless the user typed something new meanwhile.
      setDraft((prev) => (prev ? prev : caption));
      // Code-ONLY for the cap branch (P2-488 rule) — a bare status fallback
      // would misrender cap copy for any future non-cap 409.
      const code = err instanceof FetchError ? err.code : undefined;
      const msg = err instanceof Error ? err.message : '';
      if (code === 'DM_UPLOAD_CAP') {
        // DM-specific copy: the DM ceiling is 100 (MAX_DM_UPLOAD_OBJECTS) —
        // the shared chat key hardcodes the match-chat cap (20). PR-Agent r1.
        setNotice(t('chatSheet.dmPhotoCapReached'));
      } else if (msg.includes('3 MB')) {
        setNotice(t('chatSheet.photoTooLarge'));
      } else if (msg.includes('JPEG, PNG or WebP')) {
        setNotice(t('chatSheet.photoUnsupported'));
      } else {
        setNotice(t('chatSheet.photoSendFail'));
      }
    } finally {
      setIsUploading(false);
    }
  };

  // Revoke each preview's blob URL once its authoritative row (with the
  // managed path) reconciles into the merged view.
  useEffect(() => {
    const reconciled = Object.keys(previews).filter((cid) =>
      messages.some(
        (m) => m.clientMessageId === cid && !m.id.startsWith('local-') && !m.id.startsWith('queued-'),
      ),
    );
    if (reconciled.length === 0) return;
    const next = { ...previews };
    for (const cid of reconciled) {
      URL.revokeObjectURL(next[cid]);
      delete next[cid];
    }
    setPreviews(next);
  }, [messages, previews]);

  // Unmount cleanup — revoke still-local blobs. PR-Agent r3 IMPORTANT: the
  // revocation set is captured in a REF (updated on every map change), and
  // the cleanup runs ONLY on true unmount (`[]` deps) — a `[previews]` dep
  // would run cleanup on EVERY map update and revoke still-optimistic
  // previews (the exact concurrent-pick bug the map exists to prevent).
  const previewsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    previewsRef.current = previews;
  }, [previews]);
  useEffect(() => {
    return () => {
      for (const url of Object.values(previewsRef.current)) URL.revokeObjectURL(url);
    };
  }, []);

  return { isUploading, notice, previews, handlePhotoPick };
}
