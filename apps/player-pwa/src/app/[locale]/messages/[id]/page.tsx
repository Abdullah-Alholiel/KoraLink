'use client';

import { useCallback, useEffect, useRef, useState, use } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import { classifyError, errorKey } from '@/lib/error-classify';
import { ArrowLeft, Send, AlertCircle, Loader2, MoreVertical, MessageSquare, Clock, ImagePlus, AlertTriangle, X } from 'lucide-react';
import MobileFrame from '@/components/layout/MobileFrame';
import Portal from '@/components/layout/Portal';
import { useConversations, useConversationMessages } from '@/hooks/useConversations';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { PersonalMessage } from '@/hooks/useConversations';
import PlayerProfileSheet from '@/components/matches/PlayerProfileSheet';
import ReportSheet from '@/components/matches/ReportSheet';
import DeleteMessageSheet from '@/components/messages/DeleteMessageSheet';
import { selectUser, useAppStore } from '@/store/useAppStore';
import { useNow } from '@/hooks/useNow';
import { uuid } from '@/lib/uuid';
import { resolveDateLocale } from '@/lib/format';
import { avatarUrl, dmUrl } from '@/lib/media-url';
import { fetcher, FetchError } from '@/lib/fetcher';
import type { RosterPlayer } from '@/types';

/** Client-side pre-check — the API enforces the same 3 MB cap (P2-482). */
const MAX_CLIENT_DM_PHOTO_BYTES = 3 * 1024 * 1024;

// ── Date grouping (same style as ChatSheet) ────────────

function getDateGroup(dateStr: string, now: Date): string {
  const d = new Date(dateStr);
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const msgDay = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  const diffDays = Math.round((msgDay.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));

  if (diffDays === 0) return 'today';
  if (diffDays === -1) return 'yesterday';
  if (diffDays < -1) return 'older';
  return 'today';
}

function groupMessages(
  messages: PersonalMessage[],
  t: (key: string) => string,
  locale: string,
  nowMs: number,
) {
  const groups: { label: string; messages: PersonalMessage[] }[] = [];
  const now = new Date(nowMs);

  for (const msg of messages) {
    const group = getDateGroup(msg.createdAt, now);
    const label =
      group === 'today' ? t('messages.today') :
      group === 'yesterday' ? t('messages.yesterday') :
      new Date(msg.createdAt).toLocaleDateString(resolveDateLocale(locale === 'ar' ? 'ar' : 'en'), { month: 'short', day: 'numeric' });

    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.messages.push(msg);
    } else {
      groups.push({ label, messages: [msg] });
    }
  }
  return groups;
}

export default function ConversationPage({
  params,
}: {
  params: Promise<{ id: string; locale: string }>;
}) {
  const { id } = use(params);
  const router = useRouter();
  const t = useTranslations();
  const locale = useLocale();
  const storeUser = useAppStore(selectUser);

  const { conversations } = useConversations();
  const {
    messages,
    isLoading,
    error,
    sendMessage,
    retryMessage,
    deleteMessage,
    refetch,
    queuedToast,
    // P2-225 (run #149): DM typing indicator.
    typingUserIds,
    emitTyping,
  } = useConversationMessages(id);
  const isOnline = useOnlineStatus();

  const [draft, setDraft] = useState('');
  // ── P2-514 (run #295): delete own message — long-press to open the
  // confirm sheet. Timer-based press-and-hold (450ms) on OWN DELIVERED
  // bubbles; cleaned up on release/cancel; non-delivered statuses keep
  // their existing affordances (retry/queued).
  const [deleteTarget, setDeleteTarget] = useState<PersonalMessage | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  // PR-Agent r4 (PR #422): the toast must never orphan — auto-dismiss after
  // 6s so a sheet closed mid-failure can't leave a permanent un-dismissable
  // error pill on screen (the CTA/cancel/X clearing paths all die with the
  // sheet).
  const deleteErrorTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearDeleteError = useCallback(() => {
    if (deleteErrorTimerRef.current) {
      clearTimeout(deleteErrorTimerRef.current);
      deleteErrorTimerRef.current = null;
    }
    setDeleteError(null);
  }, []);
  useEffect(() => clearDeleteError, [clearDeleteError]);
  const showDeleteError = useCallback(
    (msg: string) => {
      setDeleteError(msg);
      if (deleteErrorTimerRef.current) clearTimeout(deleteErrorTimerRef.current);
      deleteErrorTimerRef.current = setTimeout(() => {
        deleteErrorTimerRef.current = null;
        setDeleteError(null);
      }, 6000);
    },
    [],
  );
  const pressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clearPressTimer = useCallback(() => {
    if (pressTimerRef.current) {
      clearTimeout(pressTimerRef.current);
      pressTimerRef.current = null;
    }
  }, []);
  useEffect(() => clearPressTimer, [clearPressTimer]);
  const startDeletePress = useCallback(
    (m: PersonalMessage) => {
      clearPressTimer();
      pressTimerRef.current = setTimeout(() => {
        pressTimerRef.current = null;
        setDeleteError(null);
        setDeleteTarget(m);
      }, 450);
    },
    [clearPressTimer],
  );
  const confirmDelete = useCallback(() => {
    if (!deleteTarget) return;
    clearDeleteError();
    deleteMessage.mutate(
      { conversationId: id, messageId: deleteTarget.id },
      {
        onSuccess: () => {
          setDeleteTarget(null);
          clearDeleteError();
        },
        onError: () => {
          // The hook's onError undoes the optimistic tombstone (offline-safe)
          // and refetches; keep the sheet open with the authored failure copy
          // (auto-dismisses — never orphans after a mid-failure close).
          showDeleteError(t('chatSheet.deleteMessageFailed'));
        },
      },
    );
  }, [deleteTarget, deleteMessage, id, t, clearDeleteError, showDeleteError]);
  // ── P2-482 (run #294): DM photo picker + upload state ──
  const photoInputRef = useRef<HTMLInputElement | null>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  // Authored, localized upload-failure copy — separate from the send path so
  // a failed upload never locks the composer (MatchChat precedent).
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  // Immediate local preview for photo sends: blob: URLs keyed by the optimistic
  // clientMessageId (a MAP, not a slot — PR-Agent r2: a second photo picked
  // before the first reconciles must not strip the first bubble's preview).
  // Revoked per-entry on reconcile; the unmount cleanup revokes the remainder.
  const [localPreviews, setLocalPreviews] = useState<Record<string, string>>({});
  // P2-483 parity: full-screen viewer state (loading → loaded | unavailable).
  // Keyed by the message's clientMessageId (stable across the optimistic →
  // authoritative id swap; PR-Agent r5: an id-keyed viewer flips to
  // "unavailable" mid-reconcile for a photo that actually delivered).
  const [lightboxKey, setLightboxKey] = useState<string | null>(null);
  const [lightboxLoad, setLightboxLoad] = useState<{ url: string; status: 'loaded' | 'error' } | null>(
    null,
  );
  const lightboxCloseRef = useRef<HTMLButtonElement | null>(null);
  const closeLightbox = useCallback(() => {
    setLightboxKey(null);
    setLightboxLoad(null);
  }, []);
  // PR-Agent r3: Escape closes the viewer (a focus-trapped overlay must be
  // keyboard-dismissable) and focus moves to its close button on open.
  useEffect(() => {
    if (lightboxKey === null) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        closeLightbox();
      }
    };
    window.addEventListener('keydown', handler);
    lightboxCloseRef.current?.focus();
    return () => window.removeEventListener('keydown', handler);
  }, [lightboxKey, closeLightbox]);
  // Hydration-safe clock (run #49): `now` is null during SSR AND the first
  // client render — identical on both sides — so the date-divider grouping
  // and per-bubble time labels can never server/client diverge (Reviewer A
  // IMPORTANT, run #49). Post-mount it flips to the device clock, refreshing
  // labels on the next render.
  const now = useNow();
  const nowMs = now ?? 0;
  // P1-31: the message being reported (overflow ⋯ on a received bubble).
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  // Profile sheet for the other participant (avatar / header taps).
  const [profilePlayer, setProfilePlayer] = useState<RosterPlayer | null>(null);
  const endRef = useRef<HTMLDivElement | null>(null);

  const conversation = conversations?.find((c) => c.id === id);
  const otherName = conversation?.otherParticipant.fullName ?? t('messages.directMessages');

  // The other participant — from the conversation summary, or derived from
  // the message history when the list query has not resolved yet.
  const otherParticipant =
    conversation?.otherParticipant ??
    (() => {
      const received = messages.find((m) => m.sender.id !== storeUser?.id);
      return received ? received.sender : null;
    })();

  const openProfile = (sender: PersonalMessage['sender']) => {
    setProfilePlayer({
      id: sender.id,
      userId: sender.id,
      name: sender.fullName ?? sender.handle ?? 'Player',
      avatarUrl: sender.avatarUrl ?? '',
      team: null,
      isHost: false,
    });
  };

  // PR-Agent r1 (t_a473d50a): one builder call per render — the header avatar
  // renders the managed path through the full API URL (null on
  // foreign/absent → letter-initials fallback). No cast, no double call.
  const headerAvatarSrc = conversation
    ? avatarUrl(conversation.otherParticipant.avatarUrl)
    : null;

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages.length]);

  const handleSend = () => {
    const content = draft.trim();
    if (!content) return;
    sendMessage.mutate({ content, clientMessageId: uuid() });
    setDraft('');
  };

  // P2-225: every keystroke pokes the (throttled) typing emitter — the hook
  // caps it at one WS emit per 2.5s; the server relays to the other user only.
  const handleDraftChange = (value: string) => {
    setDraft(value);
    emitTyping();
  };

  // ── P2-482 (run #294): pick → upload → send-with-path (upload-then-
  // reference, same contract as MatchChat). The optimistic bubble shows the
  // photo immediately via a blob: URL; the authoritative echo swaps in the
  // managed path. Failure copy mirrors the chat leg's authored branches.
  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    if (file.size > MAX_CLIENT_DM_PHOTO_BYTES) {
      setPhotoNotice(t('chatSheet.photoTooLarge'));
      return;
    }
    setPhotoNotice(null);
    setIsUploadingPhoto(true);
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
        `/media/dm?conversationId=${encodeURIComponent(id)}`,
        { method: 'POST', body: form },
      );
      const clientMessageId = uuid();
      sendMessage.mutate({
        content: caption,
        clientMessageId,
        attachmentPath: path,
      });
      const previewUrl: string = blobUrl;
      setLocalPreviews((prev) => ({ ...prev, [clientMessageId]: previewUrl }));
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
        setPhotoNotice(t('chatSheet.dmPhotoCapReached'));
      } else if (msg.includes('3 MB')) {
        setPhotoNotice(t('chatSheet.photoTooLarge'));
      } else if (msg.includes('JPEG, PNG or WebP')) {
        setPhotoNotice(t('chatSheet.photoUnsupported'));
      } else {
        setPhotoNotice(t('chatSheet.photoSendFail'));
      }
    } finally {
      setIsUploadingPhoto(false);
    }
  };

  // Revoke each preview's blob URL once its authoritative row (with the
  // managed path) reconciles into the merged view.
  useEffect(() => {
    const reconciled = Object.keys(localPreviews).filter(
      (cid) =>
        messages.some(
          (m) => m.clientMessageId === cid && !m.id.startsWith('local-') && !m.id.startsWith('queued-'),
        ),
    );
    if (reconciled.length === 0) return;
    const next = { ...localPreviews };
    for (const cid of reconciled) {
      URL.revokeObjectURL(next[cid]);
      delete next[cid];
    }
    setLocalPreviews(next);
  }, [messages, localPreviews]);

  // Unmount cleanup — revoke still-local blobs. PR-Agent r3 IMPORTANT: the
  // revocation set is captured in a REF (updated on every map change), and
  // the cleanup runs ONLY on true unmount (`[]` deps) — a `[localPreviews]`
  // dep would run cleanup on EVERY map update and revoke still-optimistic
  // previews (the exact concurrent-pick bug the map exists to prevent).
  const previewsRef = useRef<Record<string, string>>({});
  useEffect(() => {
    previewsRef.current = localPreviews;
  }, [localPreviews]);
  useEffect(() => {
    return () => {
      for (const url of Object.values(previewsRef.current)) URL.revokeObjectURL(url);
    };
  }, []);

  const handleRetry = (m: { clientMessageId?: string | null; content: string; attachmentPath?: string | null }) => {
    if (m.clientMessageId) {
      retryMessage(m.clientMessageId, m.content, m.attachmentPath ?? undefined);
    }
  };

  // ── P2-483 parity: lightbox resolution ── local blob preview while the
  // message is optimistic, managed path once authoritative. A vanished row /
  // foreign path renders the unavailable card (5-UX-state contract).
  const lightboxMsg =
    lightboxKey !== null
      ? messages.find(
          // Match BOTH keys (PR-Agent r6): the viewer opens with the message's
          // clientMessageId when present but falls back to its id — a message
          // whose clientMessageId is null (peer client omitted it) must still
          // resolve by id, never to the "unavailable" card.
          (m) => m.clientMessageId === lightboxKey || m.id === lightboxKey,
        ) ?? null
      : null;
  const lightboxUrl = lightboxMsg
    ? (lightboxMsg.id.startsWith('local-') || lightboxMsg.id.startsWith('queued-')) &&
      lightboxMsg.clientMessageId &&
      localPreviews[lightboxMsg.clientMessageId]
      ? localPreviews[lightboxMsg.clientMessageId!]
      : dmUrl(lightboxMsg.attachmentPath)
    : null;
  const lightboxStatus: 'loading' | 'loaded' | 'unavailable' =
    lightboxMsg === null || !lightboxUrl
      ? 'unavailable'
      : lightboxLoad !== null && lightboxLoad.url === lightboxUrl
        ? lightboxLoad.status === 'error'
          ? 'unavailable'
          : 'loaded'
        : 'loading';

  const groups = groupMessages(messages, t, locale, nowMs);

  return (
    <MobileFrame>
      <div className="flex flex-col h-full bg-brand-bg">
        {/* Header */}
        <div className="flex items-center gap-3 px-4 pt-[var(--top-safe-inset)] pb-3 bg-white border-b border-gray-100">
          <button
            onClick={() => router.back()}
            className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-50 active:scale-95 transition-transform"
            aria-label={t('common.back')}
          >
            <ArrowLeft className="w-5 h-5 text-brand-black rtl:-scale-x-100" strokeWidth={2} />
          </button>
          {/* Other participant — tap to open their profile sheet */}
          <button
            onClick={() => otherParticipant && openProfile(otherParticipant)}
            className="flex items-center gap-3 flex-1 min-w-0 text-start active:opacity-70 transition-opacity"
            aria-label={t('matchDetail.playerProfile')}
          >
            <span className="w-9 h-9 rounded-full bg-brand-green/10 flex items-center justify-center flex-shrink-0 overflow-hidden">
              {headerAvatarSrc ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img
                  src={headerAvatarSrc}
                  alt={otherName}
                  className="w-full h-full object-cover"
                />
              ) : (
                <span className="text-sm font-bold text-brand-green">
                  {otherName.charAt(0).toUpperCase()}
                </span>
              )}
            </span>
            <span className="text-base font-bold text-brand-black truncate">{otherName}</span>
          </button>
        </div>

        {/* Messages */}
        <div className="flex-1 overflow-y-auto scroll-container py-4">
          {/* P2-224: queued-send confirmation toast (info, auto-dismisses). */}
          {queuedToast && (
            <div
              role="status"
              className="mx-4 mb-2 rounded-lg bg-brand-green/10 text-brand-green px-3 py-2 flex items-center justify-center gap-1.5"
            >
              <Clock className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2} />
              <span className="text-[11px] font-medium">{t('messages.queuedOffline')}</span>
            </div>
          )}
          {!isOnline && !isLoading && !error && (
            <div
              className="mx-4 mb-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2"
              role="status"
            >
              <p className="text-[11px] text-amber-700 text-center">
                {t('messages.offlineCachedHistory')}
              </p>
            </div>
          )}
          {isLoading && (
            <div className="flex justify-center py-8">
              <span className="text-xs text-gray-400">{t('common.loading')}</span>
            </div>
          )}

          {error && (
            <div className="text-center py-8">
              <p className="text-xs text-gray-400">{t(errorKey(classifyError(error)))}</p>
              <button
                onClick={() => refetch()}
                className="mt-4 bg-brand-green text-white px-6 py-3 rounded-full text-sm font-bold active:scale-95 transition-transform"
              >
                {t('common.retry')}
              </button>
            </div>
          )}

          {!isLoading && !error && messages.length === 0 && (
            <div className="flex flex-col items-center justify-center py-12 px-8">
              <div className="w-14 h-14 rounded-full bg-gray-100 flex items-center justify-center mb-3">
                <MessageSquare className="w-7 h-7 text-gray-300" strokeWidth={1.5} />
              </div>
              <p className="text-sm text-gray-400 text-center">{t('messages.noMessagesYet')}</p>
            </div>
          )}

          {groups.map((group) => (
            <div key={group.label}>
              {/* Date divider — same pill style as ChatSheet */}
              <div className="flex items-center justify-center py-4">
                <div className="bg-gray-200/60 rounded-full px-3 py-0.5">
                  <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                    {group.label}
                  </span>
                </div>
              </div>

              {group.messages.map((m) => {
                const mine = m.sender.id === storeUser?.id;
                // PR-Agent r1 (t_a473d50a): one builder call per bubble —
                // null on foreign/absent → initials fallback, no cast.
                const bubbleAvatarSrc = m.sender.avatarUrl
                  ? avatarUrl(m.sender.avatarUrl)
                  : null;
                const timeStr = now === null
                  ? ' '
                  : new Date(m.createdAt).toLocaleTimeString(resolveDateLocale(locale === 'ar' ? 'ar' : 'en'), {
                      hour: 'numeric',
                      minute: '2-digit',
                      hour12: true,
                    });

                return (
                  // Full-width row (ChatSheet anatomy) — the bubble's
                  // max-w-[75%] resolves against a definite width here.
                  <div
                    key={m.id}
                    className={`flex items-end gap-2 px-4 py-1.5 ${
                      mine ? 'flex-row-reverse' : 'flex-row'
                    }`}
                  >
                    {/* Avatar (others only) — tap to open their profile sheet */}
                    {!mine && (
                      <button
                        onClick={() => openProfile(m.sender)}
                        className="group -mx-2 -mt-2 -mb-1.5 flex min-h-hit min-w-hit flex-shrink-0 items-center justify-center"
                        aria-label={t('matchDetail.playerProfile')}
                      >
                        {/* P2-397: 44px hit target, 28px visible avatar; negative margins keep the row layout. */}
                        <span
                          aria-hidden="true"
                          className="flex h-7 w-7 items-center justify-center overflow-hidden rounded-full bg-brand-green/20 transition-transform group-active:scale-95"
                        >
                          {bubbleAvatarSrc ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={bubbleAvatarSrc}
                              alt={m.sender.fullName ?? 'Player'}
                              className="w-full h-full object-cover"
                            />
                          ) : (
                            <span className="text-[10px] font-bold text-brand-green">
                              {(m.sender.fullName ?? m.sender.handle ?? 'P').charAt(0).toUpperCase()}
                            </span>
                          )}
                        </span>
                      </button>
                    )}

                    {/* Bubble */}
                    {m.deletedAt ? (
                      // P2-514 (run #295): tombstone — content AND photo are
                      // gone server-side; render the muted line instead of
                      // the bubble (both directions see the same shape).
                      <div
                        data-testid="dm-tombstone"
                        className="max-w-[75%] px-3 py-2"
                        role="status"
                      >
                        <p className="text-xs italic text-gray-400">
                          {t('messages.deletedTombstone')}
                        </p>
                      </div>
                    ) : (
                    <div
                      data-testid="dm-bubble"
                      onPointerDown={
                        mine && !m.status
                          ? (e) => {
                              // PR-Agent r6 (PR #422): primary button only —
                              // a desktop right-click hold must not arm the
                              // delete timer alongside the context menu.
                              if (e.button !== 0) return;
                              startDeletePress(m);
                            }
                          : undefined
                      }
                      onPointerUp={mine && !m.status ? clearPressTimer : undefined}
                      onPointerLeave={mine && !m.status ? clearPressTimer : undefined}
                      onPointerCancel={mine && !m.status ? clearPressTimer : undefined}
                      onContextMenu={mine && !m.status ? clearPressTimer : undefined}
                      className={`max-w-[75%] px-3.5 py-2.5 rounded-2xl ${
                        mine
                          ? 'bg-brand-green text-white rounded-br-md'
                          : 'bg-white shadow-sm border border-gray-100 rounded-bl-md'
                      }`}
                    >
                      {/* P2-482 (run #294): photo render — optimistic blob preview
                          while sending, managed participant-gated URL after. A
                          foreign/missing path renders the unavailable chip
                          (graceful, never a broken <img>). Tap opens the viewer. */}
                      {(() => {
                        const isLocal = m.id.startsWith('local-') || m.id.startsWith('queued-');
                        // PR-Agent r4: a QUEUED message's photo was already
                        // uploaded (upload-then-reference) — its managed path
                        // is servable NOW, so resolve it for local ids too
                        // (backfilled queue entries after a reload otherwise
                        // render a false "unavailable" chip).
                        const previewUrl =
                          isLocal && m.clientMessageId
                            ? localPreviews[m.clientMessageId] ?? null
                            : null;
                        const managedUrl =
                          previewUrl === null && m.attachmentPath ? dmUrl(m.attachmentPath) : null;
                        const photoUrl = previewUrl ?? managedUrl;
                        if (m.attachmentPath == null && !previewUrl) return null;
                        if (!photoUrl) {
                          return (
                            <div
                              className="mt-1 mb-1 flex items-center gap-1.5 rounded-lg bg-black/5 px-2.5 py-2 text-xs opacity-80"
                              role="status"
                            >
                              <ImagePlus className="w-3.5 h-3.5" strokeWidth={1.5} />
                              <span>{t('chatSheet.photoUnavailable')}</span>
                            </div>
                          );
                        }
                        return (
                          <button
                            type="button"
                            onClick={() => {
                              setLightboxLoad(null);
                              setLightboxKey(m.clientMessageId ?? m.id);
                            }}
                            className="block mt-1 mb-1 -mx-1 rounded-xl overflow-hidden"
                            aria-label={t('chatSheet.photoAlt')}
                          >
                            {/* eslint-disable-next-line @next/next/no-img-element -- auth-gated cross-origin API media path (cookie auth; same class as the avatar img) */}
                            <img
                              src={photoUrl}
                              alt={m.content?.trim() || t('chatSheet.photoAlt')}
                              className="max-h-64 w-auto max-w-full object-contain select-none"
                              draggable={false}
                              loading="lazy"
                            />
                          </button>
                        );
                      })()}
                      {m.content?.trim() && (
                        <p className="text-sm leading-relaxed break-words whitespace-pre-wrap">
                          {m.content}
                        </p>
                      )}
                    </div>
                    )}
  
                    {/* Time + delivery status (mine) / report overflow (theirs) */}
                    <span className={`flex items-center gap-1 flex-shrink-0 mb-0.5 ${mine ? 'text-end' : ''}`}>
                      <span className="text-[9px] text-gray-400">{timeStr}</span>
                      {mine && m.status === 'sending' && (
                        <Loader2 className="w-3 h-3 animate-spin text-gray-400" strokeWidth={2} />
                      )}
                      {mine && m.status === 'queued' && (
                        // P2-224: parked offline — will deliver on reconnect
                        // (same affordance as the match-chat queued badge).
                        <span
                          className="flex items-center gap-0.5 text-gray-400"
                          title={t('messages.queuedOffline')}
                          aria-label={t('messages.queuedOffline')}
                        >
                          <Clock className="w-3 h-3" strokeWidth={2} />
                        </span>
                      )}
                      {mine && m.status === 'failed' && (
                        <button
                          onClick={() => handleRetry(m)}
                          className="flex items-center justify-center"
                          aria-label={`${t('messages.failedToSend')} — ${t('messages.tapToRetry')}`}
                          title={t('messages.tapToRetry')}
                        >
                          <AlertCircle className="w-4 h-4 text-brand-red" strokeWidth={2} />
                        </button>
                      )}
                      {!mine && (
                        // P1-31: report an abusive received message.
                        <button
                          onClick={() => setReportTargetId(m.id)}
                          className="group -m-2 flex min-h-hit min-w-hit items-center justify-center"
                          aria-label={t('report.reportMessage')}
                        >
                          {/* P2-397: 44px hit target, 28px visual (-m-2 keeps the layout footprint). */}
                          <span
                            aria-hidden="true"
                            className="flex h-7 w-7 items-center justify-center rounded-full text-gray-300 transition-all group-hover:bg-gray-100 group-hover:text-gray-500 group-active:scale-95"
                          >
                            <MoreVertical className="w-4 h-4" strokeWidth={2} />
                          </span>
                        </button>
                      )}
                    </span>
                  </div>
                );
              })}
            </div>
          ))}
          <div ref={endRef} />
        </div>

        {/* Input row — same style as ChatSheet */}
        <div className="relative flex items-center gap-2 px-4 py-3 pb-safe border-t border-gray-100 flex-shrink-0 bg-white">
          {/* P2-225: typing indicator strip (above the input row, ChatSheet style). */}
          {typingUserIds.size > 0 && (
            <div
              role="status"
              className="absolute bottom-full left-0 right-0 px-4 pb-1 text-xs text-gray-500"
            >
              {typingUserIds.size === 1
                ? t('chatSheet.typingOne', {
                    name:
                      typingUserIds.size === 1 &&
                      otherParticipant?.id === [...typingUserIds][0]
                        ? otherParticipant?.fullName ??
                          otherParticipant?.handle ??
                          t('chatSheet.typingPlayer')
                        : t('chatSheet.typingPlayer'),
                  })
                : t('chatSheet.typingMany')}
            </div>
          )}
          <div className="flex-1 flex items-center gap-2 bg-gray-50 rounded-full px-4 py-2.5 border border-gray-100 focus-within:border-brand-green focus-within:bg-white transition-colors">
            <MessageSquare className="w-4 h-4 text-gray-400 flex-shrink-0" strokeWidth={1.5} />
            <input
              type="text"
              value={draft}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && handleSend()}
              placeholder={t('messages.typeMessage')}
              maxLength={2000}
              aria-label={t('messages.typeMessage')}
              className="flex-1 text-sm text-brand-black placeholder:text-gray-400 outline-none bg-transparent"
            />
            {draft.length > 0 && (
              <span className="text-[10px] text-gray-400 flex-shrink-0">{draft.length}/2000</span>
            )}
          </div>
          {/* P2-482 (run #294): DM photo attach — hidden input + 44px button
              (Reviewer B a11y: localized aria-label; disabled while an upload
              is in flight so taps can't stack uploads). */}
          <input
            ref={photoInputRef}
            type="file"
            accept="image/jpeg,image/png,image/webp"
            className="hidden"
            onChange={handlePhotoPick}
            aria-hidden="true"
            tabIndex={-1}
          />
          <button
            type="button"
            onClick={() => photoInputRef.current?.click()}
            disabled={isUploadingPhoto}
            className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full text-brand-green disabled:text-gray-300 active:scale-95 transition-transform flex-shrink-0"
            aria-label={t('chatSheet.photoAttachLabel')}
          >
            {isUploadingPhoto ? (
              <Loader2 className="w-5 h-5 animate-spin" strokeWidth={2} />
            ) : (
              <ImagePlus className="w-5 h-5" strokeWidth={1.5} />
            )}
          </button>
          <button
            onClick={handleSend}
            disabled={!draft.trim()}
            className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full bg-brand-green text-white disabled:bg-gray-200 disabled:text-gray-400 active:scale-95 transition-transform"
            aria-label={t('messages.send')}
          >
            <Send className="w-4 h-4" strokeWidth={2} />
          </button>
        </div>
        {/* P2-482: authored upload-failure copy (role=status, above nothing —
            renders under the composer row; never locks the composer). */}
        {photoNotice && (
          <div
            role="status"
            className="px-4 pb-2 text-xs text-brand-red flex items-center gap-1.5 flex-shrink-0 bg-white"
          >
            <AlertCircle className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2} />
            <span>{photoNotice}</span>
          </div>
        )}

        {/* P1-31: report sheet for a received message. */}
        <ReportSheet
          open={reportTargetId !== null}
          onClose={() => setReportTargetId(null)}
          subjectType="message"
          subjectId={reportTargetId ?? ''}
          subjectLabel={t('report.subjectMessage')}
          title={t('report.messageSheetTitle')}
        />

        {/* P2-514 (run #295): confirm-before-delete for the sender's own
            message. Authored failure copy renders inside the sheet (the
            optimistic tombstone was reverted by the hook on error). */}
        <DeleteMessageSheet
          isOpen={deleteTarget !== null}
          onClose={() => {
            setDeleteTarget(null);
            clearDeleteError();
          }}
          onConfirm={confirmDelete}
          isPending={deleteMessage.isPending}
        />
        {deleteError && (
          <div
            role="alert"
            className="fixed bottom-[calc(var(--bottom-safe-inset,0px)+5.5rem)] left-0 right-0 z-[60] flex justify-center px-4 pointer-events-none"
          >
            <p className="rounded-full bg-brand-red/95 px-4 py-2 text-xs font-bold text-white shadow-lg max-w-[85%] text-center">
              {deleteError}
            </p>
          </div>
        )}

        {/* Profile sheet — avatar / header taps (same sheet as match rosters). */}
        <PlayerProfileSheet
          player={profilePlayer}
          onClose={() => setProfilePlayer(null)}
        />

        {/* P2-483 parity (run #294): full-screen photo viewer — portaled to
            document.body (iOS stacking trap), z-[85] above banners/sheets,
            loading → loaded | unavailable states, single tab stop. */}
        {lightboxKey !== null && (
          <Portal>
            <div
              className="fixed inset-0 z-[85] bg-black/90 flex items-center justify-center overscroll-contain touch-none p-4"
              onClick={closeLightbox}
              role="dialog"
              aria-modal="true"
              aria-label={t('chatSheet.lightboxAria')}
              onKeyDown={(e) => {
                if (e.key === 'Tab') e.preventDefault();
              }}
            >
              {lightboxStatus === 'unavailable' ? (
                <div
                  role="alert"
                  className="max-w-xs w-full rounded-2xl bg-white p-5 text-center shadow-xl"
                  onClick={(e) => e.stopPropagation()}
                >
                  <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-full bg-red-50">
                    <AlertTriangle className="h-6 w-6 text-brand-red" strokeWidth={1.5} />
                  </div>
                  <p className="text-sm font-bold text-brand-black">
                    {t('chatSheet.lightboxUnavailableTitle')}
                  </p>
                  <p className="mt-1 text-xs text-gray-500">
                    {t('chatSheet.lightboxUnavailableBody')}
                  </p>
                </div>
              ) : (
                <>
                  {lightboxStatus === 'loading' && (
                    <div
                      role="status"
                      className="absolute inset-0 flex flex-col items-center justify-center gap-2 text-white pointer-events-none"
                    >
                      <Loader2 className="h-8 w-8 animate-spin" strokeWidth={2} />
                      <span className="text-xs">{t('chatSheet.lightboxLoading')}</span>
                    </div>
                  )}
                  {/* eslint-disable-next-line @next/next/no-img-element -- auth-gated cross-origin API media path (cookie auth; same class as the bubble img) */}
                  <img
                    src={lightboxUrl ?? undefined}
                    alt={lightboxMsg?.content?.trim() || t('chatSheet.photoAlt')}
                    className={`max-h-full max-w-full object-contain select-none ${
                      lightboxStatus === 'loading' ? 'invisible' : ''
                    }`}
                    draggable={false}
                    onClick={(e) => e.stopPropagation()}
                    onLoad={() =>
                      lightboxUrl && setLightboxLoad({ url: lightboxUrl, status: 'loaded' })
                    }
                    onError={() =>
                      lightboxUrl && setLightboxLoad({ url: lightboxUrl, status: 'error' })
                    }
                  />
                </>
              )}
              <button
                type="button"
                onClick={(e) => {
                  e.stopPropagation();
                  closeLightbox();
                }}
                className="absolute top-[calc(var(--top-safe-inset,0px)+0.75rem)] right-4 w-10 h-10 min-h-hit min-w-hit rounded-full bg-white/15 hover:bg-white/25 active:scale-95 transition-all flex items-center justify-center text-white"
                aria-label={t('common.close')}
              >
                <X className="w-5 h-5" strokeWidth={2} />
              </button>
            </div>
          </Portal>
        )}
      </div>
    </MobileFrame>
  );
}
