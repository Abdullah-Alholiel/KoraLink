'use client';

import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { fetcher, FetchError } from '@/lib/fetcher';
import { trackEvent, captureError } from '@/providers/ObservabilityProvider';

// ─── Disputes (no-show appeal + player-originated tickets, P1-69) ─────────

/** The five dispute categories (DisputeType enum, schema.ts:142). */
export type DisputeType = 'no_show' | 'double_booking' | 'pitch_condition' | 'unrecognized_charge' | 'other';

/** Run #244: mirrors the API caps (storage.service.ts MAX_DISPUTE_ATTACHMENTS / MAX_DISPUTE_BYTES). */
export const MAX_DISPUTE_ATTACHMENTS = 3;
export const MAX_DISPUTE_ATTACHMENT_BYTES = 3 * 1024 * 1024;

export interface OpenDisputeVariables {
    type: DisputeType;
    reason?: string;
    /** Evidence images; [] (default) keeps the request identical to the pre-attachment flow. */
    files?: File[];
}

export interface MyDispute {
    id: string;
    type: string;
    status: 'opened' | 'under_review' | 'resolved' | 'rejected';
    decision: string | null;
    /** True once the player attached their appeal to the auto-opened dispute. */
    has_appealed: boolean;
    /** Run #244: number of evidence entries on the dispute (additive; older API builds omit it). */
    evidence_count?: number;
    created_at: string;
    updated_at: string;
}

/** Current user's dispute on a match (null when none exists). */
export function useMyDispute(matchId: string, enabled = true) {
    return useQuery<MyDispute | null, FetchError>({
        queryKey: ['dispute', matchId],
        queryFn: () => fetcher<MyDispute | null>(`/matches/${matchId}/my-dispute`),
        enabled: !!matchId && enabled,
        staleTime: 30_000,
    });
}

/** One row of the cross-match mine-list (P2-195 residual, run #172). */
export interface MyDisputeListRow extends MyDispute {
    /** Null when the underlying match was deleted (LEFT JOIN miss). */
    match_title: string | null;
    match_scheduled_at: string | null;
}

/**
 * All disputes the current user filed, across every match (GET /matches/my-disputes,
 * newest first, 50-row cap) — the player dispute-tracking surface on the Reports page.
 */
export function useMyDisputes() {
    const query = useQuery<MyDisputeListRow[], FetchError>({
        queryKey: ['disputes', 'mine'],
        queryFn: () => fetcher<MyDisputeListRow[]>('/matches/my-disputes'),
        staleTime: 30_000,
    });
    return {
        disputes: query.data ?? [],
        isLoading: query.isLoading,
        error: query.error,
        refetch: query.refetch,
    };
}

/** Open a no-show appeal (POST /matches/:id/dispute). */
export function useAppeal(matchId: string) {
    const queryClient = useQueryClient();

    return useMutation<MyDispute, FetchError, { reason?: string }>({
        mutationFn: async ({ reason }) =>
            fetcher<MyDispute>(`/matches/${matchId}/dispute`, {
                method: 'POST',
                body: JSON.stringify({ type: 'no_show', ...(reason ? { reason } : {}) }),
            }),
        onSuccess: () => {
            queryClient.invalidateQueries({ queryKey: ['dispute', matchId] });
            trackEvent('no_show_appeal_submitted', { match_id: matchId });
        },
        onError: (err) => captureError(err, { scope: 'appeal' }),
    });
}

/**
 * Open a dispute in ANY category (P1-69 player origination) — same endpoint
 * as useAppeal; the sheet supplies the category. The API only requires an
 * actual no-show mark for type=no_show; the other four categories are open
 * to any roster member.
 */
export function useOpenDispute(matchId: string) {
    const queryClient = useQueryClient();

    return useMutation<MyDispute, FetchError, OpenDisputeVariables>({
        mutationFn: async ({ type, reason, files = [] }) => {
            // Step 1 — the EXISTING dispute call, byte-identical body when no
            // files are attached (the dispute row may not exist yet, so its id
            // is only known from this response).
            const dispute = await fetcher<MyDispute>(`/matches/${matchId}/dispute`, {
                method: 'POST',
                body: JSON.stringify({ type, ...(reason ? { reason } : {}) }),
            });
            if (files.length === 0) return dispute;

            // Step 2 — upload each evidence image against the dispute id.
            const paths: string[] = [];
            try {
                for (const file of files.slice(0, MAX_DISPUTE_ATTACHMENTS)) {
                    const fd = new FormData();
                    fd.append('file', file);
                    const res = await fetcher<{ path: string; bytes: number }>(
                        `/media/disputes?disputeId=${encodeURIComponent(dispute.id)}`,
                        { method: 'POST', body: fd },
                    );
                    paths.push(res.path);
                }
            } catch (err) {
                // P2-432 (run #248): a mid-loop failure must not leave
                // already-stored objects counting against the dispute's
                // 12-object ceiling. Best-effort reporter-scoped DELETE of
                // every object uploaded in THIS attempt (attached evidence is
                // unaffected — nothing was attached yet; the reaper stays the
                // terminal-dispute owner).
                // PR-Agent r1 (run #248): the deletes are AWAITED, not
                // fire-and-forget — a fire-and-forget DELETE could land after
                // an identical-content retry re-uploaded the same sha256 key
                // AND attached it (server guard only sees post-attach state),
                // silently blanking the admin's evidence. Awaiting keeps the
                // sheet in isPending until the rollbacks finish, so a retry
                // can never race them.
                await Promise.allSettled(
                    paths.flatMap((p) => {
                        const m = /^\/media\/disputes\/([^/]+)\/([0-9a-f]{64})\./.exec(p);
                        return m
                            ? [fetcher(`/media/disputes/${m[1]}/uploads/${m[2]}`, { method: 'DELETE' })]
                            : [];
                    }),
                );
                throw err;
            }

            // Step 3 — reference the stored paths on the dispute (server
            // appends ONE {action:'attach', paths} evidence entry atomically).
            const withEvidence = await fetcher<MyDispute>(`/matches/${matchId}/dispute`, {
                method: 'POST',
                body: JSON.stringify({ type, evidencePaths: paths }),
            });
            trackEvent('dispute_evidence_attached', { match_id: matchId, count: paths.length });
            return withEvidence;
        },
        onSuccess: () => {
            trackEvent('dispute_opened', { match_id: matchId });
        },
        // Invalidate on BOTH outcomes: an upload failure after step 1 still
        // leaves a real open dispute the banner must reflect.
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ['dispute', matchId] });
        },
        onError: (err) => captureError(err, { scope: 'dispute' }),
    });
}

// ─── Public platform settings ─────────────────────────

export interface PublicSettings {
    refund_policy: string;
    /** P2-441: live per-joiner platform margin (SAR) — same setting the
     *  server pricing path reads. Present since run #255. */
    platform_margin_sar?: number;
}

/** Public, non-sensitive platform policy (refund policy etc.). */
export function usePublicSettings() {
    return useQuery<PublicSettings, FetchError>({
        queryKey: ['settings', 'public'],
        queryFn: () => fetcher<PublicSettings>('/settings/public'),
        staleTime: 10 * 60_000,
    });
}

// ─── Dispute stored-upload state (P2-432, run #248) ─────────────────

/** One stored object under a dispute's S3 prefix (GET /media/disputes/:id/uploads). */
export interface DisputeStoredUpload {
    uploadId: string;
    path: string;
    lastModifiedIso: string | null;
}

/** Response shape of GET /media/disputes/:disputeId/uploads (media.controller.ts). */
export interface DisputeUploadState {
    disputeId: string;
    terminal: boolean;
    attachedPaths: string[];
    uploads: DisputeStoredUpload[];
}

/**
 * P2-432 (run #248): the reporter's stored-upload state for one dispute —
 * what counts against the 12-object ceiling, and which of those are still
 * removable (unattached, pre-terminal). Enabled only while the sheet shows a
 * cap error, so the storage LIST never runs on a healthy flow.
 */
export function useDisputeUploadState(disputeId: string | null, enabled: boolean) {
    return useQuery<DisputeUploadState, FetchError>({
        queryKey: ['dispute-uploads', disputeId],
        queryFn: () => fetcher<DisputeUploadState>(`/media/disputes/${disputeId}/uploads`),
        enabled: enabled && !!disputeId,
        staleTime: 0,
    });
}

/** Reporter-scoped removal of ONE unattached stored upload (DELETE .../uploads/:uploadId). */
export function useDeleteDisputeUpload(disputeId: string | null) {
    const queryClient = useQueryClient();
    return useMutation<{ removed: true }, FetchError, string>({
        mutationFn: (uploadId) =>
            fetcher<{ removed: true }>(`/media/disputes/${disputeId}/uploads/${uploadId}`, {
                method: 'DELETE',
            }),
        onSettled: () => {
            queryClient.invalidateQueries({ queryKey: ['dispute-uploads', disputeId] });
        },
    });
}
