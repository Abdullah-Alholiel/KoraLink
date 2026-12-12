'use client';

import { useLocale, useTranslations } from 'next-intl';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Activity, Loader2, Mail, Phone, ShieldAlert } from 'lucide-react';
import { api, apiErrorToMessage, defaultRoute, setToken } from '@/lib/api';
import { useOnline } from '@/lib/use-online';
import { useHealthSignals } from '@/lib/use-health-signals';
import { Turnstile } from '@/components/auth/Turnstile';

// Card 3 (post-cutover brief 2026-11-29): the dev-login shortcut is gated by
// a BUILD-TIME flag, mirroring the PWA's DevLoginBar gate (P0-7). When
// NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR=true is baked at build time, the button
// and the /auth/dev-login call become a dead branch that the minifier drops
// from the bundle — a production console must not even ship the control.
// Staging builds leave the flag unset and keep the button. A runtime-only
// gate is not enough (and a NODE_ENV gate is wrong here: staging runs
// NODE_ENV=production and must keep dev sign-in).
const DEV_LOGIN_DISABLED =
  process.env.NEXT_PUBLIC_DISABLE_DEV_LOGIN_BAR === 'true';

type LoginChannel = 'phone' | 'email';

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export default function LoginPage() {
  const t = useTranslations('hq');
  const tr = useTranslations();
  const locale = useLocale();
  const router = useRouter();
  const online = useOnline();
  // t_2b34eebe: the default tab is UNDECIDED (null) until the /health signal
  // settles — the same no-flash contract as the player login (t_73b5b0dd).
  // A no-SMS environment must never flash the phone form before Email wins.
  const [channel, setChannel] = useState<LoginChannel | null>(null);
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [otpSent, setOtpSent] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // ── t_5b44559a (admin prod login): Cloudflare Turnstile. The widget mounts
  // ONLY when the API advertises it armed via /health (single enablement
  // signal, same as the player app); submit stays disabled until a fresh
  // token exists (single-use tokens — expiry resets the state to null via
  // the widget's expired-callback). Tokens ride BOTH send paths.
  //
  // t_2b34eebe (owner, 2026-12-03): the SAME single /health fetch now also
  // carries `sms.enabled` — when the environment cannot deliver SMS codes,
  // the console login OPENS on Email (both tabs stay; admins may have SMS
  // later). smsEnabled null (unreachable/older API) keeps the phone default.
  const healthSignals = useHealthSignals();
  const turnstileStatus = healthSignals.turnstile;
  const turnstileArmed = turnstileStatus?.enabled === true && !!turnstileStatus.siteKey;
  const [turnstileToken, setTurnstileToken] = useState<string | null>(null);
  // The default-tab decision (PR-Agent r1+r2):
  //  - sms.enabled === false ALWAYS clamps to Email — latched at the FIRST
  //    such settlement (decidedRef) so a deliberate later Phone tap stands
  //    (the brief keeps both tabs; the clamp never re-runs on channel
  //    changes). This also clamps a Phone tap made before the signal
  //    answered (claude-r3 rule: never stranded on a dead phone tab), and
  //    it re-applies to an offline-loaded page whose FIRST settlement was
  //    undecided→phone but whose connectivity-return probe then answered
  //    sms:false (r2: the provisional phone default must not survive).
  //  - Otherwise (sms true / unreachable / older API): fill the undecided
  //    default with phone ONCE — today's behavior, never latched, so a
  //    later sms:false answer can still win.
  const decidedRef = useRef(false);
  useEffect(() => {
    if (!healthSignals.settled) return;
    if (healthSignals.smsEnabled === false) {
      if (!decidedRef.current) {
        decidedRef.current = true;
        setChannel('email');
      }
    } else if (!decidedRef.current && channel === null) {
      setChannel('phone');
    }
  }, [channel, healthSignals.settled, healthSignals.smsEnabled]);

  // Surface the "players have no console" redirect reason as a banner.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    if (params.get('error') === 'player') {
      setError(t('playerRedirect'));
    }
  }, [t]);

  // Offline notice is COMPUTED, not latched into `error`: it shows while the
  // browser is offline and clears on its own when connectivity returns.
  const shownError = online ? error : t('offlineNotice');

  // Switching channel resets the per-channel step state (identifier text is
  // kept so a mistyped attempt on one tab survives the round-trip).
  function switchChannel(next: LoginChannel) {
    if (next === channel) return;
    setChannel(next);
    setOtpSent(false);
    setCode('');
    setError(null);
  }

  /** A consumed/failed captcha token must never be replayed — reset so the
   * widget issues a fresh one (F1 contract, mirrors the player login). */
  function resetTurnstileToken() {
    setTurnstileToken(null);
  }

  /** Send-button guard: armed captcha without a fresh token blocks the send
   * (the widget is the only thing that can produce one). */
  const sendBlocked = !online || loading || (turnstileArmed && !turnstileToken);

  async function handleDevLogin() {
    if (!online) return; // nothing is sent offline; the notice is computed below
    setLoading(true);
    setError(null);
    try {
      const res = await api.post<{ token: string }>('/auth/dev-login', { phone, surface: 'ops' });
      setToken(res.token);
      router.replace(defaultRoute());
    } catch (e) {
      setError(apiErrorToMessage(e, tr));
    } finally {
      setLoading(false);
    }
  }

  async function handleSendOtp() {
    if (!online) return; // nothing is sent offline; the notice is computed below
    setLoading(true);
    setError(null);
    try {
      // t_5b44559a: turnstileToken rides when the API arms the widget —
      // armed deployments 400 CAPTCHA_REQUIRED without it.
      await api.post('/auth/send-otp', {
        phone,
        ...(turnstileToken ? { turnstileToken } : {}),
      });
      setOtpSent(true);
    } catch (e) {
      if (turnstileArmed) resetTurnstileToken();
      setError(apiErrorToMessage(e, tr));
    } finally {
      setLoading(false);
    }
  }

  async function handleSendEmailOtp() {
    if (!online) return;
    if (!EMAIL_RE.test(email.trim())) {
      setError(t('loginInvalidEmail'));
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await api.post('/auth/email/send-otp', {
        email: email.trim().toLowerCase(),
        ...(turnstileToken ? { turnstileToken } : {}),
      });
      setOtpSent(true);
    } catch (e) {
      if (turnstileArmed) resetTurnstileToken();
      setError(apiErrorToMessage(e, tr));
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyPhoneOtp() {
    if (!online) return;
    setLoading(true);
    setError(null);
    try {
      const res = await api.post<{ token?: string }>('/auth/verify-otp', { phone, code, surface: 'ops', responseToken: true });
      if (res.token) {
        setToken(res.token);
        router.replace(defaultRoute());
      } else {
        setError(t('otpNoToken'));
      }
    } catch (e) {
      setError(apiErrorToMessage(e, tr));
    } finally {
      setLoading(false);
    }
  }

  async function handleVerifyEmailOtp() {
    if (!online) return;
    setLoading(true);
    setError(null);
    try {
      // Same ops surface + opt-in responseToken as the phone path — the JWT
      // carries the role claim and defaultRoute() routes by it. The API's
      // ops role gate (assertSurfaceRole) 403s OPS_ROLE_REQUIRED for
      // accounts without Admin/VenueOwner — surfaced as dedicated copy.
      const res = await api.post<{ token?: string }>('/auth/email/verify-otp', { email: email.trim().toLowerCase(), code, surface: 'ops', responseToken: true });
      if (res.token) {
        setToken(res.token);
        router.replace(defaultRoute());
      } else {
        setError(t('otpNoToken'));
      }
    } catch (e) {
      setError(apiErrorToMessage(e, tr));
    } finally {
      setLoading(false);
    }
  }

  const codeReady = code.length === 6;

  return (
    <div className="flex min-h-screen items-center justify-center bg-gray-900 p-4">
      <div className="w-full max-w-sm rounded-2xl bg-white p-8 shadow-xl">
        <div className="mb-6 flex items-center gap-2">
          <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-brand-600">
            <Activity className="h-6 w-6 text-white" />
          </div>
          <div>
            <div className="text-lg font-semibold text-gray-900">KoraLink</div>
            <div className="text-xs text-gray-500">{t('loginTitle')}</div>
          </div>
        </div>

        {/* Channel tabs — phone stays the staging default (dev-login + SMS
            live there); prod falls back to the email tab via the SMS copy.
            t_2b34eebe: while the /health signal is unsettled the tabs and
            forms do NOT render at all (channel-neutral skeleton) — a no-SMS
            environment never flashes the phone form before Email wins. */}
        {channel === null ? (
          <div
            data-testid="login-channel-skeleton"
            aria-hidden="true"
            className="mb-4 h-9 rounded-lg bg-gray-100 animate-pulse"
          />
        ) : (
        <>
        <div className="mb-4 grid grid-cols-2 gap-1 rounded-lg bg-gray-100 p-1" role="tablist" aria-label={t('loginTitle')}>
          <button
            type="button"
            role="tab"
            aria-selected={channel === 'phone'}
            onClick={() => switchChannel('phone')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium ${
              channel === 'phone'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Phone className="h-3.5 w-3.5" />
            {t('loginTabPhone')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={channel === 'email'}
            onClick={() => switchChannel('email')}
            className={`flex items-center justify-center gap-1.5 rounded-md px-3 py-1.5 text-sm font-medium ${
              channel === 'email'
                ? 'bg-white text-gray-900 shadow-sm'
                : 'text-gray-500 hover:text-gray-700'
            }`}
          >
            <Mail className="h-3.5 w-3.5" />
            {t('loginTabEmail')}
          </button>
        </div>

        {channel === 'phone' ? (
          <>
            <label htmlFor="login-phone" className="mb-1 block text-sm font-medium text-gray-700">{t('phoneNumber')}</label>
            <input
              id="login-phone"
              value={phone}
              onChange={(e) => setPhone(e.target.value)}
              className="mb-4 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              placeholder="+9665XXXXXXXX"
              inputMode="tel"
              autoComplete="tel"
            />

            {!otpSent ? (
              <div className="space-y-2">
                {!DEV_LOGIN_DISABLED && (
                  <button
                    onClick={handleDevLogin}
                    disabled={!online || loading}
                    className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                  >
                    {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                    Sign in (dev)
                  </button>
                )}
                <button
                  onClick={handleSendOtp}
                  disabled={sendBlocked}
                  className="flex w-full items-center justify-center gap-2 rounded-lg border border-gray-300 px-3 py-2 text-sm font-medium text-gray-700 hover:bg-gray-50 disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('loginSendSms')}
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm tracking-widest focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  placeholder={t('loginCodePlaceholder')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                />
                <button
                  onClick={handleVerifyPhoneOtp}
                  disabled={!online || loading || !codeReady}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('loginVerify')}
                </button>
              </div>
            )}
          </>
        ) : (
          <>
            <label htmlFor="login-email" className="mb-1 block text-sm font-medium text-gray-700">{t('loginEmail')}</label>
            <input
              id="login-email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              className="mb-4 w-full rounded-lg border border-gray-300 px-3 py-2 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
              placeholder={t('loginEmailPlaceholder')}
              inputMode="email"
              autoComplete="email"
            />

            {!otpSent ? (
              <div className="space-y-2">
                <button
                  onClick={handleSendEmailOtp}
                  disabled={sendBlocked}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('loginSendCode')}
                </button>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="rounded-lg bg-brand-50 px-3 py-2 text-xs text-brand-700">{t('loginCodeSent')}</p>
                <input
                  value={code}
                  onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                  className="w-full rounded-lg border border-gray-300 px-3 py-2 text-sm tracking-widest focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500"
                  placeholder={t('loginCodePlaceholder')}
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                />
                <button
                  onClick={handleVerifyEmailOtp}
                  disabled={!online || loading || !codeReady}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-brand-600 px-3 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                >
                  {loading && <Loader2 className="h-4 w-4 animate-spin" />}
                  {t('loginVerify')}
                </button>
              </div>
            )}
          </>
        )}
        </>
        )}

        {/* Turnstile widget — mounts ONLY when /health advertises the flag
            armed + keyed (t_5b44559a). Sits between the channel form and the
            error slot; both send paths carry the token when armed. */}
        {turnstileArmed && turnstileStatus?.siteKey && (
          <Turnstile
            siteKey={turnstileStatus.siteKey}
            language={locale === 'ar' ? 'ar' : 'en'}
            onToken={setTurnstileToken}
          />
        )}
        {turnstileArmed && !turnstileToken && (
          <p className="mt-1 text-center text-xs text-gray-400">{t('loginTurnstileHint')}</p>
        )}

        {shownError && (
          <p role="alert" className="mt-4 rounded-lg bg-red-50 px-3 py-2 text-sm text-red-600">{shownError}</p>
        )}

        <div className="mt-6 rounded-lg bg-gray-50 px-3 py-2.5 text-xs leading-relaxed text-gray-500">
          <div className="mb-1 flex items-center gap-1.5 font-semibold text-gray-700">
            <ShieldAlert className="h-3.5 w-3.5" /> {t('loginRolesTitle')}
          </div>
          <div>
            <span className="font-medium text-gray-700">Admin</span> — HQ console (users, matches, disputes, money)
          </div>
          <div>
            <span className="font-medium text-gray-700">{t('roleVenueOwner')}</span> — partner portal (venues, pitches, earnings)
          </div>
          <div className="mt-1 text-gray-400">{t('playersSignInNote')}</div>
        </div>
      </div>
    </div>
  );
}
