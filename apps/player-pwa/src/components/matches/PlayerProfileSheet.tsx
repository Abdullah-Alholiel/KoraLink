'use client';

import { useState, useEffect } from 'react';
import { useRouter, usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { X, Trophy, Users, UserX, Loader2, AlertTriangle, Flag, UserMinus, MessageCircle } from 'lucide-react';
import { usePublicProfile } from '@/hooks/useUser';
import { useFollow } from '@/hooks/useFollow';
import { useBlockStatus, useBlockActions } from '@/hooks/useBlocks';
import { useStartConversation } from '@/hooks/useConversations';
import FollowButton from '@/components/features/FollowButton';
import { selectUser, useAppStore } from '@/store/useAppStore';
import { captureError, trackEvent } from '@/providers/ObservabilityProvider';
import BottomSheet from '@/components/layout/BottomSheet';
import ReportSheet from '@/components/matches/ReportSheet';
import { avatarUrl } from '@/lib/media-url';
import type { RosterPlayer } from '@/types';

interface PlayerProfileSheetProps {
    player: RosterPlayer | null;
    onClose: () => void;
    /** Host-only: show the roster-removal action for this player (pre-match). */
    showRemove?: boolean;
    removePending?: boolean;
    onRemove?: () => void;
}

export default function PlayerProfileSheet({ player, onClose, showRemove = false, removePending = false, onRemove }: PlayerProfileSheetProps) {
    const t = useTranslations();
    const router = useRouter();
    const pathname = usePathname();
    const locale = (pathname ?? '').split('/')[1] || 'en';
    const { data: profile, isLoading, error } = usePublicProfile(player?.userId ?? '');
    const { followersCount, followingCount } = useFollow(player?.userId ?? '');
    // P1-53 (run #100): block state + actions for this profile.
    const targetUserId = player?.userId ?? '';
    const { data: blockStatus } = useBlockStatus(targetUserId);
    const { block, unblock } = useBlockActions(targetUserId);
    const startConversation = useStartConversation();
    const { isSuccess: startSuccess, data: startData, reset: startReset } = startConversation;
    const showToast = useAppStore((s) => s.showToast);
    const storeUser = useAppStore(selectUser);
    const isSelf = player?.userId === storeUser?.id;
    // t_a473d50a: managed avatar path → full API URL (null → initials fallback).
    const avatarSrc = avatarUrl(player?.avatarUrl ?? null);
    const [showReport, setShowReport] = useState(false);
    const [confirmingRemove, setConfirmingRemove] = useState(false);
    // P1-53: two-tap confirm mirrors the roster-remove pattern (reset effect
    // sits with the existing playerId-keyed reset below).
    const [confirmingBlock, setConfirmingBlock] = useState(false);

    // Navigate to the 1:1 conversation once find-or-create resolves.
    useEffect(() => {
        if (!startSuccess || !startData) return;
        const conversationId = startData.id;
        trackEvent('dm_started', { locale });
        startReset();
        onClose();
        router.replace(`/${locale}/messages/${conversationId}`);
    }, [startSuccess, startData, startReset, router, locale, onClose]);

    const handleStartConversation = () => {
        if (!player) return;
        startConversation.mutate(player.userId, {
            onError: (err) => {
                captureError(err, { scope: 'startConversation', targetUserId: player.userId });
                showToast(t('messages.startFailed'), 'error');
            },
        });
    };

    // Reset the two-step confirm whenever the sheet opens for another player.
    const playerId = player?.userId ?? null;
    useEffect(() => {
        setConfirmingRemove(false);
        setConfirmingBlock(false);
    }, [playerId]);

    if (!player) return null;

    return (
        <BottomSheet open={!!player} onClose={onClose} maxHeightClass="max-h-[80dvh]" panelClassName="bg-brand-bg">
            {/* Pull handle */}
            <div className="flex justify-center pt-3 pb-2 flex-shrink-0">
                <div className="w-10 h-1 rounded-full bg-gray-300" />
            </div>

            {/* Header */}
            <div className="flex items-center justify-between px-5 pb-3 flex-shrink-0">
                <h2 className="text-lg font-bold text-brand-black">{t('matchDetail.playerProfile')}</h2>
                <button onClick={onClose} aria-label={t('common.close')} className="w-8 h-8 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-100">
                    <X className="w-5 h-5 text-gray-500" strokeWidth={2} />
                </button>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto scroll-container min-h-0 px-5 pb-8">
                {/* ── Avatar Card ── */}
                <div className="bg-white rounded-2xl shadow-card p-5 mb-4">
                    <div className="flex flex-col items-center">
                        <div className="w-20 h-20 rounded-full bg-gray-200 flex items-center justify-center overflow-hidden">
                            {avatarSrc ? (
                                // eslint-disable-next-line @next/next/no-img-element
                                <img src={avatarSrc} alt={player.name} className="w-full h-full object-cover" />
                            ) : (
                                <span className="text-2xl font-bold text-gray-400">{player.name.charAt(0).toUpperCase()}</span>
                            )}
                        </div>
                        <h3 className="text-lg font-bold text-brand-black mt-3">{player.name}</h3>
                        {profile?.handle && <p className="text-xs text-gray-400 mt-0.5" dir="ltr">@{profile.handle}</p>}
                    </div>

                    {/* Badges */}
                    <div className="flex items-center justify-center gap-2 mt-4">
                        {player.isHost && (
                            <span className="text-[10px] font-bold text-brand-green bg-brand-green/10 px-3 py-1.5 rounded-full flex items-center gap-1">
                                <Trophy className="w-3 h-3" strokeWidth={2.5} />
                                {t('matchDetail.organizer')}
                            </span>
                        )}
                        {player.team && (
                            <span className={`text-[10px] font-bold px-3 py-1.5 rounded-full flex items-center gap-1 ${player.team === 'Home' ? 'bg-gray-100 text-gray-600' : 'bg-brand-black text-white'}`}>
                                <div className={`w-2 h-2 rounded-full ${player.team === 'Home' ? 'bg-white border border-gray-300' : 'bg-gray-500'}`} />
                                {player.team === 'Home' ? t('matchDetail.teamWhite') : t('matchDetail.teamDark')}
                            </span>
                        )}
                    </div>
                </div>

                {/* ── Loading / Error States ── */}
                {isLoading && (
                    <div className="flex justify-center py-8">
                        <Loader2 className="w-6 h-6 text-gray-300 animate-spin" strokeWidth={2} />
                    </div>
                )}

                {error && (
                    <div className="flex flex-col items-center py-6 bg-white rounded-2xl shadow-card">
                        <AlertTriangle className="w-6 h-6 text-gray-300 mb-2" strokeWidth={1.5} />
                        <p className="text-xs text-gray-400">{t('common.error')}</p>
                    </div>
                )}

                {/* ── Stats Grid ── */}
                {profile && !isLoading && (
                    <div className="grid grid-cols-3 gap-3 mb-3">
                        <div className="bg-white rounded-xl shadow-card p-3 text-center">
                            <Trophy className="w-4 h-4 text-brand-green mx-auto mb-1.5" strokeWidth={2} />
                            <p className="text-base font-extrabold text-brand-black" dir="ltr">{profile.pom_count ?? 0}</p>
                            <p className="text-[10px] text-gray-400 mt-0.5">{t('profile.pomCount')}</p>
                        </div>
                        <div className="bg-white rounded-xl shadow-card p-3 text-center">
                            <Users className="w-4 h-4 text-gray-400 mx-auto mb-1.5" strokeWidth={2} />
                            <p className="text-base font-extrabold text-brand-black" dir="ltr">{profile.games_played ?? 0}</p>
                            <p className="text-[10px] text-gray-400 mt-0.5">{t('profile.gamesPlayed')}</p>
                        </div>
                        {/* P1-39: reputation visibility — no-shows, host-screening signal. */}
                        <div className="bg-white rounded-xl shadow-card p-3 text-center">
                            <UserX className="w-4 h-4 text-gray-400 mx-auto mb-1.5" strokeWidth={2} />
                            <p className="text-base font-extrabold text-brand-black" dir="ltr">{profile.no_show_count ?? 0}</p>
                            <p className="text-[10px] text-gray-400 mt-0.5">{t('profile.noShowCount')}</p>
                        </div>
                    </div>
                )}

                {/* ── Follow (hidden for self) ── */}
                {profile && !isLoading && !isSelf && (
                    <div className="bg-white rounded-xl shadow-card p-4 mb-3 flex items-center justify-between gap-3">
                        <div className="flex items-center gap-4">
                            <span className="text-center">
                                <span className="block text-sm font-extrabold text-brand-black" dir="ltr">{followersCount}</span>
                                <span className="block text-[10px] text-gray-400">{t('follow.followers')}</span>
                            </span>
                            <span className="text-center">
                                <span className="block text-sm font-extrabold text-brand-black" dir="ltr">{followingCount}</span>
                                <span className="block text-[10px] text-gray-400">{t('follow.followingList')}</span>
                            </span>
                        </div>
                        <FollowButton targetUserId={player.userId} size="sm" />
                    </div>
                )}

                {/* ── Message (hidden for self) — opens/creates the 1:1 conversation ── */}
                {!isSelf && (
                    <button
                        data-testid="profile-message-btn"
                        onClick={handleStartConversation}
                        disabled={startConversation.isPending}
                        className="w-full bg-white rounded-xl shadow-card p-4 mb-3 flex items-center justify-center gap-2 text-sm font-semibold text-brand-green disabled:opacity-50"
                    >
                        {startConversation.isPending ? (
                            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                            <MessageCircle className="w-4 h-4" strokeWidth={2} />
                        )}
                        {t('profile.messageUser')}
                    </button>
                )}

                {/* ── Host moderation: remove from roster (pre-match, host only) ── */}
                {showRemove && !isSelf && (
                    <button
                        onClick={() => {
                            if (!confirmingRemove) {
                                setConfirmingRemove(true);
                                return;
                            }
                            setConfirmingRemove(false);
                            onRemove?.();
                        }}
                        disabled={removePending}
                        className={`w-full rounded-xl shadow-card p-4 mb-3 flex items-center justify-center gap-2 text-sm font-semibold transition-colors ${
                            confirmingRemove
                                ? 'bg-brand-red text-white'
                                : 'bg-white text-brand-red'
                        } disabled:opacity-50`}
                    >
                        {removePending ? (
                            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                            <UserMinus className="w-4 h-4" strokeWidth={2} />
                        )}
                        {confirmingRemove ? t('matchDetail.confirmRemove') : t('matchDetail.removeFromMatch')}
                    </button>
                )}

                {/* ── Report (hidden for self) ── */}
                {!isSelf && (
                    <button
                        onClick={() => setShowReport(true)}
                        className="w-full bg-white rounded-xl shadow-card p-4 mb-3 flex items-center justify-center gap-2 text-sm font-semibold text-brand-red"
                    >
                        <Flag className="w-4 h-4" strokeWidth={2} />
                        {t('report.reportUser')}
                    </button>
                )}

                {/* ── P1-53: block / unblock (hidden for self; two-tap confirm on block) ── */}
                {!isSelf && targetUserId && (
                    <button
                        onClick={() => {
                            if (blockStatus?.blocked) {
                                unblock.mutate(undefined, {
                                    onSuccess: () => showToast(t('blocks.unblockSuccess'), 'success'),
                                    onError: () => showToast(t('errors.unblockFailed'), 'error'),
                                });
                                return;
                            }
                            if (!confirmingBlock) {
                                setConfirmingBlock(true);
                                return;
                            }
                            setConfirmingBlock(false);
                            block.mutate(undefined, {
                                onSuccess: () => showToast(t('blocks.blockSuccess'), 'success'),
                                onError: () => showToast(t('errors.blockFailed'), 'error'),
                            });
                        }}
                        disabled={block.isPending || unblock.isPending}
                        className={`w-full rounded-xl shadow-card p-4 mb-3 flex items-center justify-center gap-2 text-sm font-semibold transition-colors ${
                            confirmingBlock
                                ? 'bg-brand-red text-white'
                                : 'bg-white text-gray-500'
                        } disabled:opacity-50`}
                    >
                        {block.isPending || unblock.isPending ? (
                            <Loader2 className="w-4 h-4 animate-spin" strokeWidth={2} />
                        ) : (
                            <UserX className="w-4 h-4" strokeWidth={2} />
                        )}
                        {blockStatus?.blocked
                            ? t('profile.unblockUser')
                            : confirmingBlock
                              ? t('profile.confirmBlock')
                              : t('profile.blockUser')}
                    </button>
                )}
            </div>

            <ReportSheet
                open={showReport}
                onClose={() => setShowReport(false)}
                subjectType="user"
                subjectId={player.userId}
                subjectLabel={player.name}
            />
        </BottomSheet>
    );
}
