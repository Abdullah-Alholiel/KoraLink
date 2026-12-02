'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import {
    CalendarX2,
    CheckCircle2,
    Clock,
    ImagePlus,
    Loader2,
    MessageSquareWarning,
    ReceiptText,
    TriangleAlert,
    UserX,
    X,
} from 'lucide-react';
import BottomSheet from '@/components/layout/BottomSheet';
import { classifyError, errorKey } from '@/lib/error-classify';
import { disputeUrl } from '@/lib/media-url';
import type { FetchError } from '@/lib/fetcher';
import {
    MAX_DISPUTE_ATTACHMENTS,
    MAX_DISPUTE_ATTACHMENT_BYTES,
    useDisputeUploadState,
    useDeleteDisputeUpload,
    type DisputeType,
} from '@/hooks/useDisputes';

interface Attachment {
    id: string;
    file: File;
    /** Object URL for the preview thumbnail ('' where the API is unavailable). */
    url: string;
}

let attachmentSeq = 0;
function toAttachment(file: File): Attachment {
    attachmentSeq += 1;
    const url =
        typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
            ? URL.createObjectURL(file)
            : '';
    return { id: `att-${attachmentSeq}`, file, url };
}
function revoke(att: Attachment) {
    if (att.url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
        URL.revokeObjectURL(att.url);
    }
}

interface ReportDisputeSheetProps {
    isOpen: boolean;
    onClose: () => void;
    matchTitle: string;
    /** The user's currently-open dispute (drives the under-review state), if any. */
    openDispute: { id: string; type: string; status: string } | null;
    isPending: boolean;
    error?: FetchError | Error | null;
    /** P2-263 (run #168): real network state from the parent — an offline tap
     * must show offline copy, never a raw network error after the fact. */
    isOffline?: boolean;
    /** Run #244: `files` = picked evidence images ([] = the pre-attachment request, unchanged). */
    onSubmit: (type: DisputeType, reason: string, files: File[]) => void;
}

const CATEGORIES: Array<{
    type: DisputeType;
    icon: typeof UserX;
    iconCls: string;
}> = [
    { type: 'no_show', icon: UserX, iconCls: 'text-red-500 bg-red-50' },
    { type: 'double_booking', icon: CalendarX2, iconCls: 'text-amber-500 bg-amber-50' },
    { type: 'pitch_condition', icon: TriangleAlert, iconCls: 'text-orange-500 bg-orange-50' },
    { type: 'unrecognized_charge', icon: ReceiptText, iconCls: 'text-purple-500 bg-purple-50' },
    { type: 'other', icon: MessageSquareWarning, iconCls: 'text-gray-500 bg-gray-100' },
];

const STATUS_STYLES: Record<string, { icon: typeof Clock; iconCls: string; key: string }> = {
    opened: { icon: Clock, iconCls: 'text-amber-500 bg-amber-50', key: 'statusOpened' },
    under_review: { icon: Clock, iconCls: 'text-blue-500 bg-blue-50', key: 'statusUnderReview' },
    resolved: { icon: CheckCircle2, iconCls: 'text-brand-green bg-brand-green/10', key: 'statusResolved' },
    rejected: { icon: X, iconCls: 'text-gray-500 bg-gray-100', key: 'statusRejected' },
};

/**
 * Player dispute origination sheet (P1-69) — any roster member can file a
 * dispute on this match in one of the five shared categories. Mirrors
 * AppealSheet's structure (same endpoint; the sheet adds category choice).
 * A currently-open dispute renders as an under-review card instead of the form.
 */
/**
 * P2-432 (run #248) — stored-upload manager for the reporter's own dispute.
 * Rendered at sheet level ONLY while a 409 DISPUTE_UPLOAD_CAP error is shown:
 * lists what counts against the ceiling (thumbnails via the auth-gated serve
 * route, same pattern as the admin evidence grid), marks attached evidence
 * immutable, offers Remove on unattached objects, Refresh after a removal.
 */
function StorageManager({ disputeId }: { disputeId: string | null }) {
    const t = useTranslations('dispute');
    const uploadState = useDisputeUploadState(disputeId, disputeId !== null);
    const removeUpload = useDeleteDisputeUpload(disputeId);

    return (
        <div className="px-5 mt-2" data-testid="dispute-storage-state">
            <div className="rounded-xl border border-gray-200 bg-gray-50 px-3 py-2">
                <p className="text-xs font-bold text-gray-600 uppercase tracking-widest">
                    {t('storageTitle')}
                </p>
                {uploadState.isLoading && (
                    <p className="text-xs text-gray-400 mt-1 flex items-center gap-1">
                        <Loader2 className="h-3 w-3 animate-spin" aria-hidden="true" />
                        {t('storageLoading')}
                    </p>
                )}
                {uploadState.isError && !uploadState.isLoading && (
                    <p className="text-xs text-gray-400 mt-1">{t('storageError')}</p>
                )}
                {uploadState.data && (
                    <>
                        {uploadState.data.terminal && (
                            <p className="text-xs text-gray-500 mt-1">{t('storageTerminal')}</p>
                        )}
                        <ul className="mt-2 space-y-2">
                            {uploadState.data.uploads.map((u) => {
                                const attached = uploadState.data!.attachedPaths.includes(u.path);
                                const thumb = disputeUrl(u.path);
                                return (
                                    <li key={u.uploadId} className="flex items-center gap-2">
                                        {thumb ? (
                                            // eslint-disable-next-line @next/next/no-img-element -- auth-gated cross-origin API media path (cookie auth, admin-evidence precedent)
                                            <img src={thumb} alt="" className="h-11 w-11 rounded-lg object-cover bg-gray-100 border border-gray-200" />
                                        ) : (
                                            <span className="h-11 w-11 rounded-lg bg-gray-100 border border-gray-200 flex items-center justify-center" aria-hidden="true">
                                                <ImagePlus className="h-4 w-4 text-gray-300" />
                                            </span>
                                        )}
                                        <span className="text-xs text-gray-400 truncate flex-1">
                                            {attached ? t('storageAttached') : t('storageUnattached')}
                                        </span>
                                        {!attached && !uploadState.data!.terminal && (
                                            <button
                                                type="button"
                                                onClick={() => removeUpload.mutate(u.uploadId)}
                                                disabled={removeUpload.isPending}
                                                className="min-h-[44px] px-3 rounded-xl text-xs font-bold text-brand-red bg-white border border-gray-200 disabled:opacity-50"
                                                aria-label={t('storageRemove')}
                                            >
                                                {removeUpload.isPending ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : t('storageRemove')}
                                            </button>
                                        )}
                                    </li>
                                );
                            })}
                        </ul>
                        {removeUpload.isError && (
                            <p className="text-xs text-brand-red mt-1" role="alert">{t('storageRemoveFailed')}</p>
                        )}
                        <button
                            type="button"
                            onClick={() => uploadState.refetch()}
                            disabled={uploadState.isFetching}
                            className="min-h-[44px] mt-2 w-full rounded-xl text-xs font-bold text-gray-600 bg-white border border-gray-200 disabled:opacity-50"
                        >
                            {t('storageRefresh')}
                        </button>
                    </>
                )}
            </div>
        </div>
    );
}

export default function ReportDisputeSheet({
    isOpen,
    onClose,
    matchTitle,
    openDispute,
    isPending,
    error,
    isOffline = false,
    onSubmit,
}: ReportDisputeSheetProps) {
    const t = useTranslations('dispute');
    // a11y (run #80, P2-101): localized close label.
    const tCommon = useTranslations('common');
    // Root-scope translator for classified error keys (ERROR_KEYS carries
    // full paths like "errors.network"; a scoped t would resolve them under
    // dispute.* — PR-Agent r1 caught exactly that bug in the first draft).
    const tRoot = useTranslations();
    const [type, setType] = useState<DisputeType | null>(null);
    const [reason, setReason] = useState('');
    // Run #244: optional evidence images (uploaded on submit, after the
    // dispute row exists — see useOpenDispute).
    const [attachments, setAttachments] = useState<Attachment[]>([]);
    const [tooLarge, setTooLarge] = useState(false);
    /** PR-Agent r2 (run #244): >3 files picked — visible drop notice. */
    const [tooMany, setTooMany] = useState(false);
    // P2-432 (run #248): stored-upload manager surfaces ONLY on a 409
    // DISPUTE_UPLOAD_CAP error — the storage LIST never runs on a healthy flow.
    const isCapError =
        !!error &&
        (error as FetchError).code === 'DISPUTE_UPLOAD_CAP' &&
        (error as FetchError).status === 409;
    const fileInputRef = useRef<HTMLInputElement>(null);
    const attachmentsRef = useRef<Attachment[]>([]);
    attachmentsRef.current = attachments;
    // Free preview object URLs when the sheet unmounts.
    useEffect(() => () => attachmentsRef.current.forEach(revoke), []);
    // PR-Agent r1 (run #244): the sheet stays MOUNTED when closed (the early
    // return only skips rendering, hooks keep running) — stale picks survived
    // a close/reopen and the next submit silently re-uploaded old files into
    // the NEW dispute. Reset + revoke everything on close. (r4 note: the
    // reset deliberately lives on isOpen, NOT on submit — the parent closes
    // the sheet only on mutation SUCCESS, so a failed submit keeps the
    // user's picks visible for retry.)
    useEffect(() => {
        if (!isOpen) {
            attachmentsRef.current.forEach((a) => revoke(a));
            setAttachments([]);
            setTooLarge(false);
            setTooMany(false);
            if (fileInputRef.current) fileInputRef.current.value = '';
        }
    }, [isOpen]);

    if (!isOpen) return null;

    const openStatus = openDispute
        ? STATUS_STYLES[openDispute.status] ?? STATUS_STYLES.opened
        : null;

    const onPick = (list: FileList | null) => {
        const picked = list ? Array.from(list) : [];
        if (fileInputRef.current) fileInputRef.current.value = '';
        if (!picked.length) return;
        const oversized = picked.some((f) => f.size > MAX_DISPUTE_ATTACHMENT_BYTES);
        setTooLarge(oversized);
        // PR-Agent r2 (run #244): a multi-select past the remaining slots must
        // TELL the user files were dropped — silent discarding lets a money
        // dispute submit believing all evidence is attached.
        const remaining = Math.max(0, MAX_DISPUTE_ATTACHMENTS - attachments.length);
        const droppedByCap = picked.filter((f) => f.size <= MAX_DISPUTE_ATTACHMENT_BYTES).length - Math.min(
            remaining,
            picked.filter((f) => f.size <= MAX_DISPUTE_ATTACHMENT_BYTES).length,
        );
        setTooMany(droppedByCap > 0);
        const accepted = picked
            .filter((f) => f.size <= MAX_DISPUTE_ATTACHMENT_BYTES)
            .slice(0, remaining)
            .map(toAttachment);
        if (accepted.length) setAttachments((prev) => [...prev, ...accepted]);
    };

    const removeAttachment = (id: string) => {
        setAttachments((prev) => {
            const gone = prev.find((a) => a.id === id);
            if (gone) revoke(gone);
            return prev.filter((a) => a.id !== id);
        });
        setTooLarge(false);
        setTooMany(false);
    };

    const submit = () => {
        if (!type) return;
        onSubmit(type, reason.trim(), attachments.map((a) => a.file));
    };

    return (
        <BottomSheet open={isOpen} onClose={onClose} widthClass="max-w-xl">
            <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
                <div className="w-10 h-1 rounded-full bg-gray-300" />
            </div>

            <div className="flex items-center justify-between px-5 pb-2 flex-shrink-0">
                <div className="w-11" />
                <h2 className="text-lg font-bold text-brand-black">{t('title')}</h2>
                <button onClick={onClose} className="w-8 h-8 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-100" aria-label={tCommon('close')}>
                    <X className="w-5 h-5 text-gray-500" strokeWidth={2} />
                </button>
            </div>

            <div className="flex-1 overflow-y-auto scroll-container min-h-0 px-5 pb-4">
                <div className="flex flex-col items-center">
                    <div className="w-14 h-14 rounded-full bg-brand-green/10 flex items-center justify-center mb-3">
                        <MessageSquareWarning className="w-7 h-7 text-brand-green" strokeWidth={1.5} />
                    </div>
                    <p className="text-sm font-semibold text-brand-black text-center">{matchTitle}</p>
                    <p className="text-xs text-gray-500 text-center mt-1 leading-relaxed">{t('subtitle')}</p>
                </div>

                {openStatus ? (
                    <div className="mt-5 rounded-2xl border border-blue-100 bg-blue-50/60 p-4 flex items-start gap-3" role="status">
                        <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${openStatus.iconCls}`}>
                            <openStatus.icon className="w-4 h-4" strokeWidth={2} />
                        </div>
                        <div>
                            <p className="text-sm font-bold text-brand-black">{t(openStatus.key)}</p>
                            <p className="text-xs text-gray-500 mt-0.5">
                                {t('statusCategory')} · {t(`cat_${openDispute?.type ?? 'other'}`)}
                            </p>
                        </div>
                    </div>
                ) : (
                    <>
                        <div className="mt-5 space-y-2" role="radiogroup" aria-label={t('categoryLabel')}>
                            {CATEGORIES.map((cat) => {
                                const Icon = cat.icon;
                                const selected = type === cat.type;
                                return (
                                    <button
                                        key={cat.type}
                                        type="button"
                                        role="radio"
                                        aria-checked={selected}
                                        onClick={() => setType(cat.type)}
                                        className={`w-full flex items-center gap-3 rounded-2xl border p-3 text-start transition-all ${
                                            selected
                                                ? 'border-brand-green bg-brand-green/5'
                                                : 'border-gray-100 bg-white shadow-card'
                                        }`}
                                    >
                                        <div className={`w-9 h-9 rounded-full flex items-center justify-center flex-shrink-0 ${cat.iconCls}`}>
                                            <Icon className="w-4 h-4" strokeWidth={2} />
                                        </div>
                                        <span className="text-sm font-semibold text-brand-black flex-1">
                                            {t(`cat_${cat.type}`)}
                                        </span>
                                        {selected && (
                                            <CheckCircle2 className="w-5 h-5 text-brand-green flex-shrink-0" strokeWidth={2} />
                                        )}
                                    </button>
                                );
                            })}
                        </div>

                        {type === 'no_show' && (
                            <p className="text-xs text-gray-500 mt-2 bg-gray-50 rounded-xl px-3 py-2">{t('catNoShowHint')}</p>
                        )}

                        <div className="mt-4">
                            <label className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-2 block">
                                {t('reasonLabel')}
                            </label>
                            <div className="bg-gray-50 rounded-2xl border border-gray-100 focus-within:border-brand-green transition-colors px-4 py-3">
                                <textarea
                                    value={reason}
                                    onChange={(e) => setReason(e.target.value)}
                                    rows={3}
                                    maxLength={1000}
                                    placeholder={t('reasonPlaceholder')}
                                    className="w-full text-sm text-brand-black placeholder:text-gray-300 outline-none bg-transparent resize-none"
                                />
                            </div>
                            <div className="flex justify-end mt-1">
                                <span className="text-[10px] text-gray-300" dir="ltr">{reason.length}/1000</span>
                            </div>
                        </div>

                        {/* Run #244: optional evidence attachments (≤3 images, 3 MB each). */}
                        <div className="mt-3" data-testid="dispute-attach">
                            <span className="text-xs font-bold text-gray-500 uppercase tracking-widest mb-1 block">
                                {t('attach')}
                            </span>
                            <p className="text-xs text-gray-400 mb-2">{t('attachHint')}</p>
                            <div className="flex flex-wrap gap-2">
                                {attachments.map((att) => (
                                    <div key={att.id} className="relative w-16 h-16 rounded-xl overflow-hidden bg-gray-100 border border-gray-100">
                                        {att.url ? (
                                            // eslint-disable-next-line @next/next/no-img-element -- local object-URL preview, not a remote asset
                                            <img src={att.url} alt={att.file.name} className="w-full h-full object-cover" />
                                        ) : null}
                                        <button
                                            type="button"
                                            onClick={() => removeAttachment(att.id)}
                                            disabled={isPending}
                                            aria-label={t('removeAttachment')}
                                            className="absolute top-0.5 end-0.5 w-6 h-6 rounded-full bg-black/60 text-white flex items-center justify-center disabled:opacity-50"
                                        >
                                            <X className="w-3.5 h-3.5" strokeWidth={2.5} />
                                        </button>
                                    </div>
                                ))}
                                {attachments.length < MAX_DISPUTE_ATTACHMENTS && (
                                    <label className={`w-16 h-16 rounded-xl border border-dashed border-gray-300 flex items-center justify-center text-gray-400 ${isPending ? 'opacity-50' : 'cursor-pointer hover:border-brand-green hover:text-brand-green'}`}>
                                        <ImagePlus className="w-5 h-5" strokeWidth={1.75} aria-hidden="true" />
                                        <span className="sr-only">{t('attach')}</span>
                                        <input
                                            ref={fileInputRef}
                                            type="file"
                                            accept="image/jpeg,image/png,image/webp"
                                            multiple
                                            disabled={isPending}
                                            className="sr-only"
                                            data-testid="dispute-attach-input"
                                            onChange={(e) => onPick(e.target.files)}
                                        />
                                    </label>
                                )}
                            </div>
                            {tooLarge && (
                                <p className="text-xs text-brand-red mt-2 bg-brand-red/5 rounded-xl px-3 py-2" role="alert">
                                    {t('tooLarge')}
                                </p>
                            )}
                            {tooMany && (
                                <p className="text-xs text-amber-600 mt-2 bg-amber-50 rounded-xl px-3 py-2" role="alert">
                                    {t('tooMany')}
                                </p>
                            )}
                        </div>

                        {error && (() => {
                            const kind = classifyError(error);
                            // Dispute-refined copy for the two classes this
                            // flow actually produces (400 not-marked /
                            // 403 non-roster) — resolved via the SCOPED t;
                            // other kinds use the shared errors.* copy
                            // verbatim via the ROOT t (error-message standard).
                            const text =
                                kind === 'validation'
                                    ? t('errorValidation')
                                    : kind === 'forbidden'
                                      ? t('errorForbidden')
                                      : tRoot(errorKey(kind));
                            return (
                                <p className="text-xs text-brand-red mt-2 bg-brand-red/5 rounded-xl px-3 py-2" role="alert">
                                    {text}
                                </p>
                            );
                        })()}
                    </>
                )}

            {/* P2-432 (run #248): stored-upload manager — surfaces ONLY on a
                409 DISPUTE_UPLOAD_CAP error, at SHEET level (a cap 409 always
                happens AFTER the dispute row exists, so the openStatus branch
                would otherwise hide it — pinned by ReportDisputeSheet.storage.test.tsx). */}
            {isCapError && <StorageManager disputeId={openDispute?.id ?? null} />}
            </div>

            {!openStatus && (
                <div className="px-5 pb-8 pt-1 flex-shrink-0">
                    {/* P2-263 (run #168): offline guard — block the submit and
                        say why BEFORE the tap fails (5-UX-state standard; same
                        class as the wallet offline surface). */}
                    {isOffline && (
                        <p className="text-xs text-gray-500 mb-2 bg-gray-50 rounded-xl px-3 py-2" role="status">
                            {t('offlineNote')}
                        </p>
                    )}
                    <button
                        onClick={submit}
                        disabled={isPending || !type || isOffline}
                        className="w-full py-4 rounded-2xl bg-brand-green text-white text-sm font-bold flex items-center justify-center gap-2 disabled:opacity-50 active:scale-[0.98] transition-transform shadow-[0_4px_20px_rgba(37,65,50,0.3)]"
                    >
                        {isPending && <Loader2 className="w-4 h-4 animate-spin" />}
                        {isPending && attachments.length > 0 ? t('uploading') : t('submit')}
                    </button>
                </div>
            )}
        </BottomSheet>
    );
}
