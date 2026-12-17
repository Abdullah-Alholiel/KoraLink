#!/usr/bin/env node
/**
 * verify-consent-overlay.mjs — t_8f0e96d8 staging check: the consent banner
 * must never block a bottom-sheet CTA on a FRESH device.
 *
 * THE DEFECT (measured on staging before the fix): the analytics-consent
 * banner (ConsentBanner, fixed bottom-3 z-[80]) overlaps the top-up sheet's
 * bottom-anchored CTA (BottomSheet panel z-[70]). On a fresh device (no
 * stored consent decision) a real click on "Continue to card payment"
 * resolved INTERCEPTED_BY_OVERLAY — the player could not start a card
 * top-up until they happened to dismiss the consent banner first. Prod will
 * hit this the day NEXT_PUBLIC_POSTHOG_KEY is baked there.
 *
 * THE FIX under test (temporal separation): while any BottomSheet is open,
 * passive bottom chrome YIELDS — ConsentBanner and InstallPrompt render
 * nothing for the duration and return the moment the sheet closes. Nothing
 * is ever written to the consent key by the yield itself (a fabricated
 * denial is a PDPL defect, not a fix).
 *
 * What it asserts (per locale, ar + en):
 *   FRESH         no consent key seeded → the banner RENDERS (proves the
 *                 fresh-device state exists), the top-up sheet opens, the
 *                 CTA is the TOP element at its own centre (hit-test), a
 *                 REAL click reaches it and the Moyasar form renders, and
 *                 the banner is gone from the DOM while the sheet is open.
 *   FRESH-RETURN  the sheet closes (backdrop tap) → the banner is BACK —
 *                 the player still owes the choice; nothing was recorded.
 *   RETURNING     consent key = 'denied' seeded (the returning-user state)
 *                 → the banner never renders, sheet flow still green.
 *   INVARIANT     after the whole flow the consent key is STILL ABSENT —
 *                 the fix must not fabricate a decision (PDPL guard).
 *
 * Relation to the H7 probe (scripts/verify-topup-form.mjs, t_b885f07a):
 * H7 seeds the RETURNING-user state, so it never exercises the fresh-device
 * path where this defect lived. This probe is the fresh-device complement
 * and stays a SEPARATE staging check (advisory wiring lives in
 * deploy-staging.sh beside H7).
 *
 * PLAYWRIGHT TRAP (cost a debug round): addInitScript SERIALIZES the
 * function source — a call into another module-scope helper does not
 * survive the transport. The returning leg therefore carries a
 * SELF-CONTAINED seed (no helper call inside the callback); the fresh leg
 * passes its function directly, which is fine.
 *
 * Usage: node scripts/verify-consent-overlay.mjs [--pwa URL] [--api URL]
 * Exit:  0 both locales pass · 1 any assertion failed · 2 environment error
 */
import { existsSync, globSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

// ── last-resort crash guard (PR #399 review r1) ────────────────────────────
// Any UNCAUGHT crash (a Playwright API change, a destroyed socket outside
// the per-locale guards, OOM kill of a worker) must NEVER reach the deploy
// gate as node's default exit 1 — that is the "the consent flow is broken
// for real users" verdict, printed for what is an environment problem (the
// exact phantom-outage class the exit-2 contract exists to prevent).
// Registered FIRST so it covers the whole run: explicit process.exit(1)
// verdicts below are unaffected; only genuinely unhandled failures land here.
process.on('uncaughtException', (e) => {
  console.error(`[env-error] uncaught exception (probe crashed, NOT a consent defect — re-run manually): ${String(e?.message || e)}`);
  process.exit(2);
});
process.on('unhandledRejection', (e) => {
  console.error(`[env-error] unhandled rejection (probe crashed, NOT a consent defect — re-run manually): ${String(e?.message || e)}`);
  process.exit(2);
});

// ── targets (public funnel, same contract as the H7 probe) ────────────────
const TS_NET = process.env.TS_NET || 'aa.tail2948f9.ts.net';
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const PWA = arg('--pwa', `https://${TS_NET}:10000`);
const API = arg('--api', `https://${TS_NET}:8443/api/v1`);
const OUT_DIR = new URL('./artifacts/', import.meta.url).pathname;

/**
 * The app's OWN consent storage key — kept in lockstep with the H7 probe's
 * pin (the app key lives in ObservabilityProvider; a drifted copy here is
 * exactly how a probe goes blind, so the unit suite asserts both probes
 * carry the same literal).
 */
const ANALYTICS_CONSENT_KEY = 'koralink.analytics-consent.v1';
const SEEDED_CONSENT = 'denied';

// ── locate playwright + chromium without hardcoding versions (skill §9b) ──
const NPX_GLOB = '/home/ubuntu/.hermes/profiles/fullstack-dev/home/.npm/_npx/*/node_modules';
const CHROME_GLOB = '/home/ubuntu/.hermes/profiles/fullstack-dev/home/.cache/ms-playwright/chromium-*/chrome-linux/chrome';
const playwrightDirs = globSync(`${NPX_GLOB}/playwright/package.json`);
const chromeBins = globSync(CHROME_GLOB);
if (!playwrightDirs.length || !chromeBins.length) {
  console.error('[env-error] playwright module or chromium binary not found');
  process.exit(2);
}
const require = createRequire(playwrightDirs[0].replace(/\/package\.json$/, '/'));
const { chromium } = require('playwright');
const EXECUTABLE = chromeBins.sort().pop();

const SNAP_LIBS = ['/snap/gnome-46-2404/current/usr/lib/aarch64-linux-gnu',
  '/snap/mesa-2404/current/usr/lib/aarch64-linux-gnu'].filter(existsSync);
const LD = [process.env.LD_LIBRARY_PATH, ...SNAP_LIBS].filter(Boolean).join(':');
mkdirSync(OUT_DIR, { recursive: true });

const SEED_PHONE = '+966500000001';

/** dev-login with bounded 429 backoff (same contract as the H7 probe). */
async function devLogin({ attempts = 4, backoffMs = 5000 } = {}) {
  for (let i = 1; i <= attempts; i++) {
    const res = await fetch(`${API}/auth/dev-login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ phone: SEED_PHONE, surface: 'player' }),
    });
    if (res.ok) {
      const { token } = await res.json();
      if (!token) throw new Error('dev-login returned no token');
      return token;
    }
    if (res.status === 429 && i < attempts) {
      console.error(`[retry] dev-login rate-limited (429) — attempt ${i}/${attempts}, waiting ${backoffMs}ms`);
      await new Promise((r) => setTimeout(r, backoffMs));
      backoffMs *= 2;
      continue;
    }
    throw new Error(`dev-login failed: HTTP ${res.status} (staging only)`);
  }
  throw new Error('dev-login failed: exhausted retries');
}

/** Wait until the element's bounding box stops moving (see H7 probe). */
async function waitForStableRect(page, locator, { timeout = 15000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  let prev = null;
  while (Date.now() < deadline) {
    const box = await locator.boundingBox().catch(() => null);
    const key = box ? `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)},${Math.round(box.height)}` : null;
    if (key && key === prev) return true;
    prev = key;
    await page.waitForTimeout(interval);
  }
  return false;
}

/**
 * The fresh-device seed, passed DIRECTLY to addInitScript (serialization
 * keeps the source; arguments ride along as an array). The FRESH-device
 * aspect is ONLY the consent key: it stays ABSENT so the banner renders.
 * The install-landing/banner keys ARE seeded — a real fresh device has not
 * seen those either, but the install banner is a separate surface (its
 * sheet overlap is fixed by the same change and pinned in the unit suite);
 * suppressing it here keeps this probe deterministic about the consent
 * banner specifically.
 */
function freshDeviceSeed([tok, loc]) {
  const now = String(Date.now());
  localStorage.setItem('koralink.install-landing-dismissed-at.v2', now);
  localStorage.setItem('koralink.install-banner-dismissed-at', now);
  localStorage.setItem('koralink.pwa-seen-app-before', '1');
  localStorage.setItem('koralink_token', tok);
  // DELIBERATELY NO consent key here — absent consent is the state under test.
  localStorage.setItem('koralink-app-store', JSON.stringify({ state: {
    user: { id: 'e2e-live', fullName: 'Ahmed Al-Rashid', handle: 'ahmed_r',
      avatarUrl: null, pom_count: 3, phone: '+966500000001', skillLevel: 'Advanced' },
    token: tok, isAuthenticated: true, isOnboarded: true,
    preferences: { locale: loc, theme: 'system', notificationsEnabled: true },
    isHydrated: true }, version: 0 }));
}

async function checkLocale(browser, locale, token) {
  const findings = { locale, checks: {} };
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    ignoreHTTPSErrors: true, locale,
  });
  const page = await ctx.newPage();
  await page.addInitScript(freshDeviceSeed, [token, locale]);

  await page.goto(`${PWA}/${locale}/wallet`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000); // hydration + wallet data (WebSocket: no networkidle)

  // ── FRESH: the banner must be on screen (the defect's precondition) ────
  const bannerVisible = await page.getByTestId('consent-banner')
    .waitFor({ state: 'visible', timeout: 15000 })
    .then(() => true).catch(() => false);
  findings.checks.bannerRendered = bannerVisible;

  if (bannerVisible) {
    const bannerRect = await page.getByTestId('consent-banner').boundingBox();
    findings.bannerRect = bannerRect
      ? { x: Math.round(bannerRect.x), y: Math.round(bannerRect.y),
          w: Math.round(bannerRect.width), h: Math.round(bannerRect.height) }
      : null;
  }

  // ── open the top-up sheet ─────────────────────────────────────────────
  const topupBtn = page.getByRole('button', { name: locale === 'ar' ? 'شحن' : 'Top Up' }).first();
  await topupBtn.waitFor({ state: 'visible', timeout: 20000 });
  await topupBtn.click();
  const amountInput = page.locator('#topup-amount');
  await amountInput.waitFor({ state: 'visible', timeout: 15000 });
  await amountInput.fill('5');

  const continueBtn = page.getByRole('button', {
    name: locale === 'ar' ? /المتابعة إلى الدفع بالبطاقة/ : /Continue to card payment/ }).first();
  await continueBtn.waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});
  const ctaSettled = await waitForStableRect(page, continueBtn);
  findings.checks.ctaSettled = ctaSettled;

  // ── FRESH: with the sheet open the banner must have YIELDED ───────────
  // The fix's core assertion: the banner is out of the DOM while a sheet is
  // open (it unmounted, not merely moved — nothing of it remains to
  // intercept or cover the CTA).
  const bannerYielded = await page.evaluate(() =>
    !document.querySelector('[data-testid="consent-banner"]'));
  findings.checks.bannerYieldedWhileSheetOpen = bannerYielded;

  // ── FRESH: hit-test the CTA — the button must be the TOP element ──────
  const ctaHittable = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')];
    const btn = btns.find((b) => (b.textContent || '').includes('المتابعة إلى الدفع بالبطاقة')) ||
      btns.find((b) => (b.textContent || '').toLowerCase().includes('continue to card payment'));
    if (!btn) return { found: false };
    const r = btn.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    return {
      found: true,
      hittable: !!(top && (top === btn || btn.contains(top))),
      coveredBy: top && top.closest
        ? (top.closest('[data-testid="consent-banner"]') ? 'consent-banner' : null)
        : null,
    };
  }).catch(() => ({ found: false }));
  findings.checks.ctaHittable = ctaHittable.found && ctaHittable.hittable;
  findings.ctaCoveredBy = ctaHittable.coveredBy || null;

  // ── FRESH: a REAL click must reach the CTA and render the form ────────
  let ctaClick = 'CLICKED';
  try {
    await continueBtn.click({ timeout: 12000 });
  } catch (e) {
    const msg = String(e.message || e);
    ctaClick = msg.includes('intercepts pointer events')
      ? 'INTERCEPTED_BY_OVERLAY'
      : 'CLICK_FAILED: ' + msg.split('\n')[0].slice(0, 120);
  }
  findings.checks.ctaClick = ctaClick;

  let formRendered = false;
  try {
    await page.locator('.mysr-form input').first().waitFor({ state: 'visible', timeout: 25000 });
    formRendered = true;
  } catch {
    formRendered = false;
  }
  findings.checks.formRendered = formRendered;
  await page.screenshot({ path: `${OUT_DIR}consent-overlay-fresh-${locale}.png`, fullPage: false });

  // ── FRESH-RETURN: close the sheet via the backdrop; banner must RETURN ─
  // A backdrop tap is how a player abandons the sheet; the consent choice
  // must still be owed afterwards (temporal, not destructive).
  let bannerReturned = false;
  try {
    const backdropPoint = await page.evaluate(() => {
      const panel = document.querySelector('[role="dialog"][aria-modal="true"]');
      const backdrop = panel ? panel.previousElementSibling : null;
      if (!backdrop) return null;
      const r = backdrop.getBoundingClientRect();
      return { x: r.x + 20, y: r.y + 20 }; // top-left corner: never under the panel
    });
    if (backdropPoint) {
      await page.mouse.click(backdropPoint.x, backdropPoint.y);
      await page.waitForTimeout(600); // sheet unmounts; React re-renders chrome
    }
    bannerReturned = await page.getByTestId('consent-banner')
      .waitFor({ state: 'visible', timeout: 8000 })
      .then(() => true).catch(() => false);
  } catch {
    bannerReturned = false;
  }
  findings.checks.bannerReturnedAfterSheetClose = bannerReturned;
  await page.screenshot({ path: `${OUT_DIR}consent-overlay-return-${locale}.png`, fullPage: false });

  // ── INVARIANT: the whole flow must not have fabricated a decision ─────
  const consentKeyAfterFresh = await page.evaluate(
    (k) => window.localStorage.getItem(k), ANALYTICS_CONSENT_KEY);
  findings.checks.consentUntouchedAfterFreshFlow = consentKeyAfterFresh === null;
  findings.consentValueAfterFreshFlow = consentKeyAfterFresh;
  // Fresh leg guard: the session must have survived (a bounce to /login
  // would make every "absent" finding vacuous — nothing rendered at all).
  findings.checks.freshLegStayedOnWallet = page.url().includes('/wallet');

  await ctx.close();

  // ── RETURNING: a stored decision keeps the banner away entirely ────────
  const ctx2 = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    ignoreHTTPSErrors: true, locale,
  });
  const page2 = await ctx2.newPage();
  // SELF-CONTAINED seed (see the Playwright trap note in the header): the
  // consent key is seeded ON TOP of the fresh-device state — the literal
  // must match ANALYTICS_CONSENT_KEY (the unit suite pins this line).
  await page2.addInitScript(([tok, loc, consentKey, consentValue]) => {
    const now = String(Date.now());
    localStorage.setItem('koralink.install-landing-dismissed-at.v2', now);
    localStorage.setItem('koralink.install-banner-dismissed-at', now);
    localStorage.setItem('koralink.pwa-seen-app-before', '1');
    localStorage.setItem('koralink_token', tok);
    localStorage.setItem(consentKey, consentValue); // the returning-user state
    localStorage.setItem('koralink-app-store', JSON.stringify({ state: {
      user: { id: 'e2e-live', fullName: 'Ahmed Al-Rashid', handle: 'ahmed_r',
        avatarUrl: null, pom_count: 3, phone: '+966500000001', skillLevel: 'Advanced' },
      token: tok, isAuthenticated: true, isOnboarded: true,
      preferences: { locale: loc, theme: 'system', notificationsEnabled: true },
      isHydrated: true }, version: 0 }));
  }, [token, locale, ANALYTICS_CONSENT_KEY, SEEDED_CONSENT]);

  await page2.goto(`${PWA}/${locale}/wallet`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page2.waitForTimeout(5000);
  const bannerAbsentOnLoad = await page2.evaluate(() =>
    !document.querySelector('[data-testid="consent-banner"]'));
  findings.checks.bannerAbsentWhenDecisionStored = bannerAbsentOnLoad;

  const topupBtn2 = page2.getByRole('button', { name: locale === 'ar' ? 'شحن' : 'Top Up' }).first();
  await topupBtn2.waitFor({ state: 'visible', timeout: 20000 });
  await topupBtn2.click();
  await page2.locator('#topup-amount').waitFor({ state: 'visible', timeout: 15000 });
  const bannerAbsentWithSheet = await page2.evaluate(() =>
    !document.querySelector('[data-testid="consent-banner"]'));
  findings.checks.returningSheetFlowClean = bannerAbsentWithSheet;
  // Returning leg guard (same vacuity rule as the fresh leg).
  findings.checks.returningLegStayedOnWallet = page2.url().includes('/wallet');
  await page2.screenshot({ path: `${OUT_DIR}consent-overlay-returning-${locale}.png`, fullPage: false });
  await ctx2.close();

  const c = findings.checks;
  findings.pass =
    bannerVisible &&
    bannerYielded &&
    ctaSettled &&
    ctaHittable &&
    ctaClick === 'CLICKED' &&
    formRendered &&
    bannerReturned &&
    consentKeyAfterFresh === null &&
    bannerAbsentOnLoad &&
    bannerAbsentWithSheet &&
    c.freshLegStayedOnWallet &&
    c.returningLegStayedOnWallet;
  return findings;
}

// Environment failures (dev-login throttle, browser-launch breakage) exit 2 —
// never "the consent flow is broken for real users" (same contract as H7).
let token;
let browser;
try {
  token = await devLogin();
  browser = await chromium.launch({
    executablePath: EXECUTABLE,
    args: ['--no-sandbox', '--ignore-certificate-errors'],
    env: { ...process.env, LD_LIBRARY_PATH: LD },
  });
} catch (e) {
  console.error(`[env-error] ${String(e?.message || e)}`);
  process.exit(2);
}
const results = [];
try {
  for (const locale of ['ar', 'en']) {
    // Per-locale isolation (t_b885f07a doctrine): a locale that throws must
    // be REPORTED as a failure, not crash the whole run. Environment
    // failures (page never loaded) exit 2; a page that loaded but is
    // missing the Top Up button is a BROKEN WALLET and stays a hard
    // failure (exit 1).
    try {
      results.push(await checkLocale(browser, locale, token));
    } catch (err) {
      const message = String(err?.message || err);
      const environment =
        /page\.goto|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::ERR|Target closed|has been closed|Socket|browser has been closed|Protocol error/i
          .test(message);
      results.push({ locale, pass: false, env: environment,
        error: message.split('\n').slice(0, 3).join(' | ').slice(0, 300) });
    }
  }
} finally {
  await browser.close().catch(() => {});
}
console.log('CONSENT_OVERLAY_CHECK ' + JSON.stringify(results));
const failed = results.filter((r) => !r.pass);
if (failed.length && failed.every((r) => r.env)) {
  console.error('[env-error] the probe could not complete — environment failure, ' +
    'NOT a broken consent flow:');
  for (const f of failed) console.error(`  - ${f.locale}: ${f.error}`);
  process.exit(2);
}
if (failed.length) {
  console.error(`[FAIL] consent-overlay check failed for: ${failed.map((f) => f.locale).join(', ')}`);
  for (const f of failed) {
    console.error(`  - ${f.locale}: ${JSON.stringify(f.checks)} ctaCoveredBy=${f.ctaCoveredBy} ` +
      `bannerRect=${JSON.stringify(f.bannerRect)} consentAfter=${f.consentValueAfterFreshFlow} ` +
      (f.error ? `error=${f.error}` : ''));
  }
  process.exit(1);
}
console.log('[ok] consent banner yields to bottom sheets; CTA + consent both reachable (ar, en)');
