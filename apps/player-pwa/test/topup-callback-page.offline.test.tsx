import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';
import en from '../src/messages/en.json';
import ar from '../src/messages/ar.json';

/**
 * P2-379 (run #214) — top-up callback offline-state tripwire.
 * Source pins (legal-sections.test.ts pattern): the page must keep the
 * offline branch, the retry affordance, and the code-first classifier
 * import — removing any of them silently regresses the money surface.
 * t_eadbc741 (D2/D3): the declined state (no dead retry, "Try another
 * card") and the truth-checking fallback copy are pinned too.
 */
const PAGE = readFileSync(
  resolve(__dirname, '../src/app/[locale]/wallet/topup/callback/page.tsx'),
  'utf8',
);

describe('topup callback page — offline state pins (P2-379)', () => {
  it('sources the shared online hook + offline icon', () => {
    expect(PAGE).toContain("from '@/hooks/useOnlineStatus'");
    expect(PAGE).toContain('WifiOff');
  });

  it('renders the dedicated offline copy (never the generic failure line)', () => {
    expect(PAGE).toContain('wallet.topup.callbackOffline');
  });

  it('offers an in-place retry when ids survive (canRetry gate)', () => {
    expect(PAGE).toContain('canRetry');
    expect(PAGE).toContain('retryVerify');
    expect(PAGE).toContain('wallet.topup.recoveryRetry');
  });

  it('PR-Agent r1 races are pinned: offline latch + duplicate-verify guard', () => {
    // The late rejection of the doomed fetch must not clobber the offline
    // state (offlineRef gate inside onError — r3 kept the latch but made it
    // observable: capture, then return) …
    expect(PAGE).toContain('offlineRef.current = true');
    expect(PAGE).toContain('if (offlineRef.current) {');
    // … and the retry button must be inert while a verify is in flight.
    expect(PAGE).toContain('inFlight');
    expect(PAGE).toContain("phase !== 'failed' || inFlight");
  });

  it('classifies failures via the code-first matcher', () => {
    expect(PAGE).toContain("from '@/lib/topup-callback-messages'");
    expect(PAGE).toContain('topupCallbackMessageKey(err)');
    expect(PAGE).toContain('isTerminalTopupDecline(err)');
  });

  it('never clears session ids on offline/failed outcomes (retry stays possible)', () => {
    const clears = PAGE.match(/removeItem\(TOPUP_/g) ?? [];
    expect(clears.length).toBe(2); // success path only
    expect(PAGE).toContain('startedRef.current = false');
  });

  it('back-to-wallet buttons carry localized aria-labels (a11y)', () => {
    // t_eadbc741 (D3): the declined CTA is text-labeled (tryAnotherCard) —
    // PR-Agent r2 WCAG 2.5.3: its visible label IS the accessible name.
    expect((PAGE.match(/backToWalletAria/g) ?? []).length).toBe(2);
  });

  it('declined CTA carries NO aria-label override (WCAG 2.5.3 label-in-name)', () => {
    // The tryAnotherCard button must expose its visible text as the
    // accessible name — an aria-label that says "Back to wallet" over a
    // "Try another card" button lies to screen-reader users. Bounded to the
    // declined button element itself (the sibling back-to-wallet button
    // legitimately keeps its aria-label).
    const start = PAGE.indexOf('{declined && (');
    const end = PAGE.indexOf('</button>', start) + '</button>'.length;
    const declinedButton = PAGE.slice(start, end);
    expect(declinedButton).toContain('tryAnotherCard');
    expect(declinedButton).not.toContain('aria-label');
  });

  it('offline resolutions are observable (PR-Agent r3: analytics + late-rejection capture)', () => {
    // The offline watcher tracks the resolution…
    expect(PAGE).toContain("reason: 'offline'");
    // …and the doomed fetch's late rejection is still captured (state untouched).
    expect(PAGE).toContain('late-rejection-after-offline-resolution');
  });
});

describe('topup callback page — declined state pins (t_eadbc741 D1/D2/D3)', () => {
  it('tracks the terminal-decline state and hides the dead retry behind it', () => {
    expect(PAGE).toContain('setDeclined(isTerminalTopupDecline(err))');
    expect(PAGE).toContain('canRetry && !declined');
    // The decline path renders its own primary CTA.
    expect(PAGE).toContain('wallet.topup.tryAnotherCard');
    // A fresh attempt (retry click) re-arms the state.
    expect(PAGE).toContain('setDeclined(false)');
  });

  it('maps the terminal decline to the DECLINED copy, not the generic line', () => {
    expect(PAGE).toContain('isTerminalTopupDecline');
    // The page never hardcodes the bank-refund sentence anymore.
    expect(PAGE).not.toContain('refunded by your bank');
  });
});

describe('topup callback page — failure HEADING follows the state (t_2b34eebe)', () => {
  it('renders the heading through the state key, never a fixed literal', () => {
    expect(PAGE).toContain('{t(headingKey)}');
    expect(PAGE).not.toContain(">{t('wallet.topup.callbackFailed')}</p>");
    // The generic heading remains ONLY as the unknown-failure default.
    expect(PAGE).toContain("'wallet.topup.callbackFailed'");
  });

  it('decline → "Card declined"; still-confirming → "Confirming your payment"', () => {
    expect(PAGE).toContain(
      "messageKey === 'wallet.topup.declined'\n              ? 'wallet.topup.headingDeclined'",
    );
    expect(PAGE).toContain(
      "messageKey === 'wallet.topup.checking'\n                ? 'wallet.topup.headingConfirming'",
    );
  });

  it('every failure-entry surface resets the heading to the generic (stale-state guard)', () => {
    // PR-Agent r2 (brittle counts): assert the SEMANTIC INVARIANT, not exact
    // source counts — every failure-entry surface that can fire BEFORE or
    // AFTER an earlier attempt's classifier mapping must reset the heading
    // to the generic (unknown) key, so a stale "Card declined" heading can
    // never leak into the offline / missing-context / fresh-attempt states.
    // The one classifier site is the only place a state-specific heading is
    // chosen (declined / confirming / generic fallback).
    const classifierIdx = PAGE.indexOf('const messageKey = topupCallbackMessageKey(err)');
    expect(classifierIdx).toBeGreaterThan(-1);
    for (const anchor of [
      "setFailedKey('wallet.topup.callbackOffline');\n      setHeadingKey('wallet.topup.callbackFailed');",
      "setFailedKey('wallet.topup.callbackRetry');\n      setHeadingKey('wallet.topup.callbackFailed');\n      setPhase('verifying');",
      "setFailedKey('wallet.topup.callbackRetry');\n      // t_2b34eebe: entry surfaces reset the heading to the generic (unknown\n      // state) — the classifier may override it on a later attempt.\n      setHeadingKey('wallet.topup.callbackFailed');",
      "setFailedKey('wallet.topup.callbackRetry');\n    setHeadingKey('wallet.topup.callbackFailed');",
    ]) {
      expect(PAGE).toContain(anchor);
    }
    // The classifier site itself decides among all three headings.
    expect(PAGE.slice(classifierIdx)).toContain('headingDeclined');
    expect(PAGE.slice(classifierIdx)).toContain('headingConfirming');
    expect(PAGE.slice(classifierIdx)).toContain("'wallet.topup.callbackFailed'");
  });

  it('heading keys exist in BOTH locales, non-empty, and differ from their body copy', () => {
    const enTopup = (en as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;
    const arTopup = (ar as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;
    for (const key of ['headingDeclined', 'headingConfirming']) {
      expect(typeof enTopup[key]).toBe('string');
      expect(enTopup[key].length).toBeGreaterThan(0);
      expect(typeof arTopup[key]).toBe('string');
      expect(arTopup[key].length).toBeGreaterThan(0);
    }
    expect(enTopup.headingDeclined).toMatch(/declined/i);
    expect(enTopup.headingConfirming).toMatch(/confirming/i);
    expect(arTopup.headingDeclined).toContain('رفض');
    expect(arTopup.headingConfirming).toContain('تأكيد');
  });
});

describe('topup i18n — offline keys EN+AR parity (P2-379)', () => {
  const enTopup = (en as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;
  const arTopup = (ar as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;

  it('retry CTA key exists in BOTH catalogs (PR-Agent r3 parity ask)', () => {
    for (const cat of [enTopup, arTopup]) {
      expect(typeof cat.recoveryRetry).toBe('string');
      expect(cat.recoveryRetry.length).toBeGreaterThan(0);
    }
  });

  it('callbackOffline + backToWalletAria exist in both locales, non-empty', () => {
    for (const key of ['callbackOffline', 'backToWalletAria']) {
      expect(typeof enTopup[key]).toBe('string');
      expect(enTopup[key].length).toBeGreaterThan(0);
      expect(typeof arTopup[key]).toBe('string');
      expect(arTopup[key].length).toBeGreaterThan(0);
    }
  });

  it('AR offline copy never claims money was taken or credited', () => {
    expect(arTopup.callbackOffline).not.toContain('تم إيداع');
    expect(arTopup.callbackOffline).not.toContain('لم يُخصم');
  });
});

describe('topup i18n — t_eadbc741 keys EN+AR parity + money truth', () => {
  const enTopup = (en as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;
  const arTopup = (ar as unknown as { wallet: { topup: Record<string, string> } }).wallet.topup;

  it('declined / checking / tryAnotherCard exist in BOTH locales, non-empty', () => {
    for (const key of ['declined', 'checking', 'tryAnotherCard']) {
      expect(typeof enTopup[key]).toBe('string');
      expect(enTopup[key].length).toBeGreaterThan(0);
      expect(typeof arTopup[key]).toBe('string');
      expect(arTopup[key].length).toBeGreaterThan(0);
    }
  });

  it('EN copy makes no false bank-refund claim anywhere in the topup catalog', () => {
    // The reconcile sweep CREDITS an unverified paid payment — nothing is
    // ever auto-refunded by the bank. Run #252 (t_eadbc741 residual): the
    // charged-declined copy is NO LONGER exempt — a captured mismatch charge
    // is not auto-refunded either (no Moyasar refund path exists yet —
    // wallet.topup.service.ts:451 'owner-known gap'); the truthful line
    // points at a support refund via the {email} placeholder.
    for (const [key, value] of Object.entries(enTopup)) {
      expect(`${key}: ${value.toLowerCase()}`).not.toContain('refunded by your bank');
    }
  });

  it('charged-declined copy (EN+AR) states the charge truth and the support refund path', () => {
    // What happened (declined) + why the money moved (card was charged) +
    // what to do next (support refund) — error-message standard 2026-09-06,
    // with the single-source support address (D-20261201-01).
    expect(enTopup.callbackChargedDeclined).toMatch(/was charged/i);
    expect(enTopup.callbackChargedDeclined).toContain('{email}');
    expect(enTopup.callbackChargedDeclined.toLowerCase()).not.toContain('automatically');
    expect(arTopup.callbackChargedDeclined).toContain('تم خصم المبلغ');
    expect(arTopup.callbackChargedDeclined).toContain('{email}');
    expect(arTopup.callbackChargedDeclined).not.toContain('تلقائياً من بنكك');
  });

  it('declined copy (EN+AR) never claims money moved and never offers a retry', () => {
    expect(enTopup.declined).toMatch(/declined/i);
    expect(enTopup.declined.toLowerCase()).not.toContain('retry');
    expect(arTopup.declined).toContain('لم يُخصم');
  });

  it('checking copy (EN+AR) states the reconcile credit window', () => {
    expect(enTopup.checking).toMatch(/10 minutes/);
    expect(arTopup.checking).toContain('10 دقائق');
  });
});

describe('topup callback tripwire — matcher module present', () => {
  it('classifier module exists on disk', () => {
    expect(
      existsSync(resolve(__dirname, '../src/lib/topup-callback-messages.ts')),
    ).toBe(true);
  });
});
