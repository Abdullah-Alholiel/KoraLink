import { describe, it, expect, beforeEach, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { render, screen, cleanup, act } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';

const state = vi.hoisted(() => ({ key: 'phc_test_key' }));

vi.mock('@/env.mjs', () => ({
  env: {
    get NEXT_PUBLIC_POSTHOG_KEY() {
      return state.key;
    },
    NEXT_PUBLIC_POSTHOG_HOST: 'https://eu.i.posthog.com',
  },
}));

import { ConsentBanner } from '@/components/common/ConsentBanner';
import BottomSheet from '@/components/layout/BottomSheet';
import {
  modalTakeoverOpened,
  modalTakeoverClosed,
  resetModalTakeoversForTest,
} from '@/lib/modal-visibility';

const REPO = resolve(__dirname, '../../..');
const PROBE = readFileSync(resolve(REPO, 'scripts/verify-consent-overlay.mjs'), 'utf8');
const H7_PROBE = readFileSync(resolve(REPO, 'scripts/verify-topup-form.mjs'), 'utf8');
const DEPLOY = readFileSync(resolve(REPO, 'scripts/deploy-staging.sh'), 'utf8');
const BANNER_SRC = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/components/common/ConsentBanner.tsx'), 'utf8');
const SHEET_SRC = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/components/layout/BottomSheet.tsx'), 'utf8');
const INSTALL_SRC = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/components/pwa/InstallPrompt.tsx'), 'utf8');
const GATE_SRC = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/lib/modal-visibility.ts'), 'utf8');

/**
 * t_8f0e96d8 — the consent banner (z-[80]) covered the bottom-sheet CTA
 * (z-[70]) on a fresh device: "Continue to card payment" resolved
 * INTERCEPTED_BY_OVERLAY. The fix is TEMPORAL SEPARATION: while any
 * BottomSheet is open, passive bottom chrome yields (unmounts); it returns
 * when the sheet closes; NOTHING is written to the consent key in between
 * (a fabricated denial is a PDPL defect, not a fix).
 *
 * Pin doctrine (t_b885f07a): every pin must be satisfiable only by CODE.
 * The literals below are code-shaped (operators, call shapes) and were
 * verified absent from the files' comment prose at pin time.
 */
describe('t_8f0e96d8 — consent banner yields to bottom sheets', () => {
  beforeEach(() => {
    cleanup();
    resetModalTakeoversForTest();
    window.localStorage.clear();
    state.key = 'phc_test_key';
  });

  // ── the app-side fix ──────────────────────────────────────────────────

  it('ConsentBanner renders nothing while a modal takeover is open (behavior)', async () => {
    render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <ConsentBanner />
      </NextIntlClientProvider>,
    );
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();

    act(() => modalTakeoverOpened()); // a sheet opened
    expect(screen.queryByTestId('consent-banner')).toBeNull();

    act(() => modalTakeoverClosed()); // the sheet closed
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();
  });

  it('the gate is REF-COUNTED: overlapping sheets keep chrome hidden until the last closes (behavior)', async () => {
    render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <ConsentBanner />
      </NextIntlClientProvider>,
    );
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();

    act(() => { modalTakeoverOpened(); modalTakeoverOpened(); }); // two stacked sheets
    expect(screen.queryByTestId('consent-banner')).toBeNull();

    act(() => modalTakeoverClosed()); // first sheet closed — one still open
    expect(screen.queryByTestId('consent-banner')).toBeNull();

    act(() => modalTakeoverClosed()); // last sheet closed
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();
  });

  it('a stray close never drives the counter negative (behavior)', () => {
    act(() => modalTakeoverClosed()); // close with nothing open
    // The observable contract: a subsequent open still HIDES chrome exactly
    // once (counter was clamped at 0, not -1 which would need two opens).
    render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <ConsentBanner />
      </NextIntlClientProvider>,
    );
    act(() => modalTakeoverOpened());
    expect(screen.queryByTestId('consent-banner')).toBeNull();
    act(() => modalTakeoverClosed());
    expect(screen.queryByTestId('consent-banner')).not.toBeNull();
  });

  it('BottomSheet open → banner yields; sheet unmount → banner returns (integration)', async () => {
    function Harness({ open }: { open: boolean }) {
      return (
        <>
          <NextIntlClientProvider messages={enMessages} locale="en">
            <ConsentBanner />
          </NextIntlClientProvider>
          <BottomSheet open={open} onClose={() => {}}>
            <div>sheet-body</div>
          </BottomSheet>
        </>
      );
    }
    const { rerender, unmount } = render(<Harness open={false} />);
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();

    rerender(<Harness open={true} />);
    act(() => {}); // flush the open effect
    expect(screen.queryByTestId('consent-banner')).toBeNull();

    rerender(<Harness open={false} />);
    act(() => {}); // flush the close cleanup
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();

    // Unmount WITH the sheet open — the cleanup must still fire (no leaked
    // counter: this is the StrictMode / unmount-while-open path).
    rerender(<Harness open={true} />);
    act(() => {});
    expect(screen.queryByTestId('consent-banner')).toBeNull();
    unmount();
    render(
      <NextIntlClientProvider messages={enMessages} locale="en">
        <ConsentBanner />
      </NextIntlClientProvider>,
    );
    expect(await screen.findByTestId('consent-banner')).toBeInTheDocument();
  });

  // ── code pins: the yield cannot regress into a write or a z change ────

  it('the yield writes NOTHING to the consent key (PDPL: no fabricated denial)', () => {
    // ConsentBanner must not touch storage directly — an auto-decline on
    // sheet open would fabricate a decision the player never made. Pinned
    // on CODE shapes (the docblock legitimately SAYS "localStorage"; the
    // prose-proof doctrine forbids matching comments).
    expect(BANNER_SRC).not.toMatch(/localStorage\.(setItem|removeItem)/);
    expect(GATE_SRC).not.toMatch(/localStorage\.(setItem|removeItem)/);
    // The banner's ONLY storage write remains the explicit decide() path
    // (pinned on the call shape — the bare import and docblock mentions
    // cannot match `writeAnalyticsConsent(value)`).
    expect(BANNER_SRC.match(/writeAnalyticsConsent\(value\)/g)?.length).toBe(1);
  });

  it('the z-ladder is UNTOUCHED (the t_b885f07a trade-off pin still holds)', () => {
    // Lowering the banner below the sheet makes the consent buttons
    // unreachable while a sheet is open (measured, rejected); raising the
    // sheet above the banner breaks the same pin from the other side.
    expect(BANNER_SRC).toContain('z-[80]');
    expect(SHEET_SRC).toContain('z-[70]');
  });

  it('the banner yields via the shared gate, not a local reimplementation', () => {
    expect(BANNER_SRC).toContain('useModalTakeoverOpen()');
    expect(BANNER_SRC).toContain('!visible || !portalTarget || sheetOpen');
    // The install banner is the OTHER passive bottom surface — same class.
    expect(INSTALL_SRC).toContain('useModalTakeoverOpen()');
    expect(INSTALL_SRC).toContain('if (sheetOpen) return null;');
  });

  it('BottomSheet is the ONE gate: it announces open and close through the counter', () => {
    expect(SHEET_SRC).toContain('if (!open) return undefined;');
    expect(SHEET_SRC).toContain('modalTakeoverOpened();');
    expect(SHEET_SRC).toContain('return () => modalTakeoverClosed();');
    // The gate must be keyed on `open` (a closed sheet must never open the
    // counter) and the cleanup must be the pairing close.
    expect(SHEET_SRC).toMatch(/\}, \[open\]\);/);
  });

  it('the gate uses useSyncExternalStore with a hydration-safe server snapshot', () => {
    expect(GATE_SRC).toContain('useSyncExternalStore');
    expect(GATE_SRC).toContain('getServerSnapshot');
    expect(GATE_SRC).toContain('openTakeovers += 1');
    expect(GATE_SRC).toContain('Math.max(0, openTakeovers - 1)');
  });

  // ── the fresh-device probe pins ───────────────────────────────────────

  it('both probes agree on the consent key the APP actually reads (no drift)', () => {
    const appKey = 'koralink.analytics-consent.v1';
    const h7Key = H7_PROBE.match(/ANALYTICS_CONSENT_KEY\s*=\s*'([^']+)'/)?.[1];
    const overlayKey = PROBE.match(/ANALYTICS_CONSENT_KEY\s*=\s*'([^']+)'/)?.[1];
    expect(h7Key).toBe(appKey);
    expect(overlayKey).toBe(appKey);
  });

  it('the probe drives the TRUE fresh-device state: the consent key is never seeded in the fresh leg', () => {
    // The fresh context's init script must NOT write the consent key — a
    // seeded key would silently convert the fresh-device probe back into
    // the returning-user probe H7 already covers (the exact blindness).
    expect(PROBE).toContain('DELIBERATELY NO consent key');
    // The ONLY seed of the key in this probe is the RETURNING leg…
    expect(PROBE).toContain('localStorage.setItem(consentKey, consentValue)');
    // …and it is parameterized, so the fresh leg provably cannot hit it.
    expect(PROBE).toContain('SEEDED_CONSENT');
  });

  it('the probe asserts the yield, the hit-test, the click, AND the return', () => {
    // banner unmounted while the sheet is open (the fix's core assertion)
    expect(PROBE).toContain('bannerYieldedWhileSheetOpen');
    // the CTA must be the TOP element at its own centre (elementFromPoint)
    expect(PROBE).toContain('document.elementFromPoint');
    expect(PROBE).toContain('ctaHittable');
    // a real click must land (an interception is exactly the defect class)
    expect(PROBE).toMatch(/ctaClick === 'CLICKED'/);
    // the banner must COME BACK after the sheet closes (temporal, not destructive)
    expect(PROBE).toContain('bannerReturnedAfterSheetClose');
    // the Moyasar form must render after the CTA click
    expect(PROBE).toContain('formRendered');
  });

  it('the probe forbids a fabricated decision (PDPL invariant in the PASS condition)', () => {
    // After the whole fresh flow the consent key must STILL be absent.
    expect(PROBE).toContain('consentUntouchedAfterFreshFlow');
    expect(PROBE).toMatch(/consentKeyAfterFresh === null/);
  });

  it('the probe exercises BOTH locales with real copy', () => {
    expect(PROBE).toMatch(/for \(const locale of \['ar', 'en'\]\)/);
    expect(PROBE).toContain('المتابعة إلى الدفع بالبطاقة');
    expect(PROBE).toContain('Continue to card payment');
    expect(PROBE).toContain("'شحن'");
    expect(PROBE).toContain("'Top Up'");
  });

  it('the probe keeps the exit-code contract: env failure = 2, app defect = 1', () => {
    expect(PROBE).toContain('res.status === 429');
    expect(PROBE).toContain('[env-error]');
    expect(PROBE.match(/process\.exit\(2\)/g)?.length).toBeGreaterThanOrEqual(2);
    expect(PROBE).toContain('failed.every((r) => r.env)');
    // The environment branch must exit 2 BEFORE the app-defect branch exits 1.
    const envExit = PROBE.indexOf('process.exit(2);', PROBE.indexOf('failed.every'));
    const failExit = PROBE.indexOf('process.exit(1);', PROBE.indexOf('failed.every'));
    expect(envExit).toBeGreaterThan(-1);
    expect(failExit).toBeGreaterThan(envExit);
  });

  it('an UNCAUGHT probe crash is an environment error, never a fake FAIL (r1)', () => {
    // node's default exit 1 on an uncaught crash would reach the deploy gate
    // as "the consent flow is broken for real users" — the phantom-verdict
    // class. The last-resort handlers must exist and must route to 2.
    expect(PROBE).toContain("process.on('uncaughtException'");
    expect(PROBE).toContain("process.on('unhandledRejection'");
    const crashGuard = PROBE.indexOf("process.on('uncaughtException'");
    expect(PROBE.slice(crashGuard, crashGuard + 700)).toContain('process.exit(2)');
    // ...and the deploy gate routes crash-class exits to SKIP, not FAIL.
    expect(DEPLOY).toContain('crashed with exit $H9_EXIT');
    expect(DEPLOY).toMatch(/elif \[ "\$H9_EXIT" -eq 1 \]; then[\s\S]*?FAIL\] H9/);
    expect(DEPLOY).toMatch(/elif \[ "\$H9_EXIT" -eq 2 \]; then[\s\S]*?SKIP\] H9/);
  });

  it('the probe captures per-locale screenshots (rendered proof, not prose)', () => {
    expect(PROBE).toContain('consent-overlay-fresh-');
    expect(PROBE).toContain('consent-overlay-return-');
    expect(PROBE).toContain('consent-overlay-returning-');
  });

  // ── deploy wiring: the new check is advisory, H7/H8 stay intact ───────

  it('the deploy gate wires the consent-overlay check as ADVISORY H9', () => {
    expect(DEPLOY).toContain('node scripts/verify-consent-overlay.mjs || H9_EXIT=$?');
    expect(DEPLOY).toContain('[FAIL] H9 consent-overlay');
    // Advisory: a red H9 must never abort the deploy.
    const h9Start = DEPLOY.indexOf('H9_EXIT=0');
    expect(h9Start).toBeGreaterThan(-1);
    const h9Block = DEPLOY.slice(h9Start);
    expect(h9Block).not.toContain('die ');
    expect(h9Block).toContain('verify-consent-overlay.mjs');
  });

  it('the deploy gate keeps H7 and H8 exactly as armed (no silent revert)', () => {
    expect(DEPLOY).toContain('node scripts/verify-topup-form.mjs || H7_EXIT=$?');
    expect(DEPLOY).toContain('check-served-chunks.sh');
    expect(DEPLOY).toContain('publish-standalone.mjs');
  });
});
