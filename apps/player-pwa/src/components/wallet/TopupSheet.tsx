'use client';

/**
 * P0-2 (run #169) — Moyasar hosted payment form inside a bottom sheet.
 *
 * Card data NEVER touches KoraLink: the form library (moyasar-payment-form,
 * loaded from the CDN at submit time) tokenizes directly browser→api.moyasar.com.
 * Server legs: POST /wallet/topup/intent pins the amount BEFORE the form
 * initializes; POST /wallet/topup/verify credits after `on_completed` hands us
 * the payment id (server re-fetches the payment — client events are hints).
 *
 * 3DS: frictionless cards complete in-place via on_completed; challenge flows
 * full-page-redirect to /<locale>/wallet/topup/callback, which re-verifies.
 *
 * The library + stylesheet are SELF-HOSTED from /vendor/moyasar/
 * (moyasar-payment-form@2.3.0 via npm, SRI-pinned): the CDN era loaded only
 * the script while the page CSP is `style-src 'self'` — the CDN stylesheet
 * could never load and the form rendered unstyled (bare pink error block,
 * invisible pay button). Same-origin keeps the CSP tight.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations, useLocale } from 'next-intl';
import { AlertTriangle, CreditCard, ShieldCheck } from 'lucide-react';

import BottomSheet from '@/components/layout/BottomSheet';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { uuid } from '@/lib/uuid';
import { classifyError, errorKey } from '@/lib/error-classify';
import { trackEvent, captureError } from '@/providers/ObservabilityProvider';
import {
  useCreateTopupIntent,
  useVerifyTopup,
  type TopupIntentResponse,
} from '@/hooks/useTopup';
import { TOPUP_INTENT_SESSION_KEY, TOPUP_PAYMENT_SESSION_KEY } from '@/lib/topup';
import { isTerminalTopupDecline } from '@/lib/topup-callback-messages';
import {
  MOYASAR_SCRIPT_URL,
  MOYASAR_SCRIPT_INTEGRITY,
  MOYASAR_CSS_URL,
  MOYASAR_CSS_INTEGRITY,
} from '@/lib/topup';
// P2-289 (run #180): presets + validation live in the SHARED domain module
// (the legacy dummy sheet that also used it was removed in P2-331).
import { presetsWithinBounds, validateTopupAmount } from '@/lib/topup-amount';
import { formatCount } from '@/lib/format';

/** Minimal shape of the CDN-loaded form library (docs.moyasar.com contract;
 * the runtime also accepts a live Element for `element` — verified in the
 * shipped bundle: `!(element instanceof Element)` rejection only fires when
 * NEITHER a string nor an Element is passed). */
interface MoyasarFormApi {
  init(config: {
    element: string | HTMLElement;
    amount: number;
    currency: string;
    description: string;
    publishable_api_key: string;
    callback_url: string;
    supported_networks: string[];
    methods: string[];
    // moyasar-payment-form >=2.x REJECTS non-async callbacks at init ("On completed must be a
    // promise based callback") — the type is Promise-only so a sync handler cannot compile.
    on_completed: (payment: { id: string; status: string; amount: number; source?: { message?: string | null } | null }) => Promise<void>;
    // Same async-only validation applies to on_failure ("On failure must be a
    // promise based callback") — declined/errored payments arrive here.
    on_failure: (payment: { id?: string; status?: string; source?: { message?: string | null } | null }) => Promise<void>;
  }): void;
}

declare global {
  interface Window {
    Moyasar?: MoyasarFormApi;
  }
}

const FORM_CDN = MOYASAR_SCRIPT_URL;
const FORM_CSS_URL = MOYASAR_CSS_URL;
// P2-289 (run #180): quick amounts live in lib/topup-amount.ts (TOPUP_QUICK_AMOUNTS).

/**
 * Run #208 D4 (owner brief Part 1 defect #4b): theme the Moyasar card form to
 * the app's brand. The vendored stylesheet paints the pay button purple
 * (`div#mysr .bg-primary` → rgb(118 141 255)!important); this override —
 * appended to <head> AFTER the vendor link, equal specificity so document
 * order wins — repaints it brand-green. Hover/focus stay coherent. Scoped
 * under div#mysr so nothing else is touched.
 */
const MOYASAR_BRAND_OVERRIDES_ID = 'moyasar-brand-overrides';
const BRAND_OVERRIDES = [
  // The pay button (vendor: .bg-primary). Hover stays vendor-styled —
  // inventing a hover override against an unverified class = dead CSS.
  'div#mysr .bg-primary{background-color:#254132 !important}',
].join('\n');

/** Idempotently ensure the vendored Moyasar stylesheet is in the document. */
function ensureMoyasarStylesheet(): void {
  if (document.querySelector(`link[href="${FORM_CSS_URL}"]`)) return;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = FORM_CSS_URL;
  // setAttribute (not the IDL property): jsdom does not reflect `.integrity`,
  // and the attribute is what SRI reads in every browser.
  link.setAttribute('integrity', MOYASAR_CSS_INTEGRITY);
  link.crossOrigin = 'anonymous';
  document.head.appendChild(link);
  // D4: brand overrides ride the same idempotent gate — inserted after the
  // vendor link so document order (not !important escalation) decides.
  if (!document.getElementById(MOYASAR_BRAND_OVERRIDES_ID)) {
    const style = document.createElement('style');
    style.id = MOYASAR_BRAND_OVERRIDES_ID;
    style.textContent = BRAND_OVERRIDES;
    document.head.appendChild(style);
  }
}

function loadMoyasarScript(): Promise<MoyasarFormApi> {
  return new Promise((resolve, reject) => {
    if (window.Moyasar) return resolve(window.Moyasar);
    const existing = document.querySelector<HTMLScriptElement>(`script[src="${FORM_CDN}"]`);
    const onLoad = () => {
      if (window.Moyasar) resolve(window.Moyasar);
      else reject(new Error('Moyasar form loaded but global is missing'));
    };
    if (existing) {
      existing.addEventListener('load', onLoad);
      existing.addEventListener('error', () => reject(new Error('Failed to load the payment form')));
      return;
    }
    const script = document.createElement('script');
    script.src = FORM_CDN;
    // setAttribute (not the IDL property): jsdom does not reflect `.integrity`,
    // and the attribute is what SRI reads in every browser.
    script.setAttribute('integrity', MOYASAR_SCRIPT_INTEGRITY);
    script.crossOrigin = 'anonymous';
    script.async = true;
    script.addEventListener('load', onLoad);
    script.addEventListener('error', () => reject(new Error('Failed to load the payment form')));
    document.body.appendChild(script);
  });
}

interface TopupSheetProps {
  isOpen: boolean;
  onClose: () => void;
  onCredited?: () => void;
  minAmount: number;
  maxAmount: number;
  /**
   * P2-331 (run #197): server top-up flag (GET /wallet/topup/config `enabled`).
   * - `false`  → the server flag is OFF: renders the localized "top-up
   *              unavailable" notice instead of the payment form — this sheet
   *              is the ONLY top-up surface now that the legacy dummy
   *              self-credit modal is gone.
   * - `'loading'` → config request still in flight: neutral notice, NO
   *              unavailable claim (PR-Agent r1 MINOR — an enabled server must
   *              never read as disabled while its config loads).
   * - `'error'` → config request failed: classified copy + Try-again wired to
   *              `refetchConfig`, never a false "unavailable" state.
   * Defaults to `true`.
   */
  enabled?: boolean | 'loading' | 'error';
  /** Refetch for the config query — wired to Try-again when enabled='error'. */
  refetchConfig?: () => void;
  /** Config-query error (enabled='error' branch classifies + shows it). */
  topupConfigError?: unknown;
}

export default function TopupSheet({
  isOpen,
  onClose,
  onCredited,
  minAmount,
  maxAmount,
  enabled = true,
  refetchConfig,
  topupConfigError,
}: TopupSheetProps) {
  const t = useTranslations();
  // P2-257b follow-up (run #194, Reviewer B): next-intl's useLocale() is the
  // provider-correct locale source (the pathname-split it replaces is the
  // exact defect class PaymentSheet fixed in run #193); numeral standard
  // routes ALL money renders through format helpers.
  const locale = useLocale() as 'ar' | 'en';
  const isOnline = useOnlineStatus();
  const createIntent = useCreateTopupIntent();
  const verifyTopup = useVerifyTopup();

  const [amount, setAmount] = useState<string>('');
  const [error, setError] = useState<string | null>(null);
  const [stage, setStage] = useState<'form' | 'form-loading' | 'paying'>('form');
  // P2-331 r4 (PR-Agent r3 MINOR): once a payment flow has STARTED, a config
  // load/error must NEVER swap the sheet body away — that would unmount the
  // recovery block + injected form host for a charged-but-unverified payment.
  // The degraded states only own the sheet BEFORE the flow starts.
  const [flowStarted, setFlowStarted] = useState(false);
  /** PR-Agent r1 IMPORTANT: a failed verify keeps the charged payment's ids visible with a retry. */
  const [pendingPayment, setPendingPayment] = useState<{ paymentId: string; intentId: string } | null>(null);
  const intentRef = useRef<TopupIntentResponse | null>(null);
  const formHostRef = useRef<HTMLDivElement | null>(null);

  const reset = useCallback(() => {
    setAmount('');
    setError(null);
    setStage('form');
    setPendingPayment(null);
    intentRef.current = null;
    setFlowStarted(false);
    if (formHostRef.current) formHostRef.current.innerHTML = '';
  }, []);

  /**
   * Shared verify runner (recovery retry AND the on_completed path AND the
   * sheet-open auto-verify). 2026-11-13 owner finding: a credited intent used
   * to keep showing "payment confirmation in progress … retry confirmation"
   * forever — the restore-on-open effect restored the ids but never VERIFIED
   * them. Now a restored pair is verified automatically; the manual button
   * stays only for a failed attempt (network down etc).
   *
   * LATEST-REF PATTERN — runVerify is created ONCE and reads the live
   * mutation/handlers through refs. The restore-on-open effect depends on
   * runVerify; react-query hands a FRESH mutation object every render, so
   * depending on it directly re-fired the effect after each setPendingPayment
   * render → set → re-render loop (the suite hung to timeout live). Same
   * class as the §26 stale-snapshot rules: never let a per-render identity
   * into an effect that writes state.
   */
  const verifyRef = useRef(verifyTopup);
  verifyRef.current = verifyTopup;
  const handlersRef = useRef({ locale, onClose, onCredited, t });
  handlersRef.current = { locale, onClose, onCredited, t };
  const runVerify = useCallback(
    (paymentId: string, intentId: string, via: 'completed' | 'recovery' | 'restored') => {
      const { locale: l, onClose: close, onCredited: credited, t: tr } = handlersRef.current;
      verifyRef.current.mutate(
        { paymentId, intentId },
        {
          onSuccess: (res) => {
            trackEvent('topup_completed', {
              amountSar: res.amountSar,
              alreadyCredited: res.alreadyCredited,
              via,
              locale: l,
            });
            window.sessionStorage.removeItem(TOPUP_PAYMENT_SESSION_KEY);
            window.sessionStorage.removeItem(TOPUP_INTENT_SESSION_KEY);
            setPendingPayment(null);
            credited?.();
            close();
          },
          onError: (err: unknown) => {
            captureError(err, { area: via === 'recovery' ? 'wallet-topup-verify-retry' : 'wallet-topup-verify' });
            // t_eadbc741 (D1/D3): a provider-TERMINAL decline can never verify
            // on retry — drop the recovery block entirely, show the declined
            // copy, and put the player back on the amount form to start a
            // fresh intent with another card. The stale session pair is
            // cleared so the restore-on-open path can never resurrect a
            // payment Moyasar already reported failed.
            if (isTerminalTopupDecline(err)) {
              window.sessionStorage.removeItem(TOPUP_PAYMENT_SESSION_KEY);
              window.sessionStorage.removeItem(TOPUP_INTENT_SESSION_KEY);
              setPendingPayment(null);
              setError(tr('wallet.topup.declined'));
              setStage('form');
              return;
            }
            // The sheet may be closed mid-flow (isOpen=false renders null but
            // stays mounted) — the ids stay persisted, so the recovery block
            // is restored (and re-verified) on the next open.
            setPendingPayment({ paymentId, intentId });
            setError(tr(errorKey(classifyError(err))));
            setStage('paying');
          },
        },
      );
    },
    [],
  );

  const retryVerify = useCallback(() => {
    if (!pendingPayment) return;
    setError(null);
    runVerify(pendingPayment.paymentId, pendingPayment.intentId, 'recovery');
  }, [pendingPayment, runVerify]);

  useEffect(() => {
    if (!isOpen) reset();
  }, [isOpen, reset]);

  // PR-Agent r3 IMPORTANT: mid-flow close recovery. A late on_completed (or a
  // verify failure) persists the charged payment's ids to sessionStorage even
  // when the sheet was closed; on the next open, restore the recovery block
  // and verify AUTOMATICALLY (success paths clear the keys themselves). A
  // credited pair thus confirms on open — the stale "retry confirmation"
  // block the owner saw after the reconcile sweep had already credited the
  // wallet is gone; a genuinely unverified pair re-runs the server verify.
  // autoVerifiedRef guards StrictMode's double effect-fire.
  const autoVerifiedRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    const paymentId = window.sessionStorage.getItem(TOPUP_PAYMENT_SESSION_KEY);
    const intentId = window.sessionStorage.getItem(TOPUP_INTENT_SESSION_KEY);
    if (!paymentId || !intentId || intentRef.current) return;
    const pairKey = `${paymentId}:${intentId}`;
    setFlowStarted(true);
    if (autoVerifiedRef.current === pairKey) {
      // Already auto-verified this pair and it failed — manual retry only.
      setPendingPayment({ paymentId, intentId });
      setStage('paying');
      return;
    }
    autoVerifiedRef.current = pairKey;
    setStage('paying');
    runVerify(paymentId, intentId, 'restored');
  }, [isOpen, runVerify]);

  useEffect(() => {
    if (!isOnline && stage !== 'form') setError(t('wallet.topup.offlineNote'));
  }, [isOnline, stage, t]);

  const startPayment = useCallback(async () => {
    setError(null);
    if (!isOnline) {
      setError(t('wallet.topup.offlineNote'));
      return;
    }
    const parsed = Number(amount);
    // P2-289 (run #180): shared validator — same verdict semantics as the
    // legacy sheet; any non-ok verdict shows the interpolated bounds copy.
    if (validateTopupAmount(amount, minAmount, maxAmount) !== 'ok') {
      setError(t('wallet.topup.invalidAmount', { min: minAmount, max: maxAmount }));
      return;
    }
    setFlowStarted(true);
    setStage('form-loading');
    try {
      setPendingPayment(null);
      const intentRes = await createIntent.mutateAsync({
        amountSar: parsed,
        idempotencyKey: uuid(),
      });
      intentRef.current = intentRes;
      // The 3DS redirect boots a fresh page — the intent id must survive the
      // round-trip (same tab), or the callback can never prove ownership.
      window.sessionStorage.setItem(TOPUP_INTENT_SESSION_KEY, intentRes.intent.id);
      trackEvent('topup_intent_created', { amountSar: parsed, locale });

      // The stylesheet must exist BEFORE Moyasar renders (it builds the form
      // DOM synchronously at init); the link idempotently no-ops if present.
      ensureMoyasarStylesheet();
      const Moyasar = await loadMoyasarScript();
      if (!formHostRef.current) throw new Error('form host missing');
      formHostRef.current.innerHTML = '';
      const host = document.createElement('div');
      host.className = 'mysr-form';
      formHostRef.current.appendChild(host);

      Moyasar.init({
        element: host,
        amount: intentRes.intent.amount_halalas,
        currency: 'SAR',
        description: `wallet-topup:${intentRes.intent.id}`,
        publishable_api_key: intentRes.publishableKey,
        callback_url: `${window.location.origin}/${locale}/wallet/topup/callback`,
        supported_networks: ['visa', 'mastercard', 'mada', 'unionpay'],
        methods: ['creditcard'],
        // MUST be `async`: the Moyasar form validates callbacks with
        // constructor.name === 'AsyncFunction' || toString().startsWith('async') and refuses
        // to render otherwise ("Form configuration issue"). Found in the first real sandbox
        // top-up on staging (2026-11-13); the jsdom specs stub init and could not see it.
        on_completed: async (payment) => {
          // PR-Agent r3 IMPORTANT: capture the ids in CLOSURE, not via
          // intentRef — a user closing the sheet mid-'paying' nulls intentRef
          // (reset()), but a frictionless charge still completes later; the
          // persist-first write below must still run with the right intent.
          const closedIntent = intentRef.current;
          if (!closedIntent) return;
          setStage('paying');
          // Persist BEFORE verifying: a charged payment must never become
          // unrecoverable (recovery block + session survive reloads).
          window.sessionStorage.setItem(TOPUP_INTENT_SESSION_KEY, closedIntent.intent.id);
          window.sessionStorage.setItem(TOPUP_PAYMENT_SESSION_KEY, payment.id);
          runVerify(payment.id, closedIntent.intent.id, 'completed');
        },
        // Same async-only contract as on_completed. A declined/errored
        // payment (or the card XHR failing entirely, e.g. DNS/connectivity)
        // must surface a LOCALIZED error with the sheet usable again —
        // never the form library's crash or a silent dead form (the 2026-11-13
        // owner session saw TypeError: Failed to fetch + a form-library crash).
        on_failure: async () => {
          captureError(new Error('moyasar form reported failure'), { area: 'wallet-topup-form' });
          // The ids were never persisted here: a failed payment did not
          // charge the card (server confirms truth on verify if it did).
          window.sessionStorage.removeItem(TOPUP_PAYMENT_SESSION_KEY);
          setStage('form');
          setError(t('wallet.topup.paymentFailed'));
        },
      });
      setStage('paying');
    } catch (err) {
      captureError(err, { area: 'wallet-topup-intent' });
      setError(t(errorKey(classifyError(err))));
      setStage('form');
    }
    // runVerify is a useCallback with stable dependencies (t/locale/onClose/
    // onCredited/verifyTopup); createIntent.mutateAsync identity is stable
    // across renders (react-query mutation object).
  }, [amount, createIntent, isOnline, locale, maxAmount, minAmount, onClose, onCredited, runVerify, t]);

  if (!isOpen) return null;

  const showFormStage = stage !== 'form';

  return (
    <BottomSheet open={isOpen} onClose={onClose} maxHeightClass="max-h-[85dvh]">
      <div className="flex justify-center pt-3 pb-1 flex-shrink-0">
        <div className="w-10 h-1 rounded-full bg-gray-300" />
      </div>

      <div className="flex items-center px-5 pb-3 relative flex-shrink-0">
        <button
          onClick={onClose}
          aria-label={t('common.close')}
          className="w-9 h-9 min-h-hit min-w-hit flex items-center justify-center rounded-full hover:bg-gray-50"
        >
          <span aria-hidden className="text-xl text-brand-black leading-none">×</span>
        </button>
        <h2 className="text-lg font-bold text-brand-black absolute left-1/2 -translate-x-1/2">
          {t('wallet.topup.title')}
        </h2>
      </div>

      {/* P2-331 (run #197, PR-Agent r2): the unavailable notice ONLY when the
          server flag is explicitly off. Loading → neutral notice (an enabled
          server must never read as disabled); error → classified copy +
          retry. r4: degraded states only own the sheet BEFORE a payment flow
          has started — mid-flow config failures never unmount the recovery
          block or the injected form host. */}

      {enabled === 'error' && !flowStarted && (
        <div className="px-5 pb-6 flex-shrink-0">
          <div role="status" data-testid="topup-config-error" className="text-center">
            <p className="text-sm text-brand-red">
              {t(errorKey(classifyError(topupConfigError)))}
            </p>
            <button
              type="button"
              onClick={() => refetchConfig?.()}
              className="mt-2 rounded-full bg-brand-black px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
            >
              {t('common.retry')}
            </button>
          </div>
        </div>
      )}

      {enabled === 'loading' && !flowStarted && (
        <div className="px-5 pb-6 flex-shrink-0">
          <div
            role="status"
            data-testid="topup-config-loading"
            aria-busy="true"
            className="rounded-xl bg-gray-50 px-3 py-3 text-center"
          >
            <p className="text-sm text-gray-500">{t('common.loading')}</p>
          </div>
        </div>
      )}

      {(enabled === false && !flowStarted) && (
        <div className="px-5 pb-6 flex-shrink-0">
          <div
            role="status"
            data-testid="topup-disabled-notice"
            className="flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-3"
          >
            <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 flex-shrink-0" aria-hidden />
            <p className="text-sm text-amber-800">{t('wallet.topupDisabled')}</p>
          </div>
        </div>
      )}

      {(enabled === true || flowStarted) && (
      <>
      {/* PR-Agent r2 IMPORTANT: stage-INDEPENDENT recovery — verify failure
          leaves stage='paying', so the retry block must live outside the
          stage switch or a charged-but-unverified payment never sees it. */}
      {pendingPayment && (
        <div role="status" className="mx-5 mb-3 rounded-xl bg-amber-50 px-3 py-2.5 flex-shrink-0">
          <p className="text-xs font-medium text-amber-800">{t('wallet.topup.recoveryTitle')}</p>
          <p className="mt-1 text-xs leading-snug text-amber-700">{t('wallet.topup.recoveryBody')}</p>
          <button
            type="button"
            onClick={retryVerify}
            disabled={verifyTopup.isPending}
            className="mt-2 w-full rounded-full bg-brand-black py-2.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            {t('wallet.topup.recoveryRetry')}
          </button>
        </div>
      )}

      {!showFormStage && (
        <div className="px-5 pb-2 flex-shrink-0">
          <p className="text-sm text-gray-500 mb-3">{t('wallet.topup.subtitle')}</p>

          {!isOnline && (
            <div role="status" className="mb-3 flex items-start gap-2 rounded-xl bg-amber-50 px-3 py-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 mt-0.5 flex-shrink-0" aria-hidden />
              <p className="text-xs text-amber-700">{t('wallet.topup.offlineNote')}</p>
            </div>
          )}

          <label className="block text-xs font-medium text-gray-500 mb-1.5" htmlFor="topup-amount">
            {t('wallet.topup.amountLabel')}
          </label>
          <input
            id="topup-amount"
            inputMode="decimal"
            value={amount}
            onChange={(e) => {
              setAmount(e.target.value.replace(/[^0-9.]/g, ''));
              setError(null);
            }}
            placeholder="50.00"
            className="w-full rounded-xl border border-gray-200 px-4 py-3 text-base text-brand-black placeholder:text-gray-300 focus:outline-none focus:ring-2 focus:ring-brand-black/10"
          />

          <div className="flex gap-2 mt-2.5" role="group" aria-label={t('wallet.topup.quickAmounts')}>
            {presetsWithinBounds(minAmount, maxAmount).map((qa) => (
              <button
                key={qa}
                type="button"
                aria-pressed={amount === String(qa)}
                onClick={() => {
                  setAmount(String(qa));
                  setError(null);
                }}
                className="flex-1 rounded-full border border-gray-200 py-2 text-sm font-medium text-brand-black hover:bg-gray-50 aria-pressed:bg-brand-black aria-pressed:text-white"
              >
                {formatCount(qa, locale)}
              </button>
            ))}
          </div>

          {error && (
            <div role="status" className="mt-3 rounded-xl bg-red-50 px-3 py-2">
              <p className="text-xs text-red-600">{error}</p>
            </div>
          )}

          <button
            type="button"
            onClick={() => void startPayment()}
            disabled={!isOnline || stage !== 'form' || createIntent.isPending}
            className="mt-4 w-full rounded-full bg-brand-black py-3.5 text-base font-semibold text-white disabled:opacity-40 disabled:cursor-not-allowed"
          >
            <span className="inline-flex items-center justify-center gap-2">
              <CreditCard className="w-4 h-4" aria-hidden />
              {t('wallet.topup.payWithCard')}
            </span>
          </button>

          <p className="mt-3 mb-4 flex items-start justify-center gap-1.5 text-[11px] leading-snug text-gray-400">
            <ShieldCheck className="w-3.5 h-3.5 mt-px flex-shrink-0" aria-hidden />
            {t('wallet.topup.secureNote')}
          </p>
        </div>
      )}

      {showFormStage && (
        <div className="px-5 pb-6 flex-1 overflow-y-auto">
          {stage === 'form-loading' && (
            <div role="status" className="py-10 text-center text-sm text-gray-500">
              {t('wallet.topup.processing')}
            </div>
          )}
          {error && (
            <div role="status" className="mb-3 rounded-xl bg-red-50 px-3 py-2">
              <p className="text-xs text-red-600">{error}</p>
            </div>
          )}
          {/* Always mounted once the flow starts: the library resolves from the
              cache on the microtask queue (2nd top-up in a session), which is
              BEFORE React flushes a mount keyed on intentRef — mounting on the
              stage state (a real re-render) removes the null-host race. */}
          <div ref={formHostRef} data-testid="moyasar-form-host" className={stage === 'form-loading' ? 'hidden' : undefined} />
        </div>
      )}
      </>
      )}
    </BottomSheet>
  );
}
