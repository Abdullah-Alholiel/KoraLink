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
            for (const file of files.slice(0, MAX_DISPUTE_ATTACHMENTS)) {
                const fd = new FormData();
                fd.append('file', file);
                const res = await fetcher<{ path: string; bytes: number }>(
                    `/media/disputes?disputeId=${encodeURIComponent(dispute.id)}`,
                    { method: 'POST', body: fd },
                );
                paths.push(res.path);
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
}

/** Public, non-sensitive platform policy (refund policy etc.). */
export function usePublicSettings() {
    return useQuery<PublicSettings, FetchError>({
        queryKey: ['settings', 'public'],
        queryFn: () => fetcher<PublicSettings>('/settings/public'),
        staleTime: 10 * 60_000,
    });
}
