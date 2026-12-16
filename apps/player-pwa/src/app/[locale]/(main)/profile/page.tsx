'use client';

import { useState, useEffect } from 'react';
import { usePathname, useRouter } from 'next/navigation';
import { useTranslations, useLocale } from 'next-intl';
import {
    User,
    Wallet,
    Trophy,
    LogOut,
    Globe,
    Headphones,
    Shield,
    FileText,
    BookOpen,
    Bell,
    BellOff,
    MessageCircle,
    Tag,
    Moon,
    Flag,
    Download,
    AlertTriangle,
    Pencil,
    Gamepad2,
    BellRing,
    Settings,
    Heart,
} from 'lucide-react';
import { selectUser, selectIsAuth, useAppStore } from '@/store/useAppStore';
import { useUserStats, useUserProfile, useUpdatePushPreferences, useSoftDeleteAccount, useExportMyData, type PushPreferences, type PushPreferencesInput } from '@/hooks/useUser';
import { useWalletBalance } from '@/hooks/useWallet';
import {
    usePushNotifications,
    type PushSubscribeOutcome,
} from '@/hooks/usePushNotifications';
import { clearAuthToken } from '@/lib/fetcher';
import { serverLogout } from '@/lib/sign-out';
import { getLastRuntimeCachePurge } from '@/lib/sw-cache-hygiene';
import { classifyError, errorKey } from '@/lib/error-classify';
import { formatCount, formatMoney } from '@/lib/format';
import LanguageToggle from '@/components/common/LanguageToggle';
import { downloadJsonAsFile } from '@/lib/download';
import SignOutConfirmSheet from '@/components/profile/SignOutConfirmSheet';
import DeleteAccountSheet from '@/components/profile/DeleteAccountSheet';
import RestoreAccountBanner from '@/components/profile/RestoreAccountBanner';
import EmailSection from '@/components/profile/EmailSection';
import FlatSectionLabel from '@/components/profile/FlatSectionLabel';
import AppBar from '@/components/layout/AppBar';
import OfflineBanner from '@/components/layout/OfflineBanner';
import AvatarUpload from '@/components/profile/AvatarUpload';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
// P2-133 (run #104): MenuItem extracted to a shared component so the Settings
// hub reuses the exact same row (Reviewer A: extract, don't extend the 775-line
// profile page). Exact move — props/classes/render identical to the old inline
// definition (profile/page.tsx:51-101).
import MenuItem from '@/components/profile/MenuItem';

/** Uppercase micro-label that opens each flat section — shared component. */

export default function ProfilePage() {
    const pathname = usePathname();
    const router = useRouter();
    const t = useTranslations();
    const locale = (pathname ?? '').split('/')[1] || 'en';
    // P2-63 (run #51): offline signal on the profile surface too (was one of
    // the last banner-less pages — Reviewer B run #51).
    const isOnline = useOnlineStatus();

    // Guard against hydration mismatch — browser-only APIs (Push) differ
    // between server and client, causing DOM tree divergence.
    const [mounted, setMounted] = useState(false);
    useEffect(() => { setMounted(true); }, []);

    // RUN-#84 (Reviewer A hydration minor): seed the scheduled-purge date
    // post-mount — a render-path `new Date()` diverges server/client across a
    // day boundary (same class as the run-#40/#49/#50 useNow() fixes).
    useEffect(() => {
        const d = new Date();
        d.setDate(d.getDate() + 30);
        setPurgeDate(d.toISOString());
    }, []);

    // P0.5 (run #28): show a one-line hint when the user taps "subscribe"
    // but the PWA isn't installed (iOS contract — push only works in
    // installed mode). Cleared when the next attempt is made.
    // P2-91 (run #69): WHY the last subscribe attempt failed — the hint line
    // under the toggle renders per-reason recovery copy (install vs browser
    // settings vs transient error toast).
    const [subscribeHint, setSubscribeHint] = useState<
        PushSubscribeOutcome | null
    >(null);

    // P0-6 (run #29): PDPL sheet state. Both sheets sit idle until the
    // user taps the corresponding MenuItem. signOutPending and
    // deletePending are tracked separately so the buttons' spinners
    // show only for the in-flight action.
    const [signOutSheetOpen, setSignOutSheetOpen] = useState(false);
    const [signOutPending, setSignOutPending] = useState(false);
    const [deleteSheetOpen, setDeleteSheetOpen] = useState(false);
    const [deleteError, setDeleteError] = useState<string | null>(null);
    // Scheduled-purge date (now + 30d) — null-seeded, set in an effect below
    // (hydration-safe; render-path `new Date()` diverges server/client).
    const [purgeDate, setPurgeDate] = useState<string | null>(null);
    const [exportPending, setExportPending] = useState(false);
    const [exportError, setExportError] = useState<string | null>(null);

    // P0-6 (run #29): when a soft-delete completes, the localStorage
    // entry carries the scheduled-purge date so the Restore banner can
    // re-render on a return visit. We read it on mount + after delete.
    const [purgeAt, setPurgeAt] = useState<string | null>(null);
    useEffect(() => {
        if (typeof window === 'undefined') return;
        setPurgeAt(localStorage.getItem('koralink_pdpl_purge_at'));
    }, [deleteSheetOpen]);

    const softDelete = useSoftDeleteAccount();
    const exportData = useExportMyData();

    // ── User data from Zustand store (populated by auth flow) ──
    const storeUser = useAppStore(selectUser);
    const isAuthenticated = useAppStore(selectIsAuth);
    const logout = useAppStore((s) => s.logout);
    // P2-87 (run #67): localized toast for unsubscribe failures (copy lives
    // under common.* since run #208 — exists in both locales).
    const showToast = useAppStore((s) => s.showToast);

    // ── Real data from API (fills gaps when store is stale after dev-login) ──
    // P2-26: userStatsError drives the error state (profile still renders with
    // defaults on transient failures — only a hard failure of the stats read,
    // the lightest authenticated call, shows the retry surface; refetch covers
    // every stale query at once).
    const { data: apiUser } = useUserProfile();
    const { data: stats, isLoading: statsLoading, error: statsError, refetch: refetchStats } = useUserStats();
    // Live balance from API. P0-6 (run #29): previously silently fell
    // back to `0` on error — a materially wrong number with no
    // affordance. Now show a localized error line + a "—" balance so
    // the user knows the number is unavailable (vs. a real zero).
    const { data: walletData, error: walletError, refetch: refetchWallet } = useWalletBalance();
    const walletErrorMsg = walletError
        ? (walletError.status === 0
            ? t('common.offline')
            : t(errorKey(classifyError(walletError))))
        : null;
    const displayBalance = walletData?.balance ?? (walletErrorMsg ? null : 0);
    // Run #112 (A-2): locale-aware money for the wallet row (formatMoney,
    // P2-128 convention) — hoisted hook call (Rules of Hooks).
    const intlLocale = useLocale() as 'ar' | 'en';
    const {
        isSubscribed, isSubscribing, isUnsubscribing, isSupported,
        subscribe, unsubscribe,
    } = usePushNotifications(intlLocale);

    // ── Push delivery preferences (P1-20) ──
    const updatePrefs = useUpdatePushPreferences();
    const mutatePrefs = (data: PushPreferencesInput) => updatePrefs.mutate(data);
    const HOURS = Array.from({ length: 24 }, (_, i) => i);
    const profileForPrefs = apiUser as
        | (Partial<PushPreferences> & Record<string, unknown>)
        | undefined;
    const prefs: PushPreferences = {
        push_muted: profileForPrefs?.push_muted ?? false,
        quiet_hours_enabled: profileForPrefs?.quiet_hours_enabled ?? false,
        quiet_start_hour: profileForPrefs?.quiet_start_hour ?? 23,
        quiet_end_hour: profileForPrefs?.quiet_end_hour ?? 7,
        // P0-5 (run #28): per-category mutes. Default to all-false (allowed)
        // so a brand-new user with no prefs in the table sees the right UI.
        category_mutes: {
            match: profileForPrefs?.category_mutes?.match ?? false,
            chat: profileForPrefs?.category_mutes?.chat ?? false,
            promo: profileForPrefs?.category_mutes?.promo ?? false,
            system: profileForPrefs?.category_mutes?.system ?? false,
        },
    };

    // Stable, per-category icon + hint so the UI doesn't repeat the
    // map. The category keys are a closed union; the icons are
    // already imported for adjacent features.
    const CATEGORY_ROWS: {
        key: 'match' | 'chat' | 'promo' | 'system';
        icon: typeof Bell;
        hintKey: string;
    }[] = [
        { key: 'match', icon: MessageCircle, hintKey: 'profile.push.matchHint' },
        { key: 'chat', icon: Bell, hintKey: 'profile.push.chatHint' },
        { key: 'promo', icon: Tag, hintKey: 'profile.push.promoHint' },
        { key: 'system', icon: Shield, hintKey: 'profile.push.systemHint' },
    ];

    // Merge store + API data. API takes priority when available.
    const fullName = apiUser?.full_name ?? storeUser?.fullName ?? t('profile.guestName');
    const handle = apiUser?.handle ?? storeUser?.handle ?? '@guest';
    const avatarUrl = apiUser?.avatar_url ?? storeUser?.avatarUrl;

    return (
        <div className="pb-4">
            {/* P0-6 (run #29): persistent Restore banner. Shows ABOVE
                everything when the user has a scheduled-purge date in
                localStorage. Hidden when restore succeeds or when the
                user dismisses for the current session. */}
            {purgeAt && (
                <RestoreAccountBanner
                    purgeAt={purgeAt}
                    onRestored={() => setPurgeAt(null)}
                    onDismissed={() => {
                        // session-only dismiss — the localStorage entry
                        // is left intact so a hard refresh re-shows it.
                    }}
                />
            )}

            {/* P2-63: shared offline banner (Reviewer B run #51 coverage gap). */}
            <OfflineBanner isOffline={!isOnline} className="mx-4 mt-2" />

            {/* ── Identity hero (sketches/004-profile-redesign V2 r2) ──
                Brand-green gradient — Abdullah: "not too dark, same colours
                highlight as my app design system" — via the profile-hero
                token (brand-green-light → mid → brand-green). White-glow
                floodlight radials replace the old near-black surface. */}
            <div className="relative overflow-hidden bg-profile-hero text-white">
                {/* Floodlight glow layers (pure CSS, decorative) */}
                <div
                    aria-hidden
                    className="pointer-events-none absolute inset-0"
                    style={{
                        background:
                            'radial-gradient(340px 260px at 85% -40px, rgba(255,255,255,0.10), transparent 70%), radial-gradient(280px 220px at 8% 30%, rgba(255,255,255,0.06), transparent 70%)',
                    }}
                />
                <div className="relative px-6 pt-3 pb-7">
                    {/* Standard app header on the green hero — same AppBar as Play
                        (Abdullah: standardise headers; no bells outside the Feed) */}
                    <AppBar light />

                    {/* Identity row: avatar + name + white edit pill.
                        P2-50 (run #181): AvatarUpload owns the avatar visual
                        + camera-badge upload (was render-only initials). */}
                    <div className="mt-6 flex items-center gap-4">
                        <AvatarUpload
                            avatarUrl={avatarUrl}
                            fullName={fullName}
                        />
                        <div className="min-w-0 flex-1">
                            <h1 className="truncate text-[21px] font-bold leading-tight">{fullName}</h1>
                            <p className="mt-0.5 text-[13px] text-white/60" dir="ltr">{handle}</p>
                            <button
                                type="button"
                                onClick={() => router.push(`/${locale}/personal-info`)}
                                className="mt-2.5 inline-flex items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-bold text-brand-green shadow-[0_3px_10px_rgba(0,0,0,0.18)] active:scale-[0.98] transition-transform"
                            >
                                <Pencil className="h-3 w-3" strokeWidth={2.5} />
                                {t('profile.editProfile')}
                            </button>
                        </div>
                    </div>

                    {/* Glass stats bar (auth-gated) — games / POTM / karma.
                        P2-26 loading + error states preserved. */}
                    {isAuthenticated && (
                        <div className="mt-6 flex overflow-hidden rounded-2xl border border-white/15 bg-white/10 backdrop-blur-md">
                            {/* P2-310 (run #189, PR-Agent r3): persistent live
                                region — a live region that mounts together
                                with its message is not reliably announced by
                                all SR/browser combos; an always-present
                                sr-only announcer guarantees delivery. */}
                            <span role="status" aria-live="polite" className="sr-only">
                                {statsError ? t(errorKey(classifyError(statsError))) : ''}
                            </span>
                            {statsLoading ? (
                                <>
                                    <div className="flex-1 px-4 py-3.5">
                                        <div className="mx-auto h-6 w-10 animate-pulse rounded-full bg-white/20" />
                                        <div className="mx-auto mt-2 h-2.5 w-14 animate-pulse rounded-full bg-white/10" />
                                    </div>
                                    <div className="w-px bg-white/15" />
                                    <div className="flex-1 px-4 py-3.5">
                                        <div className="mx-auto h-6 w-10 animate-pulse rounded-full bg-white/20" />
                                        <div className="mx-auto mt-2 h-2.5 w-14 animate-pulse rounded-full bg-white/10" />
                                    </div>
                                    <div className="w-px bg-white/15" />
                                    <div className="flex-1 px-4 py-3.5">
                                        <div className="mx-auto h-6 w-10 animate-pulse rounded-full bg-white/20" />
                                        <div className="mx-auto mt-2 h-2.5 w-14 animate-pulse rounded-full bg-white/10" />
                                    </div>
                                </>
                            ) : statsError ? (
                                <div className="flex-1 py-2 text-center">
                                    <p className="text-sm text-white/70">{t(errorKey(classifyError(statsError)))}</p>
                                    <button
                                        type="button"
                                        onClick={() => refetchStats()}
                                        className="mt-0.5 text-xs font-bold text-white underline underline-offset-2"
                                    >
                                        {t('common.retry')}
                                    </button>
                                </div>
                            ) : (
                                <>
                                    <div className="flex-1 py-3.5 text-center">
                                        <p className="text-xl font-extrabold leading-none">{formatCount(stats?.games_played ?? 0, intlLocale)}</p>
                                        <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/60">
                                            {t('profile.gamesPlayed')}
                                        </p>
                                    </div>
                                    <div className="w-px bg-white/15" />
                                    <div className="flex-1 py-3.5 text-center">
                                        <p className="flex items-center justify-center gap-1 text-xl font-extrabold leading-none">
                                            <Trophy className="h-4 w-4 text-amber-300" strokeWidth={2} />
                                            <span dir="ltr">{formatCount(apiUser?.pom_count ?? 0, intlLocale)}</span>
                                        </p>
                                        <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/60">
                                            {t('profile.pomCount')}
                                        </p>
                                    </div>
                                    <div className="w-px bg-white/15" />
                                    <div className="flex-1 py-3.5 text-center">
                                        <p className="text-xl font-extrabold leading-none">{formatCount(stats?.karma_score ?? 0, intlLocale)}</p>
                                        <p className="mt-1.5 text-[10px] font-semibold uppercase tracking-wider text-white/60">
                                            {t('profile.karma')}
                                        </p>
                                    </div>
                                </>
                            )}
                        </div>
                    )}
                </div>
            </div>

            {/* ── PLAYING ──────────────────────────────── */}
            <FlatSectionLabel label={t('profile.sectionPlaying')} />
            <div>
                {/* P2-133 (run #104): entry point to the Settings hub. The
                    hub links every preference (push, language, data rights,
                    sign-out); this row is what makes it discoverable. */}
                <MenuItem
                    icon={<Settings className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('settings.title')}
                    href={`/${locale}/settings`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<User className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.personalInfo')}
                    href={`/${locale}/personal-info`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<Gamepad2 className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.myGames')}
                    href={`/${locale}/my-games`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                {/* P2-165 (run #111): favorites entry point — the clubs-page
                    pill is the only discoverable surface otherwise; this row
                    deep-links to the Favorites filter (single source of state,
                    P2-133 pattern: linked sub-surface, never duplicated). */}
                <MenuItem
                    icon={<Heart className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.myFavorites')}
                    href={`/${locale}/clubs?tab=favorites`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<Flag className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.myReports')}
                    href={`/${locale}/reports`}
                />
            </div>

            {/* ── PREFERENCES ──────────────────────────── */}
            <FlatSectionLabel label={t('profile.sectionPreferences')} />
            <div>
                <MenuItem
                    icon={<Wallet className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.wallet')}
                    endText={
                        displayBalance === null
                            ? '—'
                            : // Run #112 (A-2): formatMoney (P2-128 convention) —
                              // Arabic users get Arabic-Indic digits + ر.س, en
                              // keeps the historical "SAR 123.45" shape.
                              formatMoney(displayBalance, intlLocale)
                    }
                    href={walletErrorMsg ? undefined : `/${locale}/wallet`}
                    onClick={walletErrorMsg ? () => refetchWallet() : undefined}
                />
                {walletErrorMsg && (
                    <p role="alert" className="px-6 pt-1 pb-2 text-xs text-amber-600">
                        {walletErrorMsg}{' · '}
                        <button
                            type="button"
                            onClick={() => refetchWallet()}
                            className="font-semibold underline"
                        >
                            {t('common.retry')}
                        </button>
                    </p>
                )}
                <div className="h-px bg-gray-100 ms-[60px]" />
                {/* Language row (2026-09-17): the pressed-state ع/EN toggle
                    replaces the old row that switched locale on a single tap —
                    the choice is visible before pressing, consistent with the
                    login header. */}
                <div className="w-full flex items-center gap-3.5 px-6 py-2">
                    <div className="w-5 h-5 flex-shrink-0 text-brand-green">
                        <Globe className="h-5 w-5" strokeWidth={1.5} />
                    </div>
                    <span className="flex-1 text-start text-sm font-medium text-brand-black">
                        {t('profile.language')}
                    </span>
                    <LanguageToggle ariaLabel={t('profile.language')} />
                </div>
                {/* PR-Agent r1 (run #104): the anchor div must exist at SSR
                    time — deep links from the Settings hub land here BEFORE
                    hydration effects run, and the element must also exist on
                    browsers without Push support. The conditional CONTENT
                    stays gated inside; the always-rendered wrapper carries
                    the id + scroll-mt. */}
                <div id="notifications" className="scroll-mt-24">
                    {mounted && isSupported && (
                        <>
                            <div className="h-px bg-gray-100 ms-[60px]" />
                            <MenuItem
                            icon={
                                isSubscribing || isUnsubscribing ? (
                                    <div className="h-5 w-5 animate-spin rounded-full border-2 border-gray-400 border-t-transparent" />
                                ) : (
                                    <BellRing className="h-5 w-5" strokeWidth={1.5} />
                                )
                            }
                            label={t('profile.notifications')}
                            endText={isSubscribed ? t('profile.notificationsOn') : t('profile.notificationsOff')}
                            onClick={() => {
                                if (isSubscribed) {
                                    // P2-87 (run #67): double-tap guard —
                                    // ignore taps while the OFF call runs.
                                    if (isUnsubscribing) return;
                                    unsubscribe().then((ok) => {
                                        if (!ok) {
                                            // Error-message standard: what
                                            // happened + why + what next —
                                            // copy lives under common.*
                                            // (exists in both locales).
                                            showToast(
                                                t('common.pushUnsubscribeFailed'),
                                                'error',
                                            );
                                        }
                                    });
                                    return;
                                }
                                // P0.5 (run #28) install gate + P2-91 (run
                                // #69): `subscribe()` now reports WHY it did
                                // not subscribe. Each reason gets its own
                                // recovery copy: not-installed → install
                                // hint; permission-denied → browser-settings
                                // hint (the old code showed the install hint
                                // for BOTH — a dead end for blocked
                                // permissions); error → transient toast.
                                setSubscribeHint(null);
                                subscribe().then((outcome) => {
                                    if (
                                        // P1-66 (run #135): 'not-configured'
                                        // = no VAPID key deployed.
                                        (outcome === 'not-installed' ||
                                            outcome === 'permission-denied' ||
                                            outcome === 'not-configured') &&
                                        !isSubscribed
                                    ) {
                                        setSubscribeHint(outcome);
                                    } else if (outcome === 'error') {
                                        showToast(
                                            t('common.pushSubscribeFailed'),
                                            'error',
                                        );
                                    }
                                });
                            }}
                        />
                        {mounted && subscribeHint && !isSubscribed && (
                            <p
                                role="status"
                                className="px-6 pt-1 pb-1 text-xs text-amber-600"
                            >
                                {subscribeHint === 'permission-denied'
                                    ? t('common.permissionDenied')
                                    : subscribeHint === 'not-configured'
                                      ? t('common.pushNotConfigured')
                                      : t('common.installRequired')}
                            </p>
                        )}
                        {mounted && isSubscribed && (
                            <>
                                <div className="h-px bg-gray-100 ms-[60px]" />
                                <MenuItem
                                    icon={<BellOff className="h-5 w-5" strokeWidth={1.5} />}
                                    label={t('profile.pushMute')}
                                    endText={prefs.push_muted ? t('profile.pushOn') : t('profile.pushOff')}
                                    onClick={() =>
                                        mutatePrefs({ pushMuted: !prefs.push_muted })
                                    }
                                />
                                <div className="px-6 py-3">
                                    <button
                                        type="button"
                                        className="flex w-full items-center justify-between"
                                        onClick={() =>
                                            mutatePrefs({
                                                quietHoursEnabled: !prefs.quiet_hours_enabled,
                                            })
                                        }
                                    >
                                        <span className="flex items-center gap-3.5 text-sm font-medium text-brand-black">
                                            <Moon className="h-5 w-5 text-brand-green" strokeWidth={1.5} />
                                            {t('profile.quietHours')}
                                        </span>
                                        <span
                                            className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${prefs.quiet_hours_enabled ? 'bg-brand-green' : 'bg-gray-200'}`}
                                            role="switch"
                                            aria-checked={prefs.quiet_hours_enabled}
                                        >
                                            <span
                                                className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${prefs.quiet_hours_enabled ? 'translate-x-5 rtl:-translate-x-5' : 'translate-x-0.5'}`}
                                            />
                                        </span>
                                    </button>
                                    {prefs.quiet_hours_enabled && (
                                        <div className="mt-3">
                                            <div className="flex items-center justify-center gap-3" dir="ltr">
                                                <select
                                                    aria-label={t('profile.quietFrom')}
                                                    value={prefs.quiet_start_hour}
                                                    onChange={(e) =>
                                                        mutatePrefs({ quietStartHour: Number(e.target.value) })
                                                    }
                                                    className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-brand-black"
                                                >
                                                    {HOURS.map((h) => (
                                                        <option key={h} value={h}>{h}:00</option>
                                                    ))}
                                                </select>
                                                <span className="text-sm text-gray-400">→</span>
                                                <select
                                                    aria-label={t('profile.quietTo')}
                                                    value={prefs.quiet_end_hour}
                                                    onChange={(e) =>
                                                        mutatePrefs({ quietEndHour: Number(e.target.value) })
                                                    }
                                                    className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm text-brand-black"
                                                >
                                                    {HOURS.map((h) => (
                                                        <option key={h} value={h}>{h}:00</option>
                                                    ))}
                                                </select>
                                            </div>
                                            {prefs.quiet_start_hour === prefs.quiet_end_hour && (
                                                <p
                                                    role="status"
                                                    className="mt-2 text-center text-xs text-amber-600"
                                                >
                                                    {t('profile.quietEqualWarn')}
                                                </p>
                                            )}
                                        </div>
                                    )}

                                    {/* P0.5 (run #28): per-category push
                                        mutes. Each toggle is a partial PATCH
                                        on the API side; absent keys leave
                                        the stored value alone. */}
                                    <div className="h-px bg-gray-100 mt-3" />
                                    <p className="pt-3 pb-1 text-sm font-medium text-brand-black">
                                        {t('profile.push.categoriesHint')}
                                    </p>
                                    {CATEGORY_ROWS.map(({ key, icon: Icon, hintKey }, idx) => (
                                        <div key={key}>
                                            {idx === 0 && <div className="h-px bg-gray-100" />}
                                            <div className="py-3">
                                                <button
                                                    type="button"
                                                    className="flex w-full items-center justify-between gap-3 text-start"
                                                    onClick={() =>
                                                        mutatePrefs({
                                                            categoryMutes: {
                                                                [key]: !prefs.category_mutes[key],
                                                            },
                                                        })
                                                    }
                                                    aria-pressed={prefs.category_mutes[key]}
                                                >
                                                    <span className="flex min-w-0 items-center gap-2 text-sm font-medium text-brand-black">
                                                        <Icon
                                                            className="h-5 w-5 shrink-0 text-brand-green"
                                                            strokeWidth={1.5}
                                                        />
                                                        <span className="truncate">
                                                            {t(`profile.push.categories.${key}`)}
                                                        </span>
                                                    </span>
                                                    <span
                                                        className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${prefs.category_mutes[key] ? 'bg-gray-200' : 'bg-brand-green'}`}
                                                        role="switch"
                                                        aria-checked={!prefs.category_mutes[key]}
                                                    >
                                                        <span
                                                            className={`inline-block h-5 w-5 transform rounded-full bg-white shadow transition-transform ${prefs.category_mutes[key] ? 'translate-x-0.5 rtl:-translate-x-0.5' : 'translate-x-5 rtl:-translate-x-5'}`}
                                                        />
                                                    </span>
                                                </button>
                                                <p className="mt-1 ps-7 text-xs text-gray-500">
                                                    {t(hintKey)}
                                                </p>
                                            </div>
                                        </div>
                                    ))}
                                </div>
                            </>
                        )}
                        </>
                    )}
                </div>
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<Headphones className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.contactSupport')}
                    href={`/${locale}/contact`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<BookOpen className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.hostGuide')}
                    href={`/${locale}/host-guide`}
                />
            </div>

            {/* ── ACCOUNT (P0-6, run #29: export + delete are auth-gated) ── */}
            {/* P2-133 (run #104): anchor target for the Settings hub's
                data + sign-out links. scroll-mt clears the sticky header. */}
            <div id="account" className="scroll-mt-24">
                <FlatSectionLabel label={t('profile.sectionAccount')} />
            </div>
            <div>
                {isAuthenticated && (
                    <>
                        <MenuItem
                            icon={<Download className="h-5 w-5" strokeWidth={1.5} />}
                            label={t('profile.exportData')}
                            endText={exportPending ? t('common.loading') : undefined}
                            onClick={async () => {
                                setExportError(null);
                                setExportPending(true);
                                try {
                                    const data = await exportData.mutateAsync();
                                    const today = new Date().toISOString().slice(0, 10);
                                    downloadJsonAsFile(data, `koralink-export-${today}.json`);
                                } catch {
                                    setExportError(t('errors.unknown'));
                                } finally {
                                    setExportPending(false);
                                }
                            }}
                        />
                        {exportError && (
                            <p role="alert" className="px-6 pb-2 text-xs text-brand-red">
                                {exportError}
                            </p>
                        )}
                        <div className="h-px bg-gray-100 ms-[60px]" />
                        <MenuItem
                            icon={<AlertTriangle className="h-5 w-5" strokeWidth={1.5} />}
                            label={t('profile.deleteAccount.menu')}
                            danger
                            onClick={() => {
                                setDeleteError(null);
                                setDeleteSheetOpen(true);
                            }}
                        />
                        <div className="h-px bg-gray-100 ms-[60px]" />
                    </>
                )}
                <MenuItem
                    icon={<Shield className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.privacyPolicy')}
                    href={`/${locale}/privacy`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<FileText className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.termsOfService')}
                    href={`/${locale}/terms`}
                />
                <div className="h-px bg-gray-100 ms-[60px]" />
                <MenuItem
                    icon={<LogOut className="h-5 w-5" strokeWidth={1.5} />}
                    label={t('profile.signOut')}
                    danger
                    onClick={() => setSignOutSheetOpen(true)}
                />
            </div>

            {/* ── Email notifications (P1-41 PWA residual) — flat section ── */}
            <EmailSection />

            {/* ── Footer ────────────────────────────── */}
            <p className="text-center text-xs text-gray-300 mt-6 pb-2">
                {t('profile.footer')}
            </p>

            {/* ── PDPL Sheets (P0-6, run #29) ───────────── */}
            <SignOutConfirmSheet
                isOpen={signOutSheetOpen}
                onClose={() => setSignOutSheetOpen(false)}
                isPending={signOutPending}
                onConfirm={async () => {
                    setSignOutPending(true);
                    // t_fab64da1: end the SERVER session first — the pre-fix
                    // flow only wiped local state and the HttpOnly cookie
                    // stayed valid for 7 days. The call is best-effort
                    // (never blocks sign-out; failures arm a boot-time
                    // retry). This real round-trip also gives the spinner
                    // its visible beat (replaces the old fake 200ms wait).
                    await serverLogout();
                    logout();
                    clearAuthToken();
                    // RUN-#84 (Reviewer A IMPORTANT): the cache purge inside
                    // clearAuthToken is fire-and-forget — await it BEFORE the
                    // hard navigation, or the redirect can abort in-flight
                    // caches.delete() microtasks and leave this user's caches
                    // readable on a shared device.
                    await getLastRuntimeCachePurge();
                    setSignOutSheetOpen(false);
                    window.location.href = `/${locale}/login`;
                }}
            />
            <DeleteAccountSheet
                isOpen={deleteSheetOpen}
                onClose={() => {
                    if (softDelete.isPending) return;
                    setDeleteSheetOpen(false);
                }}
                isPending={softDelete.isPending}
                errorMessage={deleteError ?? (softDelete.error ? t(errorKey(classifyError(softDelete.error))) : null)}
                // Scheduled-purge date: now() + 30 days. RUN-#84 (Reviewer A
                // MINOR→fixed): seeded null + set in an effect (useNow house
                // pattern) — a render-path `new Date()` is a hydration
                // hazard across a day boundary on an SSR'd client component.
                purgeDate={purgeDate ?? undefined}
                onConfirm={async () => {
                    setDeleteError(null);
                    try {
                        const result = await softDelete.mutateAsync();
                        setPurgeAt(result.purge_at);
                        setDeleteSheetOpen(false);
                        // Sign the user out client-side so the next
                        // navigation lands on /login. The server-side
                        // strategy would 401 them anyway, but the
                        // explicit clear avoids a 401 flash.
                        // t_fab64da1: the account-delete API does NOT clear
                        // the session cookie, so tell the server explicitly
                        // (best-effort, failures arm the boot retry).
                        void serverLogout();
                        logout();
                        clearAuthToken();
                        // RUN-#84: await the SW cache purge before the hard
                        // redirect (race fix, same class as sign-out above).
                        await getLastRuntimeCachePurge();
                        window.location.href = `/${locale}/login`;
                    } catch {
                        setDeleteError(t('errors.unknown'));
                    }
                }}
            />
        </div>
    );
}
