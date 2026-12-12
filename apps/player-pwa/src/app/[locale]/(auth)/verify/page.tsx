'use client';

import { useState, useRef, useCallback, useEffect, Suspense } from 'react';
import { useRouter, useSearchParams } from 'next/navigation';
import { ArrowLeft, Trophy, CheckCircle2, RefreshCw, Loader2 } from 'lucide-react';
import { useLocale, useTranslations } from 'next-intl';
import { useVerifyOtp, useSendOtp, useVerifyEmailOtp, useSendEmailOtp } from '@/hooks/useAuth';
import { useTurnstileEnabled } from '@/hooks/useHealthSignals';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import OfflineBanner from '@/components/layout/OfflineBanner';
import { Turnstile } from '@/components/auth/Turnstile';
import { useAppStore } from '@/store/useAppStore';
import { fetcher, setAuthToken, clearAuthToken } from '@/lib/fetcher';
import { serverLogout, disarmLogoutRetryOnLogin } from '@/lib/sign-out';
import { classifyError } from '@/lib/error-classify';
import { TERMS_VERSION } from '@/lib/terms-version';
import { clearAuthFlow, getAuthChannel, getAuthEmailDraft, getAuthPhoneDraft, setAuthChannel, setAuthEmailDraft, setAuthPhoneDraft } from '@/lib/auth-flow';
import BlockedCard, { extractSuspendedUntil } from '@/components/auth/BlockedCard';
import type { BlockedReason } from '@/components/auth/BlockedCard';
import { formatCount, type AppLocale } from '@/lib/format';
import type { UserProfileApi } from '@/hooks/useUser';

const OTP_LENGTH = 6;
// MUST match the API's resend cooldown (apps/api otp-store.service.ts
// OTP_COOLDOWN_MS = 60s). A shorter client countdown lets the button unlock
// while the server still 429s — the "Resend → Too Many Requests" trap.
const RESEND_COOLDOWN = 60; // seconds — must stay ≥ API OTP_COOLDOWN_MS

/** Arabic-Indic digits (٠-٩) → ASCII, so an Arabic keyboard can fill the boxes. */
function normalizeDigits(value: string): string {
    return value.replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
}

function VerifyContent() {
    const router = useRouter();
    // Run #214 (reviewer IMPORTANT-1): locale comes from next-intl — the
    // middleware's defaultLocale is 'ar', so a pathname-split fallback to
    // 'en' wrote EN store/redirect paths while the UI rendered AR.
    const locale = useLocale() as 'ar' | 'en';
    // P2-378: offline is the 5th UX state — block doomed verify/resend
    // requests and show the shared banner instead.
    const isOnline = useOnlineStatus();
    const t = useTranslations('verify');
    const tErrors = useTranslations('errors');
    const searchParams = useSearchParams();
    // email-otp-login (run #46): the login screen routes here with either
    // ?phone=… (default) or ?email=… — one shared code-entry screen.
    // 2026-09-17: the identifier SELF-HEALS from the auth-flow drafts when
    // the query param is missing (iOS discards the backgrounded tab while
    // the user reads the OTP → the restored URL can come back without
    // params; back-navigation variants too) so the screen never blanks.
    const [phone, setPhone] = useState(searchParams?.get('phone') || '');
    const [email, setEmail] = useState(searchParams?.get('email') || '');
    useEffect(() => {
        if (phone || email) {
            // Arrived with URL params (login push, deep link, reload): make
            // the identifier DURABLE too — complete-profile's back-nav and a
            // later self-heal both read storage, never the URL. This also
            // freezes the channel exactly as the user chose it on login.
            if (email) setAuthEmailDraft(email);
            if (phone) setAuthPhoneDraft(phone);
            setAuthChannel(email ? 'email' : 'phone');
            return;
        }
        if (getAuthChannel() === 'email') {
            const draft = getAuthEmailDraft();
            if (draft) setEmail(draft);
        } else {
            const draft = getAuthPhoneDraft();
            if (draft) setPhone(draft);
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);
    const channel: 'phone' | 'email' = email ? 'email' : 'phone';

    const [otp, setOtp] = useState<string[]>(Array(OTP_LENGTH).fill(''));
    const [error, setError] = useState<string | null>(null);
    const [resendCountdown, setResendCountdown] = useState(0);
    // P1-47: when the verify response carries a moderation block
    // (banned/suspended/deleted), the OTP UI is replaced by the localized
    // BlockedCard — retrying can never succeed.
    const [blocked, setBlocked] = useState<{
        reason: BlockedReason;
        suspendedUntil: string | null;
    } | null>(null);
    const inputRefs = useRef<(HTMLInputElement | null)[]>([]);

    const verifyOtp = useVerifyOtp();
    const sendOtp = useSendOtp();
    const verifyEmailOtp = useVerifyEmailOtp();
    const sendEmailOtp = useSendEmailOtp();

    // ── F1 (launch lane, run #212): Turnstile for RESEND. The login screen
    // consumed this session's first token; a resend is a NEW send-otp POST and
    // needs a FRESH token when the flag is armed. Same health-driven mount.
    const turnstileStatus = useTurnstileEnabled();
    const turnstileArmed = turnstileStatus?.enabled === true && !!turnstileStatus.siteKey;
    const [turnstileToken, setTurnstileToken] = useState<string | null>(null);

    // Resend countdown timer
    useEffect(() => {
        if (resendCountdown <= 0) return;
        const timer = setTimeout(() => setResendCountdown((c) => c - 1), 1000);
        return () => clearTimeout(timer);
    }, [resendCountdown]);

    // Reflect the SERVER's 60s resend cooldown from the moment the page opens.
    // Without this, a user who just sent a code from the login screen can tap
    // Resend immediately — the API (correctly) 429s, and the old UI showed a
    // generic "send failed" that looked like a bug.
    useEffect(() => {
        setResendCountdown(RESEND_COOLDOWN);
    }, []);

    const clearOtp = useCallback(() => {
        setOtp(Array(OTP_LENGTH).fill(''));
        inputRefs.current[0]?.focus();
    }, []);

    // Shared fill primitive for BOTH multi-character entry paths (clipboard
    // paste AND the iOS "From Mail / From Messages" suggestion, which inserts
    // the whole code into the focused box as ordinary input — an input event,
    // NOT a paste event). Digits land from `startIndex` (paste restarts at 0;
    // autofill continues from the focused box), Arabic-Indic normalized.
    const applyDigits = useCallback(
        (raw: string, startIndex: number) => {
            const digits = normalizeDigits(raw).replace(/\D/g, '').slice(0, OTP_LENGTH);
            if (!digits) return false;
            setOtp((prev) => {
                const next = [...prev];
                for (let i = 0; i < digits.length && startIndex + i < OTP_LENGTH; i++) {
                    next[startIndex + i] = digits[i];
                }
                return next;
            });
            inputRefs.current[
                Math.min(startIndex + digits.length, OTP_LENGTH - 1)
            ]?.focus();
            return true;
        },
        [],
    );

    const handleChange = useCallback(
        (index: number, value: string) => {
            // Multi-character arrival (autofill suggestion, OEM keypad
            // "fill code", long-press insert): spread the digits over the
            // boxes from the current index instead of truncating to one.
            // maxLength no longer cuts the value before this handler sees it.
            // Runs BEFORE the single-char digit guard — applyDigits strips
            // non-digits itself, so "123-456"-style codes still land.
            const digitCount = normalizeDigits(value).replace(/\D/g, '').length;
            if (digitCount > 1) {
                // A FULL-length arrival IS the whole code (iOS suggestion,
                // keypad fill) — restart at box 0 no matter which box holds
                // focus: any partial entry before the suggestion is stale
                // (PR-Agent r1: spreading from a later box overwrote the
                // partial at wrong positions and never completed).
                applyDigits(value, digitCount >= OTP_LENGTH ? 0 : index);
                return;
            }
            const normalized = normalizeDigits(value);
            if (!/^\d*$/.test(normalized)) return;
            const newOtp = [...otp];
            newOtp[index] = normalized;
            setOtp(newOtp);
            if (normalized && index < OTP_LENGTH - 1) {
                inputRefs.current[index + 1]?.focus();
            }
        },
        [otp, applyDigits],
    );

    // Support pasting the full 6-digit code (email clients, password managers,
    // SMS/email copy) — previously only per-box typing worked, and a paste
    // silently dropped all but one digit into a single box.
    const handlePaste = useCallback(
        (e: React.ClipboardEvent<HTMLInputElement>) => {
            e.preventDefault();
            applyDigits(e.clipboardData.getData('text'), 0);
        },
        [applyDigits],
    );

    const handleKeyDown = useCallback(
        (index: number, e: React.KeyboardEvent<HTMLInputElement>) => {
            if (e.key === 'Backspace' && !otp[index] && index > 0) {
                inputRefs.current[index - 1]?.focus();
            }
        },
        [otp],
    );

    const isComplete = otp.every((d) => d !== '');
    const code = otp.join('');
    // Auto-submit dedup: the LAST code we already fired a verify request for.
    // One attempt per code — after a wrong-code failure (boxes cleared), the
    // ref keeps blocking that exact digit string from auto-resubmitting until
    // the user actually changes a digit. The Verify button stays free to
    // retry manually; a resend invalidates the marker below.
    const submittedCodeRef = useRef<string | null>(null);

    const handleVerify = () => {
        if (!isComplete) return;
        if (channel === 'phone' && !phone) return;
        // P2-378: offline → keep the entered code (the user only needs
        // network), surface why, and skip the doomed request.
        if (!isOnline) {
            setError(t('offlineNotice'));
            return;
        }
        setError(null);
        // Committed to a request — mark THIS code as attempted so the
        // auto-submit effect never fires it twice.
        submittedCodeRef.current = code;

        const onSuccess = async (data: { isNewUser: boolean; token?: string }) => {
            // P2-11 exception consumption (email channel): the verify call opts
            // into responseToken:true because the prod API (render) cannot
            // deliver a working cross-origin cookie to the PWA (vercel). Persist
            // it so the fetcher's existing Bearer path authenticates every
            // subsequent call — the same mechanism dev-login already uses.
            if (data.token) setAuthToken(data.token);
            // t_fab64da1 (r1 #2): a successful login kills any stale
            // logout-retry flag — otherwise a retry armed by an offline
            // sign-out would delete this FRESH cookie on the next boot.
            disarmLogoutRetryOnLogin();
            // Populate Zustand for BOTH paths BEFORE any navigation. Returning
            // users: cascade-fixes join/host detection + profile display. NEW
            // users: this is what lets complete-profile (and every page after
            // it) pass the (main) AuthGuard — the store user used to stay null
            // here and updateUser() no-opped on null, so isAuthenticated stayed
            // false and the fresh signup was bounced back to /login for a
            // SECOND OTP (2026-09-17 report). The token is persisted above, so
            // /users/me is authenticated on both channels.
            try {
                const profile = await fetcher<UserProfileApi>('/users/me');
                useAppStore.getState().login({
                    id: profile.id,
                    fullName: profile.full_name ?? '',
                    handle: profile.handle ?? '',
                    avatarUrl: profile.avatar_url ?? '',
                    phone: profile.phone,
                    preferredLocation: profile.preferred_location ?? '',
                    preferredPosition: profile.preferred_position ?? '',
                    locale,
                }, '');
            } catch (profileErr) {
                // Profile fetch failed — show error instead of silently navigating
                // as guest. This usually means the auth cookie didn't set properly.
                // (Key lives at verify.profileFetchError — a `t('verify.…')` call
                // here resolved to verify.verify.* and rendered the raw key.)
                setError(t('profileFetchError'));
                return;
            }
            if (data.isNewUser) {
                // Store user is populated ⇒ complete-profile's updateUser merge
                // works, and the AuthGuard never treats this user as anonymous.
                // Do NOT clear drafts here: complete-profile is not the finish
                // line — its back-navigation must restore the channel + input
                // (2026-09-17 report). complete-profile's Save success clears.
                router.push(`/${locale}/complete-profile`);
                return;
            }
            // Returning user — the flow is done the moment they're in.
            clearAuthFlow();
            router.push(`/${locale}/play`);
        };

        if (channel === 'email') {
            verifyEmailOtp.mutate(
                { email, otp: otp.join(''), termsVersion: TERMS_VERSION },
                {
                    onSuccess,
                    onError: (err) => {
                        // 401 = wrong/expired code; 429 = fail-lockout (5 tries).
                        // Stale digits would fail again — clear for a fresh entry.
                        clearOtp();
                        const kind = classifyError(err);
                        // P1-47: moderation block — swap the whole OTP form for
                        // the localized blocked state (retry can never succeed).
                        if (kind === 'banned' || kind === 'suspended' || kind === 'deleted') {
                            setBlocked({
                                reason: kind,
                                suspendedUntil: extractSuspendedUntil(
                                    (err as { message?: unknown })?.message,
                                ),
                            });
                            clearAuthFlow();
                            return;
                        }
                        setError(verifyErrorCopy(err));
                    },
                },
            );
            return;
        }
        verifyOtp.mutate(
            { phone, otp: otp.join(''), termsVersion: TERMS_VERSION },
            {
                onSuccess,
                onError: (err) => {
                    clearOtp();
                    const kind = classifyError(err);
                    if (kind === 'banned' || kind === 'suspended' || kind === 'deleted') {
                        setBlocked({
                            reason: kind,
                            suspendedUntil: extractSuspendedUntil(
                                (err as { message?: unknown })?.message,
                            ),
                        });
                        clearAuthFlow();
                        return;
                    }
                    setError(verifyErrorCopy(err));
                },
            },
        );
    };

    // P2-198 (run #131): the verify LOCKOUT 429 now carries retryAfter
    // (server truth). One helper drives BOTH verify onError paths so the
    // copy and the countdown can never disagree; the retry-in copy reuses
    // the P2-194 ICU key. The resend button is pinned to the same window
    // (capped at RESEND_COOLDOWN, its natural max) — resends are pointless
    // while locked out.
    const verifyErrorCopy = (err: unknown): string => {
        const kind = classifyError(err);
        const retryAfter = (err as { retryAfter?: number })?.retryAfter;
        if (kind === 'rateLimited' && typeof retryAfter === 'number' && retryAfter > 0) {
            const wait = Math.ceil(retryAfter);
            // Copy shows SERVER truth (PR-Agent run #131: clamping a 15-min
            // lockout into a 60s message loops the user through blind
            // retries that always 429 again). The resend button keeps its
            // natural 60s window — an early resend mid-lockout is harmless,
            // the send-path cooldown still guards it server-side.
            setResendCountdown(Math.min(wait, RESEND_COOLDOWN));
            return tErrors('rateLimitedRetryIn', { seconds: wait });
        }
        return kind === 'rateLimited' ? tErrors('rateLimited') : tErrors('otpFailed');
    };

    const handleResend = () => {
        if (resendCountdown > 0) return;
        if (channel === 'phone' && !phone) return;
        // P2-378: offline → no send attempt (and no cooldown burn / code clear).
        if (!isOnline) {
            setError(t('offlineNotice'));
            return;
        }
        // F1: armed captcha without a fresh token → show why + keep waiting.
        if (turnstileArmed && !turnstileToken) {
            setError(tErrors('captchaRequired'));
            return;
        }
        setError(null);
        setResendCountdown(RESEND_COOLDOWN);
        // A resend invalidates the PREVIOUS code server-side (the fresh code
        // overwrites it). Keeping the old digits in the boxes is exactly how
        // users ended up verifying a dead code → 401. Clear them.
        clearOtp();
        // The old code is dead — forget it so a fresh auto-submit can arm.
        submittedCodeRef.current = null;
        // P1-47: a blocked account also blocks the send path — surface the
        // localized moderation copy instead of a generic "send failed".
        const onSendError = (err: unknown) => {
            const kind = classifyError(err);
            // P2-194: the cooldown 429 carries retryAfter (server truth).
            // Self-heal the countdown (multi-device sends drift past the
            // client's local 60s guess) and show a retry-in copy instead of
            // a generic failure — the button re-enables exactly when the
            // server will accept the send again.
            const retryAfter = (err as { retryAfter?: number })?.retryAfter;
            if (kind === 'rateLimited' && typeof retryAfter === 'number' && retryAfter > 0) {
                // One capped value drives BOTH the countdown and the copy so
                // the text can never promise a wait longer than the disable
                // (PR-Agent run #129 MINOR: copy/countdown mismatch).
                const capped = Math.min(retryAfter, RESEND_COOLDOWN);
                setResendCountdown(capped);
                setError(tErrors('rateLimitedRetryIn', { seconds: capped }));
                return;
            }
            if (kind === 'captchaRequired' || kind === 'captchaFailed' || kind === 'captchaUnavailable') {
                // F1: token single-use — reset so the widget re-issues; copy
                // names the human check, not a generic send failure.
                setTurnstileToken(null);
                setError(tErrors(kind));
                return;
            }
            setError(
                kind === 'rateLimited'
                    ? tErrors('rateLimited')
                    : kind === 'banned' || kind === 'suspended' || kind === 'deleted'
                        ? tErrors(kind)
                        : tErrors('otpSendFailed'),
            );
        };
        if (channel === 'email') {
            sendEmailOtp.mutate(
                { email, turnstileToken },
                { onError: onSendError },
            );
            return;
        }
        sendOtp.mutate(
            { phone, turnstileToken },
            {
                onError: onSendError,
            },
        );
    };

    // Auto-submit: the 6th digit completing the code IS the submit intent —
    // the user should never have to tap Verify (owner report 2026-11-29).
    // Fires for typing, paste AND autofill; both channels. Guards:
    //  - one attempt per code (submittedCodeRef) — a wrong-code error does
    //    NOT loop: auto-submit waits until the user changes a digit;
    //  - not while a verify request is pending (either channel's mutation);
    //  - not while offline (the offline notice from handleVerify stays the
    //    UX for a manual tap; here we simply wait for connectivity).
    // The Verify button REMAINS as the accessible/fallback submit.
    useEffect(() => {
        if (!isComplete) return;
        if (verifyOtp.isPending || verifyEmailOtp.isPending) return;
        if (submittedCodeRef.current === code) return;
        handleVerify();
        // handleVerify identity changes every render (plain closure) —
        // intentionally excluded; all of its real inputs (code, channel,
        // isOnline, mutation pending flags) are in the dependency list.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [code, isComplete, isOnline, verifyOtp.isPending, verifyEmailOtp.isPending]);

    // Channel-appropriate identifier display. Phone: +966 5X XXX XXXX.
    // Email: local part masked, domain kept (ab****@gmail.com).
    const maskedPhone = phone
        ? `+966 ${phone.slice(0, 1)}X XXX ${phone.slice(-4).padStart(4, 'X')}`
        : '+966 5X XXX XXXX';
    const maskedEmail = email
        ? (() => {
            const [local, domain] = email.split('@');
            const head = local.slice(0, 2);
            return `${head}${'*'.repeat(Math.max(2, local.length - 2))}@${domain}`;
        })()
        : '';

    // P1-47: a moderation block replaces the whole OTP screen — the card is
    // the screen (what happened + why + what next, localized).
    if (blocked) {
        return (
            <div className="flex min-h-full flex-col items-center justify-center px-6">
                <BlockedCard
                    reason={blocked.reason}
                    suspendedUntil={blocked.suspendedUntil}
                    locale={(locale === 'ar' ? 'ar' : 'en') as AppLocale}
                    onSignOut={() => {
                        // t_fab64da1: fire-and-forget server logout — the
                        // moderation card must dismiss instantly; the cookie
                        // clear rides alongside (failures arm the retry).
                        void serverLogout();
                        clearAuthFlow();
                        clearAuthToken();
                        useAppStore.getState().logout();
                        router.push(`/${locale}/login`);
                    }}
                />
            </div>
        );
    }

    return (
        <div className="flex flex-col min-h-full px-6">
            {/* ── Header ────────────────────────────── */}
            <div className="flex items-center gap-3 pt-[var(--top-safe-inset)] pb-4">
                <button
                    onClick={() => {
                        // Deep-link/opened-directly guard: back() would exit the
                        // app when verify is the first history entry.
                        if (typeof window !== 'undefined' && window.history.length <= 1) {
                            router.push(`/${locale}/login`);
                            return;
                        }
                        router.back();
                    }}
                    className="w-10 h-10 min-h-hit min-w-hit flex items-center justify-center"
                >
                    <ArrowLeft className="w-5 h-5 text-brand-black rtl:-scale-x-100" strokeWidth={2} />
                </button>
                <div className="flex items-center gap-2 flex-1 justify-center pe-10">
                    <div className="w-7 h-7 rounded-full bg-brand-green/10 flex items-center justify-center">
                        <Trophy className="w-3.5 h-3.5 text-brand-green" strokeWidth={2.5} />
                    </div>
                    <span className="text-base font-bold text-brand-black">KoraLink</span>
                </div>
            </div>

            {/* P2-378: offline state — compact strip; margins are ours
                (the page container already pads px-6). */}
            <OfflineBanner isOffline={!isOnline} variant="plain" className="mt-2" />

            {/* ── Content ───────────────────────────── */}
            <div className="flex-1 flex flex-col items-center pt-12">
                <h1 className="text-2xl font-bold text-brand-black text-center">
                    {t('title')}
                </h1>
                <p className="text-sm text-gray-400 mt-2 text-center">
                    {channel === 'email' ? t('emailSubtitle') : t('subtitle')}
                    <br />
                    <span className="font-medium text-gray-600" dir={channel === 'email' ? 'ltr' : undefined}>
                        {channel === 'email' ? maskedEmail : maskedPhone}
                    </span>
                </p>

                {/* Error */}
                {error && (
                    <p className="text-sm text-brand-red mt-4 text-center">{error}</p>
                )}

                {/* OTP Boxes */}
                <div className="flex gap-2.5 mt-8">
                    {otp.map((digit, idx) => (
                        <input
                            key={idx}
                            ref={(el) => {
                                inputRefs.current[idx] = el;
                            }}
                            type="tel"
                            inputMode="numeric"
                            // OTP_LENGTH, not 1: the iOS keyboard suggestion
                            // ("From Mail"/"From Messages") inserts the WHOLE
                            // code into the focused box as ordinary input —
                            // maxLength=1 truncated it to one digit before the
                            // handler could spread it.
                            maxLength={OTP_LENGTH}
                            // iOS/Android offer the code via the keyboard
                            // suggestion bar (SMS + mail autofill) only when
                            // at least one box advertises one-time-code.
                            autoComplete="one-time-code"
                            aria-label={`${t('title')} ${idx + 1}/${OTP_LENGTH}`}
                            value={digit}
                            onChange={(e) => handleChange(idx, e.target.value)}
                            onKeyDown={(e) => handleKeyDown(idx, e)}
                            onPaste={handlePaste}
                            disabled={verifyOtp.isPending}
                            className={`
                w-12 h-14 rounded-xl border-2 text-center text-xl font-bold
                outline-none transition-colors bg-white
                ${digit
                                    ? 'border-brand-green text-brand-black'
                                    : 'border-gray-200 text-gray-300'
                                }
                focus:border-brand-green
                disabled:opacity-50 disabled:cursor-not-allowed
              `}
                            autoFocus={idx === 0}
                        />
                    ))}
                </div>

                {/* F1 (launch lane, run #212): Turnstile for RESEND — mounts
                    only when /health advertises the flag armed + keyed. */}
                {turnstileArmed && turnstileStatus?.siteKey && (
                    <Turnstile
                        siteKey={turnstileStatus.siteKey}
                        language={(locale === 'ar' ? 'ar' : 'en') as string}
                        onToken={setTurnstileToken}
                    />
                )}

                {/* Resend — pending/spinner keyed to the ACTIVE channel's
                    mutation (sendOtp always exists; email must watch its own). */}
                <button
                    onClick={handleResend}
                    disabled={
                        resendCountdown > 0 ||
                        (channel === 'email' ? sendEmailOtp.isPending : sendOtp.isPending) ||
                        (turnstileArmed && !turnstileToken)
                    }
                    className="flex items-center gap-1.5 mt-6 text-sm text-brand-green font-medium disabled:opacity-50 disabled:cursor-not-allowed"
                >
                    {(channel === 'email' ? sendEmailOtp.isPending : sendOtp.isPending) ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                        <RefreshCw className="w-3.5 h-3.5" strokeWidth={2} />
                    )}
                    {resendCountdown > 0
                        ? `${t('resendIn')} ${formatCount(resendCountdown, (locale === 'ar' ? 'ar' : 'en') as AppLocale)} ${t('seconds')}`
                        : t('resend')}
                </button>
            </div>

            {/* ── Bottom ────────────────────────────── */}
            <div className="pb-8 pb-safe">
                <button
                    onClick={handleVerify}
                    disabled={
                        !isComplete ||
                        verifyOtp.isPending ||
                        verifyEmailOtp.isPending
                    }
                    className={`
            w-full py-4 rounded-2xl font-bold text-base flex items-center justify-center gap-2
            transition-all active:scale-[0.98]
            ${!(verifyOtp.isPending || verifyEmailOtp.isPending) && isComplete
                            ? 'bg-brand-green text-white'
                            : 'bg-gray-100 text-gray-400 cursor-not-allowed'
                        }
          `}
                >
                    {(verifyOtp.isPending || verifyEmailOtp.isPending) ? (
                        <>
                            <Loader2 className="w-4 h-4 animate-spin" />
                            {t('verifying')}
                        </>
                    ) : (
                        <>
                            {t('verify')}
                            <CheckCircle2 className="w-4.5 h-4.5" strokeWidth={2} />
                        </>
                    )}
                </button>
                <p className="text-center text-xs text-gray-400 mt-4">
                    {t('needHelp')}{' '}
                    <span className="text-brand-green font-medium underline">{t('contactSupport')}</span>
                </p>
            </div>
        </div>
    );
}

export default function VerifyPage() {
    return (
        <Suspense
            fallback={
                <div className="flex flex-col min-h-full items-center justify-center">
                    <Loader2 className="w-8 h-8 animate-spin text-brand-green" />
                </div>
            }
        >
            <VerifyContent />
        </Suspense>
    );
}
