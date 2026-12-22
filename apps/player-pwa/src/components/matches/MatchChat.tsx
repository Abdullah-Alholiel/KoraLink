'use client';

import { useState, useRef, useEffect, useCallback, Fragment } from 'react';
import { Loader2, MessageSquare, AlertTriangle, AlertCircle, X, Send, Wifi, WifiOff, MoreVertical, Clock, ArrowLeft, Maximize2, Image as ImageIcon } from 'lucide-react';
import { useTranslations, useLocale } from 'next-intl';
import { useMatchChat } from '@/hooks/useMessages';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import type { MatchMessage } from '@/hooks/useMessages';
import { useAppStore, selectUser } from '@/store/useAppStore';
import { uuid } from '@/lib/uuid';
import { resolveDateLocale, formatCount, type AppLocale } from '@/lib/format';
import { useNow } from '@/hooks/useNow';
import { classifyError, errorKey, type ErrorKind } from '@/lib/error-classify';
import { chatUrl } from '@/lib/media-url';
import { fetcher, FetchError } from '@/lib/fetcher';
import Portal from '@/components/layout/Portal';
import ReportSheet from '@/components/matches/ReportSheet';

/** Client-side mirror of the API's MAX_CHAT_BYTES (storage.service.ts). */
const MAX_CLIENT_PHOTO_BYTES = 3 * 1024 * 1024;

/**
 * P2-281 M-2 — the shared match-lobby chat surface.
 *
 * ONE body, TWO destinations:
 *  - `variant="sheet"` → ChatSheet's BottomSheet (quick peek from match page).
 *  - `variant="page"`  → /match/[id]/chat full-thread route (long threads).
 *
 * The sheet variant renders the "Open full thread" affordance in its header;
 * the page variant swaps the X for a back arrow and drops the BottomSheet
 * min-height in favor of the standard flex column (min-h-0 scroller).
 * Logic (hook wiring, grouping, optimistic send, offline queue, reports) is
 * byte-identical across variants — extracted verbatim from ChatSheet so the
 * two surfaces cannot drift.
 */

interface MatchChatProps {
    matchId: string;
    matchTitle: string;
    variant: 'sheet' | 'page';
    /** Sheet: closes the BottomSheet. Page: navigates back. */
    onRequestClose: () => void;
    /** Sheet-only: expands to the full-thread route (page variant ignores it). */
    onExpand?: () => void;
}

// ── Date grouping helpers ──────────────────────────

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
  messages: MatchMessage[],
  t: (key: string) => string,
  locale: string,
  nowMs: number,
) {
  const groups: { label: string; messages: MatchMessage[] }[] = [];
  // Hydration-safe clock (run #50, P2-59): `now` passed in from the
  // component's useNow() — null pre-mount buckets everything "older"
  // identically on both sides. Previously a render-path new Date().
  const now = new Date(nowMs);

  for (const msg of messages) {
    const group = getDateGroup(msg.created_at, now);
    const label =
      group === 'today' ? t('messages.today') :
      group === 'yesterday' ? t('messages.yesterday') :
      new Date(msg.created_at).toLocaleDateString(resolveDateLocale(locale === 'ar' ? 'ar' : 'en'), { month: 'short', day: 'numeric' });

    const last = groups[groups.length - 1];
    if (last && last.label === label) {
      last.messages.push(msg);
    } else {
      groups.push({ label, messages: [msg] });
    }
  }
  return groups;
}

// ── Component ──────────────────────────────────────

export default function MatchChat({
    matchId,
    matchTitle,
    variant,
    onRequestClose,
    onExpand,
}: MatchChatProps) {
  const t = useTranslations();
  const locale = useLocale() as AppLocale;
  const user = useAppStore(selectUser);
  const currentUserId = user?.id;

  const {
    messages,
    isLoading,
    error,
    refetch,
    isConnected,
    sendMessage,
    retryMessage,
    hasMore,
    isLoadingOlder,
    loadOlder,
    typingUserIds,
    emitTyping,
    // P2-196 (run #132): reconnect-backfill marker — divider above the first
    // message that arrived while the socket was down; tappable to dismiss.
    missedMarker,
    dismissMissedMarker,
  } = useMatchChat(
    matchId,
    (err) => setChatNoticeKind(classifyError(err)),
    // Fires when a send is parked offline — show the "will send" toast.
    // Closure over setQueuedToast is safe: it runs on a later event, after
    // the component body has fully executed (no TDZ at call time).
    {
      onQueued: () => {
        setQueuedToast(true);
      },
    },
  );
  // P2-172: offline awareness for the queued-send affordance (banner +
  // queued marker toast). SSR-safe: defaults true until the client effect.
  const isOnline = useOnlineStatus();

  const [input, setInput] = useState('');
  // ── P1-3 media leg (run #275): chat photo upload ──
  const photoInputRef = useRef<HTMLInputElement>(null);
  const [isUploadingPhoto, setIsUploadingPhoto] = useState(false);
  // Authored, localized upload-failure copy (photoTooLarge / photoSendFail) —
  // kept separate from chatNoticeKind so a failed upload never locks the
  // composer the way a chat-closed failure does.
  const [photoNotice, setPhotoNotice] = useState<string | null>(null);
  // P1-3 media leg (run #275): immediate local preview for photo sends —
  // keyed to the optimistic message's client_message_id so the blob: URL
  // drops exactly when reconcile swaps in the authoritative message (which
  // carries the managed /media/chat path).
  const [localPreview, setLocalPreview] = useState<{ url: string; clientMessageId: string } | null>(
    null,
  );
  // PR-Agent r1 MINOR (run #275): revoke the blob the moment the optimistic
  // message reconciles (id no longer local/queued) — not on the NEXT pick or
  // unmount — so a long-lived chat session doesn't retain image bytes for
  // every photo ever sent. The unmount cleanup below covers the still-local
  // case.
  const localPreviewRef = useRef(localPreview);
  localPreviewRef.current = localPreview;
  useEffect(() => {
    if (!localPreview) return;
    const stillLocal = messages.some(
      (m) =>
        m.client_message_id === localPreview.clientMessageId &&
        (m.id.startsWith('local-') || m.id.startsWith('queued-')),
    );
    if (!stillLocal) {
      URL.revokeObjectURL(localPreview.url);
      setLocalPreview(null);
    }
    // Keyed on the client id only: messages changes drive it, the guard reads
    // the freshest state via the closure over this render.
    // eslint-disable-next-line react-hooks/exhaustive-deps -- revocation effect, reads `messages` intentionally
  }, [localPreview?.clientMessageId, messages]);
  // Unmount: revoke whatever preview is still held (never replaced).
  useEffect(() => {
    return () => {
      if (localPreviewRef.current) URL.revokeObjectURL(localPreviewRef.current.url);
    };
  }, []);
  // P2-111 (run #81): why the last send failed — the classified ErrorKind,
  // rendered via errors.* (what happened + why + what to do next). A
  // transient failure clears when the user types again; a chat-closed
  // failure is permanent for this match, so the notice stays and the
  // composer locks (an ended match does not reopen).
  const [chatNoticeKind, setChatNoticeKind] = useState<ErrorKind | null>(null);
  const chatClosedLocked = chatNoticeKind === 'chatClosed';
  // P1-31 parity (run #53): report an abusive RECEIVED lobby message — same
  // pattern as the DM conversation surface (messages/[id]/page.tsx).
  const [reportTargetId, setReportTargetId] = useState<string | null>(null);
  // P2-172: fires once per offline send ("will send when back online").
  const queuedToastShownRef = useRef(false);
  const [queuedToast, setQueuedToast] = useState(false);
  // P2-483 (Reviewer B #276): full-screen viewer for a chat photo — the
  // message id (stable, survives re-renders) of the tapped bubble; null =
  // closed. The URL re-resolves at render time from the SAME message row,
  // so an optimistic preview that reconciles to its final served URL
  // updates the overlay too.
  const [lightboxId, setLightboxId] = useState<string | null>(null);
  // P2-483 residual (run #288): the tapped row's client_message_id — an
  // optimistic `local-*` row is REPLACED by its server row (new id, same
  // client_message_id) on reconcile; without this fallback that normal
  // success path would read as "photo no longer available".
  const [lightboxClientId, setLightboxClientId] = useState<string | null>(null);
  // P2-483 residual (run #288): per-URL image load outcome. Keyed by URL so
  // a URL change (blob preview → served path) drops back to loading
  // without a reset effect; absent/mismatched entry = still loading.
  const [lightboxLoad, setLightboxLoad] = useState<{
    url: string;
    status: 'loaded' | 'error';
  } | null>(null);
  // P2-483: dismissal plumbing for the overlay — close button, backdrop tap
  // and Escape all resolve to the same state flip. Declared with the other
  // handlers (before the early return).
  const closeLightbox = useCallback(() => setLightboxId(null), []);
  // P2-483: Escape closes the viewer (a11y). Registered only while open and
  // removed on close/unmount — no cross-mount listener leak (the vitest
  // module-singleton listener lesson from run #150 applies to global
  // window listeners registered per component mount).
  useEffect(() => {
    if (lightboxId === null) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') closeLightbox();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [lightboxId, closeLightbox]);
  // P2-483: resolve the overlay's message + URL from the LIVE list (the
  // state is id-keyed, not a URL snapshot) — an optimistic blob preview
  // reconciles to its served URL while the viewer is open, exactly like
  // the bubble's own photoUrl derivation below.
  const lightboxMsg =
    lightboxId !== null
      ? messages.find((m) => m.id === lightboxId) ??
        (lightboxClientId !== null
          ? messages.find((m) => m.client_message_id === lightboxClientId) ?? null
          : null)
      : null;
  const lightboxUrl = lightboxMsg
    ? lightboxMsg.id.startsWith('local-') || lightboxMsg.id.startsWith('queued-')
      ? localPreview !== null &&
        localPreview.clientMessageId === lightboxMsg.client_message_id
        ? localPreview.url
        : null
      : chatUrl(lightboxMsg.attachment_path)
    : null;
  // P2-483 residual (run #288): the overlay's 5-UX-state resolution —
  // unavailable when the row left the live list (orphan-reaper / deletion),
  // its URL stopped resolving, or the image itself failed to load
  // (expired/reaped media). Otherwise loading until onLoad fires.
  const lightboxStatus: 'loading' | 'loaded' | 'unavailable' =
    lightboxMsg === null || !lightboxUrl
      ? 'unavailable'
      : lightboxLoad !== null && lightboxLoad.url === lightboxUrl
        ? lightboxLoad.status === 'error'
          ? 'unavailable'
          : 'loaded'
        : 'loading';
  // PR-Agent #411 r1 (a11y): the modal must OWN focus while open — moved in
  // on open, restored to the trigger on close; Escape stays wired.
  const lightboxCloseRef = useRef<HTMLButtonElement | null>(null);
  const lightboxTriggerRef = useRef<HTMLElement | null>(null);
  // PR-Agent #411 r6 (IMPORTANT): only a REAL open→close cycle may restore
  // focus — on initial mount the id is null and the trigger ref empty, so
  // restoring unconditionally stole focus (mobile keyboard pop) on every
  // chat mount. The previous id gates the restore branch.
  const lightboxPrevIdRef = useRef<string | null>(null);
  useEffect(() => {
    const prevId = lightboxPrevIdRef.current;
    lightboxPrevIdRef.current = lightboxId;
    if (lightboxId === null) {
      if (prevId === null) return;
      // PR-Agent #414 r1 (MINOR): clear the per-URL load outcome on close —
      // a transient onError (brief offline moment) must not brick the photo
      // for the whole session; reopening retries the fetch fresh.
      setLightboxLoad(null);
      const trigger = lightboxTriggerRef.current;
      lightboxTriggerRef.current = null;
      if (trigger?.isConnected) {
        trigger.focus();
      } else {
        // PR-Agent #411 r5 (edge): the trigger bubble can be UNMOUNTED by the
        // same list update that auto-closed the viewer (message deleted) —
        // focusing a detached node is a silent no-op. Fall back to the chat
        // input, the surface's primary focus target.
        inputRef.current?.focus();
      }
      return;
    }
    const el = document.activeElement as HTMLElement | null;
    lightboxTriggerRef.current = el;
    const timer = setTimeout(() => lightboxCloseRef.current?.focus(), 0);
    return () => clearTimeout(timer);
  }, [lightboxId]);
  // PR-Agent #411 r7 (MINOR): lock the document scroll while the viewer is
  // open — touch-none stops touch gestures, but a desktop wheel/keyboard
  // scroll still chains to the document scroller behind the opaque overlay.
  // Registered ONLY while open (early return = no mount-time side effect).
  useEffect(() => {
    if (lightboxId === null) return;
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = prev;
    };
  }, [lightboxId]);
  // PR-Agent #411 r3 superseded (run #288, P2-483 residual): a message that
  // leaves the live list while the viewer is open (refetch/socket deletion,
  // orphan reaper) no longer auto-closes the overlay silently — it renders
  // the truthful "photo no longer available" state (lightboxStatus) and the
  // user dismisses it; the close path (focus restore incl. the r5 detached-
  // trigger fallback, Escape teardown) then runs as normal.
  const messagesEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  // P2-99: resolve a typer's display name from the merged message view;
  // falls back to a localized "player" word when the user hasn't spoken yet
  // (or their profile name is null).
  const resolveTypingName = (userId: string): string =>
    messages.find((msg) => msg.user_id === userId)?.user.full_name ||
    t('chatSheet.typingPlayer');

  // ── Auto-scroll to bottom on NEW messages ──
  // P1-3 (run #65): keyed on the LAST message id, not the list length —
  // prepending an older page (load-older) must NOT yank the user to the
  // bottom; only a genuinely new latest message should scroll.
  // (P2-87 rider, run #67: extracted the expression to a variable so the
  // dep array is statically checkable — clears the --max-warnings 0 CI rule.)
  const lastMessageId =
    messages.length > 0 ? messages[messages.length - 1].id : '';
  useEffect(() => {
    if (messagesEndRef.current) {
      messagesEndRef.current.scrollIntoView({ behavior: 'smooth' });
    }
  }, [lastMessageId]);

  // ── Focus input on mount ──
  // Both variants mount only when visible (sheet children mount at open;
  // the page route mounts on navigation), so a mount effect covers both.
  useEffect(() => {
    const delay = variant === 'sheet' ? 300 : 100;
    const timer = setTimeout(() => inputRef.current?.focus(), delay);
    return () => clearTimeout(timer);
  }, [variant]);

  // ── P2-172: "will send when back online" toast after an offline send ──
  // Shows once per offline send; auto-dismisses. Declared BEFORE the early
  // return (hook order stays stable regardless of isOpen).
  useEffect(() => {
    if (!queuedToast) return;
    if (queuedToastShownRef.current) {
      setQueuedToast(false);
      return;
    }
    queuedToastShownRef.current = true;
    const timer = setTimeout(() => {
      setQueuedToast(false);
      queuedToastShownRef.current = false;
    }, 3000);
    return () => clearTimeout(timer);
  }, [queuedToast]);

  // Hydration-safe wall clock (P2-59, run #50): null pre-mount → 0 buckets
  // all messages "older" on the first render, identical on both sides; the
  // device clock takes over from the first effect onward.
  const nowMs = useNow() ?? 0;

  const grouped = groupMessages(messages, t, locale, nowMs);

  const handleSend = () => {
    const trimmed = input.trim();
    if (!trimmed) return;
    sendMessage.mutate({ content: trimmed, clientMessageId: uuid() });
    setInput('');
  };

  // ── P1-3 media leg (run #275): pick → upload → send-with-path ──
  // The upload returns a MANAGED path (/media/chat/...); the message send
  // then references it (upload-then-reference, same contract as dispute
  // evidence). The optimistic bubble shows the photo immediately via a
  // blob: URL; the authoritative echo swaps in the managed path.
  const handlePhotoPick = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-picking the same file
    if (!file) return;
    if (file.size > MAX_CLIENT_PHOTO_BYTES) {
      setPhotoNotice(t('chatSheet.photoTooLarge'));
      return;
    }
    setPhotoNotice(null);
    setIsUploadingPhoto(true);
    let blobUrl: string | null = null;
    try {
      blobUrl = URL.createObjectURL(file);
      const form = new FormData();
      form.append('file', file);
      const { path } = await fetcher<{ path: string; bytes: number }>(
        `/media/chat?matchId=${encodeURIComponent(matchId)}`,
        { method: 'POST', body: form },
      );
      const clientMessageId = uuid();
      sendMessage.mutate({
        content: input.trim(),
        clientMessageId,
        attachmentPath: path,
      });
      setInput('');
      setLocalPreview({ url: blobUrl, clientMessageId });
      blobUrl = null; // ownership transferred to state
    } catch (err) {
      if (blobUrl) URL.revokeObjectURL(blobUrl);
      // P2-488: map by the STRUCTURED code for the cap branch, never by
      // English copy. The API's per-match photo cap is a
      // 409 { code: 'CHAT_UPLOAD_CAP' } — it must not fall into the generic
      // "check your connection" copy (false network blame). The API never
      // returns 413 (the old check was dead code). The 400 branches keep a
      // message fallback because those authored rejects carry no code.
      const code = err instanceof FetchError ? err.code : undefined;
      const msg = err instanceof Error ? err.message : '';
      // r2 (PR-Agent r1 on #401): code-ONLY for the cap branch — a bare status
      // fallback would misrender cap copy for any future non-cap 409.
      if (code === 'CHAT_UPLOAD_CAP') {
        setPhotoNotice(t('chatSheet.photoCapReached'));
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

  const handleRetry = (msg: MatchMessage) => {
    if (msg.client_message_id) {
      // PR-Agent r2 (run #275): a failed PHOTO-ONLY message has empty content
      // — the retry must carry attachment_path or the send trips the
      // both-empty guard (400 / WS reject).
      retryMessage(msg.client_message_id, msg.content, msg.attachment_path ?? undefined);
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSend();
    }
  };

  const isSheet = variant === 'sheet';

  return (
    <>
        {/* Header — sheet: X + expand affordance; page: back arrow */}
        <div
            className={`flex items-center justify-between px-5 pb-3 flex-shrink-0 border-b border-gray-50 bg-white ${
                isSheet ? '' : 'pt-[var(--top-safe-inset)]'
            }`}
        >
            {!isSheet && (
                <button
                    onClick={onRequestClose}
                    className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-50 flex-shrink-0 active:scale-95 transition-transform"
                    aria-label={t('common.back')}
                >
                    <ArrowLeft className="w-5 h-5 text-brand-black rtl:-scale-x-100" strokeWidth={2} />
                </button>
            )}
            <div className="flex-1 min-w-0">
                <h2 className="text-base font-bold text-brand-black truncate">
                    {matchTitle}
                </h2>
                <div className="flex items-center gap-1.5 mt-0.5">
                    {isConnected ? (
                        <>
                            <Wifi className="w-3 h-3 text-brand-green" strokeWidth={2.5} />
                            <span className="text-[10px] text-brand-green font-medium">{t('messages.online')}</span>
                        </>
                    ) : (
                        <>
                            <WifiOff className="w-3 h-3 text-gray-400" strokeWidth={2} />
                            <span className="text-[10px] text-gray-400">{t('messages.offline')}</span>
                        </>
                    )}
                </div>
            </div>
            {/* P2-281 M-2: expand affordance — long threads get the full-page
                route instead of being trapped in the sheet. Sheet-only. */}
            {isSheet && onExpand && (
                <button
                    type="button"
                    onClick={onExpand}
                    data-testid="chat-expand"
                    className="flex items-center gap-1 text-xs font-bold text-brand-green bg-brand-green/10 rounded-full px-3 py-1.5 flex-shrink-0 active:scale-95 transition-transform ms-2"
                >
                    <Maximize2 className="w-3.5 h-3.5" strokeWidth={2} />
                    <span className="whitespace-nowrap">{t('chatSheet.openFullThread')}</span>
                </button>
            )}
            {isSheet && (
                <button
                    onClick={onRequestClose}
                    className="w-8 h-8 min-h-hit min-w-hit rounded-full bg-gray-100 flex items-center justify-center ms-3 flex-shrink-0 active:scale-95 transition-transform"
                    aria-label={t('common.close')}
                >
                    <X className="w-4 h-4 text-gray-500" strokeWidth={2} />
                </button>
            )}
        </div>

        {/* Messages area — sheet keeps its BottomSheet min-height; the page
            variant is the flex-column scroller (single-scroller standard). */}
        <div className={`flex-1 overflow-y-auto scroll-container bg-gray-50/50 ${isSheet ? 'min-h-[200px]' : 'min-h-0'}`}>
          {/* P1-3 (run #65): load-older affordance — scrollback past the
              newest-50 window. Hidden while the initial history loads. */}
          {!isLoading && hasMore && (
            <div className="flex justify-center py-3">
              <button
                onClick={() => loadOlder()}
                disabled={isLoadingOlder}
                className="flex items-center gap-1.5 text-xs font-semibold text-brand-green active:scale-95 transition-transform disabled:opacity-50"
              >
                {isLoadingOlder && (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" strokeWidth={2.5} />
                )}
                {t('chatSheet.loadOlder')}
              </button>
            </div>
          )}
          {/* Loading */}
          {isLoading && (
            <div className="flex items-center justify-center py-16">
              <Loader2 className="w-8 h-8 text-brand-green animate-spin" strokeWidth={2} />
            </div>
          )}

          {/* Error */}
          {error && !isLoading && (
            <div className="flex flex-col items-center justify-center py-12 px-6">
              <div className="w-14 h-14 rounded-full bg-brand-red/10 flex items-center justify-center mb-3">
                <AlertTriangle className="w-7 h-7 text-brand-red" strokeWidth={1.5} />
              </div>
              <p className="text-sm text-gray-400 text-center mb-4">
                {t(errorKey(classifyError(error)))}
              </p>
              <button
                onClick={() => refetch()}
                className="bg-brand-green text-white px-5 py-2 rounded-full text-sm font-bold active:scale-95 transition-transform"
              >
                {t('common.retry')}
              </button>
            </div>
          )}

          {/* Empty */}
          {!isLoading && !error && messages.length === 0 && (
            <div className="flex flex-col items-center justify-center py-20 px-6">
              <div className="w-16 h-16 rounded-full bg-brand-green/10 flex items-center justify-center mb-4">
                <MessageSquare className="w-8 h-8 text-brand-green/50" strokeWidth={1.5} />
              </div>
              <h3 className="text-base font-bold text-brand-black mb-1">
                {t('chatSheet.emptyTitle')}
              </h3>
              <p className="text-sm text-gray-400 text-center max-w-[240px]">
                {t('chatSheet.emptyDescription')}
              </p>
            </div>
          )}

          {/* Populated — grouped messages */}
          {!isLoading && !error && grouped.map((group) => (
            <div key={group.label}>
              {/* Date divider */}
              <div className="flex items-center justify-center py-4">
                <div className="bg-gray-200/60 rounded-full px-3 py-0.5">
                  <span className="text-[10px] font-semibold text-gray-500 uppercase tracking-wider">
                    {group.label}
                  </span>
                </div>
              </div>

              {group.messages.map((msg) => {
                const isMine = msg.user_id === currentUserId;
                // P1-3 media leg (run #275): resolve the photo URL — managed
                // path via chatUrl (null on a foreign path → fallback copy);
                // the optimistic preview uses its own blob: URL, keyed to
                // the client id so it drops when the echo reconciles.
                const isLocal = msg.id.startsWith('local-') || msg.id.startsWith('queued-');
                const photoUrl =
                  isLocal &&
                  localPreview !== null &&
                  localPreview.clientMessageId === msg.client_message_id
                    ? localPreview.url
                    : chatUrl(msg.attachment_path);
                // PR-Agent run-#196 r2 MINOR: localized fallback for unnamed
                // senders (chatSheet.typingPlayer = "Player"/"لاعب") — the
                // avatar initial derives from it too ('P' / 'ل').
                const senderFallback = t('chatSheet.typingPlayer');
                const avatarInitial = (msg.user?.full_name ?? senderFallback).charAt(0).toUpperCase();
                const timeStr = new Date(msg.created_at).toLocaleTimeString(resolveDateLocale(locale === 'ar' ? 'ar' : 'en'), {
                  hour: 'numeric',
                  minute: '2-digit',
                  hour12: true,
                });

                return (
                  <Fragment key={msg.id}>
                    {/* P2-196 (run #132): "new while you were away" divider —
                        rendered once, above the first message that arrived
                        during a socket gap. Tappable to dismiss. */}
                    {missedMarker?.firstId === msg.id && (
                      <button
                        type="button"
                        onClick={dismissMissedMarker}
                        aria-label={t('messages.newWhileAway', {
                          count: formatCount(missedMarker.count, locale),
                        })}
                        className="w-full flex items-center gap-2 px-4 py-2"
                      >
                        {/* P2-367: min-w-0 lets the dividers shrink so the
                            nowrap AR marker can never push this w-full row
                            past the viewport at 360px. */}
                        <span className="flex-1 min-w-0 h-px bg-brand-green/30" aria-hidden="true" />
                        <span className="text-[10px] font-semibold text-brand-green bg-brand-green/10 rounded-full px-3 py-0.5 whitespace-nowrap">
                          {t('messages.newWhileAway', {
                            count: formatCount(missedMarker.count, locale),
                          })}
                        </span>
                        <span className="flex-1 min-w-0 h-px bg-brand-green/30" aria-hidden="true" />
                      </button>
                    )}
                    <div
                    className={`flex items-end gap-2 px-4 py-1.5 ${
                      isMine ? 'flex-row-reverse' : 'flex-row'
                    }`}
                  >
                    {/* Avatar (hidden for own messages) */}
                    {!isMine && (
                      <div className="w-7 h-7 rounded-full bg-brand-green/20 flex items-center justify-center flex-shrink-0 mb-0.5">
                        <span className="text-[10px] font-bold text-brand-green">
                          {avatarInitial}
                        </span>
                      </div>
                    )}

                    {/* Bubble */}
                    <div
                      className={`max-w-[75%] px-3.5 py-2.5 rounded-2xl ${
                        isMine
                          ? 'bg-brand-green text-white rounded-br-md'
                          : 'bg-white shadow-sm border border-gray-100 rounded-bl-md'
                      }`}
                    >
                      {/* Sender name (in group chats, show for others) */}
                      {!isMine && (
                        <p className="text-[10px] font-semibold text-brand-green mb-0.5">
                          {msg.user?.full_name ?? msg.user?.handle ?? senderFallback}
                        </p>
                      )}
                      {/* P1-3 media leg (run #275): photo bubble — the image
                          rides the auth-gated media route with the session
                          cookie (same as the dispute-evidence grid); caption
                          renders only when the sender typed text. */}
                      {photoUrl && (
                        // eslint-disable-next-line @next/next/no-img-element -- auth-gated cross-origin API media path (cookie auth; next/image optimizer cannot send the member cookie — ReportDisputeSheet precedent)
                        <img
                          src={photoUrl}
                          alt={msg.content?.trim() || t('chatSheet.photoAlt')}
                          className="mb-1.5 max-h-64 w-auto max-w-full rounded-xl cursor-zoom-in focus-visible:outline focus-visible:outline-2 focus-visible:outline-brand-green"
                          loading="lazy"
                          decoding="async"
                          onClick={() => {
                            setLightboxClientId(msg.client_message_id ?? null);
                            setLightboxId(msg.id);
                          }}
                          // PR-Agent #411 r1 (a11y): the zoom affordance must
                          // be keyboard-reachable — the img acts as a button
                          // (Enter/Space open the viewer, focus ring above).
                          tabIndex={0}
                          role="button"
                          aria-label={t('chatSheet.photoAlt')}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setLightboxClientId(msg.client_message_id ?? null);
                              setLightboxId(msg.id);
                            }
                          }}
                        />
                      )}
                      <p className={`text-sm leading-relaxed ${isMine ? 'text-white' : 'text-gray-700'}`}>
                        {msg.content}
                      </p>
                    </div>

                    {/* Time + delivery status */}
                    <span className={`flex items-center gap-1 flex-shrink-0 mb-0.5 ${isMine ? 'text-end' : ''}`}>
                      <span className="text-[9px] text-gray-400">{timeStr}</span>
                      {isMine && msg.status === 'sending' && (
                        <Loader2 className="w-3 h-3 animate-spin text-gray-400" strokeWidth={2} />
                      )}
                      {isMine && msg.status === 'queued' && (
                        // P2-172: parked offline — will deliver on reconnect.
                        <span
                          className="flex items-center gap-0.5 text-gray-400"
                          title={t('messages.queuedOffline')}
                          aria-label={t('messages.queuedOffline')}
                        >
                          <Clock className="w-3 h-3" strokeWidth={2} />
                        </span>
                      )}
                      {isMine && msg.status === 'failed' && (
                        <button
                          onClick={() => handleRetry(msg)}
                          className="flex items-center justify-center"
                          aria-label={`${t('messages.failedToSend')} — ${t('messages.tapToRetry')}`}
                          title={t('messages.tapToRetry')}
                        >
                          <AlertCircle className="w-4 h-4 text-brand-red" strokeWidth={2} />
                        </button>
                      )}
                      {!isMine && (
                        // P1-31 parity: report an abusive received lobby message.
                        <button
                          onClick={() => setReportTargetId(msg.id)}
                          className="group -m-2 flex min-h-hit min-w-hit items-center justify-center"
                          aria-label={t('report.chatMessage')}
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
                  </Fragment>
                );
              })}
            </div>
          ))}

          {/* Scroll anchor */}
          <div ref={messagesEndRef} />
        </div>

        {/* P2-99: typing indicator strip (above the input row) */}
        {typingUserIds.size > 0 && (
          <div
            role="status"
            className="px-4 pt-2 pb-1 text-xs text-gray-500 flex-shrink-0 bg-white"
          >
            {typingUserIds.size === 1
              ? t('chatSheet.typingOne', {
                  name: resolveTypingName([...typingUserIds][0]),
                })
              : typingUserIds.size === 2
                ? t('chatSheet.typingTwo', {
                    name1: resolveTypingName([...typingUserIds][0]),
                    name2: resolveTypingName([...typingUserIds][1]),
                  })
                : t('chatSheet.typingMany')}
          </div>
        )}

        {/* P2-111 (run #81): send-failure notice — what happened + what to do
            next, localized from the stable API code. role=status so assistive
            tech announces it without stealing focus. */}
        {chatNoticeKind && (
          <div
            role="status"
            className="px-4 py-2 text-xs bg-brand-red/10 text-brand-red flex-shrink-0"
          >
            {t(errorKey(chatNoticeKind))}
          </div>
        )}

        {/* P1-3 media leg (run #275): photo upload failure — authored copy
            (too large / couldn't send). Transient: picking a new photo or
            typing clears it (input onChange below). */}
        {photoNotice && (
          <div
            role="status"
            className="px-4 py-2 text-xs bg-brand-red/10 text-brand-red flex-shrink-0"
          >
            {photoNotice}
          </div>
        )}

        {/* P2-172: offline notice above the composer — queued sends deliver
            automatically on reconnect (read-only affordance, role=status). */}
        {!isOnline && (
          <div
            role="status"
            className="px-4 py-2 text-xs bg-gray-100 text-gray-600 flex items-center gap-1.5 flex-shrink-0"
          >
            <WifiOff className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2} />
            <span>{t('messages.offlineQueuedBanner')}</span>
          </div>
        )}

        {/* P2-172: queued-send confirmation toast (info, auto-dismisses). */}
        {queuedToast && (
          <div
            role="status"
            className="px-4 py-2 text-xs bg-brand-green/10 text-brand-green flex items-center gap-1.5 flex-shrink-0"
          >
            <Clock className="w-3.5 h-3.5 flex-shrink-0" strokeWidth={2} />
            <span>{t('messages.queuedOffline')}</span>
          </div>
        )}

        {/* Input row */}
        <div className="flex items-center gap-2 px-4 py-3 pb-safe border-t border-gray-100 flex-shrink-0 bg-white">
          {/* P1-3 media leg (run #275): photo picker — opens the device
              gallery/camera chooser. Hidden while the chat is closed-locked;
              the button shows an uploading spinner instead of disabling the
              composer. */}
          {!chatClosedLocked && (
            <>
              <input
                ref={photoInputRef}
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => void handlePhotoPick(e)}
              />
              <button
                type="button"
                onClick={() => photoInputRef.current?.click()}
                disabled={isUploadingPhoto}
                aria-busy={isUploadingPhoto}
                className="w-10 h-10 min-h-hit min-w-hit rounded-full flex items-center justify-center flex-shrink-0 transition-all active:scale-95 bg-gray-100 text-gray-500 disabled:opacity-60"
                aria-label={t(isUploadingPhoto ? 'chatSheet.photoUploading' : 'chatSheet.sendPhoto')}
              >
                {isUploadingPhoto ? (
                  <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                ) : (
                  <ImageIcon className="w-5 h-5" strokeWidth={1.5} />
                )}
              </button>
            </>
          )}
          <div className="flex-1 flex items-center gap-2 bg-gray-50 rounded-full px-4 py-2.5 border border-gray-100 focus-within:border-brand-green focus-within:bg-white transition-colors">
            <MessageSquare className="w-4 h-4 text-gray-400 flex-shrink-0" strokeWidth={1.5} />
            <input
              ref={inputRef}
              type="text"
              value={input}
              disabled={chatClosedLocked}
              onChange={(e) => {
                setInput(e.target.value);
                // P2-111: a new attempt clears a transient failure notice
                // (a chat-closed notice is permanent — see chatClosedLocked).
                setChatNoticeKind((prev) => (prev === 'chatClosed' ? prev : null));
                // P1-3 media leg: typing clears the photo-upload notice too.
                setPhotoNotice(null);
                // P2-99: typing ping — throttled to 1 emit / 3s inside the hook.
                if (e.target.value) emitTyping();
              }}
              onKeyDown={handleKeyDown}
              placeholder={t('chatSheet.sendPlaceholder')}
              maxLength={500}
              className="flex-1 text-sm text-brand-black placeholder:text-gray-400 outline-none bg-transparent"
            />
            {input.length > 0 && (
              <span className="text-[10px] text-gray-400 flex-shrink-0">{input.length}/500</span>
            )}
          </div>
          <button
            onClick={handleSend}
            disabled={!input.trim() || chatClosedLocked}
            className={`w-10 h-10 min-h-hit min-w-hit rounded-full flex items-center justify-center flex-shrink-0 transition-all active:scale-95 ${
              input.trim()
                ? 'bg-brand-green text-white shadow-[0_4px_12px_rgba(37,65,50,0.3)]'
                : 'bg-gray-200 text-gray-400'
            }`}
            aria-label={t('messages.send')}
          >
            <Send className="w-4 h-4" strokeWidth={1.5} />
          </button>
        </div>

        {/* P1-31 parity: report sheet for a received lobby message. */}
        <ReportSheet
          open={reportTargetId !== null}
          onClose={() => setReportTargetId(null)}
          subjectType="message"
          subjectId={reportTargetId ?? ''}
          subjectLabel={t('report.chatMessage')}
          title={t('report.messageSheetTitle')}
        />

        {/* P2-483: full-screen photo viewer. id-based state (not a url
            snapshot) so the image re-resolves from the live message row —
            an optimistic blob preview reconciles to the served URL while
            open without the overlay going stale. */}
        {/* P2-483 residual (run #288): renders whenever the viewer is open —
            a vanished row / failed image shows the unavailable card instead
            of nothing (5-UX-state contract: loading → loaded | unavailable). */}
        {lightboxId !== null && (
          // P2-483: portaled to document.body — the iOS fixed-overlay
          // stacking trap (Portal.tsx docblock) applies double inside the
          // chat sheet variant; enforced by no-unportaled-overlays.test.
          <Portal>
            <div
              // P2-483 residual (run #288): z-[85] — the 80 band is shared with
              // ConsentBanner + install banners; the viewer paints above them.
              className="fixed inset-0 z-[85] bg-black/90 flex items-center justify-center overscroll-contain touch-none p-4"
              onClick={closeLightbox}
              role="dialog"
              aria-modal="true"
              aria-label={t('chatSheet.lightboxAria')}
              // PR-Agent #411 r2 (a11y): the overlay has exactly ONE tabbable
              // element (the close button) — Tab must stay on it instead of
              // leaking into the occluded chat behind the modal.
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
                ref={lightboxCloseRef}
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
    </>
  );
}
