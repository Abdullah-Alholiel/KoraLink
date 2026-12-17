#!/usr/bin/env node
/**
 * verify-topup-form.mjs — P0-2 staging post-deploy check (kanban t_98d948b2).
 *
 * REAL-browser gate so the staging deploy can never again pass with a stubbed
 * payment form: the jsdom specs stub Moyasar.init, which is exactly how the
 * async-callback / UUID-payment-id / vendor-404 breakages reached staging
 * unseen (owner hit all three on his phone, 2026-11-13).
 *
 * What it asserts (Phase A only — NO payment is attempted):
 *   for locale in ar, en:
 *     - dev-login (staging-only) as the seed player through the REAL API
 *     - wallet → Top up → amount 5 → "Continue to card payment"
 *     - Moyasar form renders ≥3 card inputs inside .mysr-form
 *     - the self-hosted stylesheet loaded with ≥100 parsed rules (styled, not bare)
 *     - the pay button is VISIBLE: ≥300×40 px, opaque background, amount in its label
 *     - no stray empty pink error block (the unstyled-era symptom)
 *     - screenshot per locale into scripts/artifacts/
 *
 * CONSENT (t_b885f07a): the analytics-consent banner (fixed bottom-3 z-[80],
 * shipped with t_21195f09) sits OVER the bottom sheet and ate the probe's first
 * click ("subtree intercepts pointer events"). The probe now seeds the
 * RETURNING-USER state — a stored decision of ANY value hides the banner; the
 * seeded value is 'denied' so the probe never opens a posthog.com connection
 * and never depends on analytics reachability.
 *
 * NEGATIVE CONTROL (t_b885f07a): --fault=<mode> injects a defect the probe MUST
 * detect. Every fault mode can only ever turn a PASS into a FAIL — there is no
 * false-pass path — so the flag can never make a broken build look healthy:
 *   overlay-on-cta          an overlay covers the CTA         → hit-test fails
 *   hidden-pay-button       the pay button is display:none    → size assert fails
 *   transparent-pay-button  the pay button has no background  → background assert fails
 *   no-stylesheet           the vendor stylesheet is removed  → cssRules assert fails
 *
 * Side effects: one staging dev-login + one PENDING top-up intent per locale
 * (sandbox keys; no card is ever submitted, nothing is charged).
 *
 * CI: needs the VPS Tailscale network + a Chromium binary, so it is wired as a
 * staging post-deploy check (deploy-staging.sh STEP 7, H7, advisory) instead of
 * the PR test suite — that wiring IS the documented decision (brief acceptance #4).
 *
 * Usage: node scripts/verify-topup-form.mjs [--pwa URL] [--api URL] [--fault MODE]
 * Exit:  0 both locales pass · 1 any assertion failed · 2 environment error
 */
import { existsSync, globSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';

// ── targets (public funnel = the surface the owner actually uses) ──────────
const TS_NET = process.env.TS_NET || 'aa.tail2948f9.ts.net';
const arg = (name, dflt) => {
  const i = process.argv.indexOf(name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
};
const PWA = arg('--pwa', `https://${TS_NET}:10000`);
const API = arg('--api', `https://${TS_NET}:8443/api/v1`);
const OUT_DIR = new URL('./artifacts/', import.meta.url).pathname;

/**
 * Negative-control fault modes (t_b885f07a). The probe's value is that it can
 * DETECT a broken payment form — a probe that only ever passes is worthless.
 * Each mode injects one specific defect into the rendered page and MUST turn
 * the run red. There is deliberately no mode that can turn a red run green.
 */
const FAULT_MODES = ['none', 'overlay-on-cta', 'hidden-pay-button', 'transparent-pay-button', 'no-stylesheet'];
const FAULT = arg('--fault', 'none');
if (!FAULT_MODES.includes(FAULT)) {
  console.error(`[env-error] unknown --fault mode: ${FAULT} (expected one of ${FAULT_MODES.join(', ')})`);
  process.exit(2);
}

/**
 * The consent banner hides itself once ANY decision is stored (t_21195f09 —
 * `readAnalyticsConsent()` returns 'granted' | 'denied' | null, and the banner
 * renders only on null). Seeding 'denied' reproduces the RETURNING-USER state
 * of a player who already answered: the banner is gone, and — unlike
 * 'granted' — the probe never triggers a posthog.com request.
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

/**
 * dev-login, with a bounded backoff on the 429 rate limit.
 *
 * The staging API throttles dev-login per IP. The probe logs in ONCE per run,
 * but consecutive runs (a deploy gate + a local re-run, or the negative-control
 * matrix) can trip the limit — and an unhandled 429 threw out of the script,
 * killing the run with a stack trace instead of a verdict. A rate-limited
 * dev-login is an ENVIRONMENT problem, not a payment-form problem: the probe
 * must not report it as a broken top-up form.
 */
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

/**
 * Wait until the element's bounding box STOPS MOVING.
 *
 * The bottom sheet slides up over 350ms (globals.css .animate-slide-up), so
 * a hit-test taken mid-animation measures a rect that is still travelling —
 * its centre can sit below the viewport, where elementFromPoint() returns
 * null and the probe would wrongly report "not hittable". Playwright's own
 * click actionability check uses the same stability rule, so the probe and
 * the click it then performs must measure the SAME settled layout.
 */
async function waitForStableRect(page, locator, { timeout = 15000, interval = 100 } = {}) {
  const deadline = Date.now() + timeout;
  let prev = null;
  while (Date.now() < deadline) {
    const box = await locator.boundingBox().catch(() => null);
    const key = box ? `${Math.round(box.x)},${Math.round(box.y)},${Math.round(box.width)},${Math.round(box.height)}` : null;
    if (key && key === prev) return true; // two consecutive identical samples
    prev = key;
    await page.waitForTimeout(interval);
  }
  return false;
}

async function checkLocale(browser, locale, token) {
  const ctx = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
    ignoreHTTPSErrors: true, locale,
  });
  const page = await ctx.newPage();
  // Seed the app's OWN persisted state (skill §8 PRIMARY-A): a real token
  // survives the AuthBootstrap probe, so the wipe path can never fire.
  await page.addInitScript(([tok, loc, consentKey, consentValue]) => {
    const now = String(Date.now());
    localStorage.setItem('koralink.install-landing-dismissed-at.v2', now);
    localStorage.setItem('koralink.install-banner-dismissed-at', now);
    localStorage.setItem('koralink.pwa-seen-app-before', '1');
    localStorage.setItem('koralink_token', tok);
    // t_b885f07a: a stored analytics decision is what hides the consent banner
    // (the banner renders ONLY while readAnalyticsConsent() === null). Seeding
    // it BEFORE the app boots = the returning-user state, so the banner can
    // never intercept the probe's clicks. 'denied' additionally keeps the
    // probe from opening a posthog.com connection (it needs no analytics).
    localStorage.setItem(consentKey, consentValue);
    localStorage.setItem('koralink-app-store', JSON.stringify({ state: {
      user: { id: 'e2e-live', fullName: 'Ahmed Al-Rashid', handle: 'ahmed_r',
        avatarUrl: null, pom_count: 3, phone: '+966500000001', skillLevel: 'Advanced' },
      token: tok, isAuthenticated: true, isOnboarded: true,
      preferences: { locale: loc, theme: 'system', notificationsEnabled: true },
      isHydrated: true }, version: 0 }));
  }, [token, locale, ANALYTICS_CONSENT_KEY, SEEDED_CONSENT]);

  await page.goto(`${PWA}/${locale}/wallet`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForTimeout(5000); // hydration + wallet data (networkidle never settles: WebSocket)

  // ── DEFENSIVE: dismiss the consent banner if it is still there ────────
  // The seeded key is the primary defence. This is the BACKSTOP for the case
  // where the key is renamed in the app and the seed silently stops working
  // (the exact blind-spot that made this probe useless in the first place):
  // if the banner renders anyway, dismiss it the way a player who does not
  // want analytics would — DECLINE, never accept.
  //
  // DECLINE, not accept: accepting would GRANT analytics consent and open a
  // posthog.com connection — the exact network dependency the 'denied' seed
  // exists to avoid — and it would write a consent decision the player never
  // made. 'denied' dismisses the banner, records no analytics grant, and
  // keeps the probe independent of posthog reachability.
  const bannerPresent = await page.evaluate(() =>
    !!document.querySelector('[data-testid="consent-banner"]'));
  let bannerDismissedBy = 'seeded-key';
  if (bannerPresent) {
    // The backstop must REPORT whether it actually worked: a swallowed click
    // timeout would otherwise claim the banner was dismissed while it is
    // still covering the sheet — degrading the diagnosis of exactly the
    // overlay-defect class this probe exists to catch (PR-Agent r4 MINOR).
    const dismissed = await page.getByTestId('consent-decline')
      .click({ timeout: 8000 })
      .then(() => true)
      .catch(() => false);
    await page.waitForTimeout(600);
    bannerDismissedBy = dismissed ? 'decline-backstop' : 'decline-backstop-FAILED';
  }

  const topupBtn = page.getByRole('button', { name: locale === 'ar' ? 'شحن' : 'Top Up' }).first();
  await topupBtn.waitFor({ state: 'visible', timeout: 20000 });
  await topupBtn.click();
  const amountInput = page.locator('#topup-amount');
  await amountInput.waitFor({ state: 'visible', timeout: 15000 });
  await amountInput.fill('5');

  const continueBtn = page.getByRole('button', {
    name: locale === 'ar' ? /المتابعة إلى الدفع بالبطاقة/ : /Continue to card payment/ }).first();

  // The CTA must EXIST before it can settle. Without this wait the stability
  // check below would spend its whole 15s budget on a locator that has not
  // attached yet (slow staging hydration) and fail an otherwise healthy run
  // (PR-Agent r5 MINOR).
  await continueBtn.waitFor({ state: 'attached', timeout: 15000 }).catch(() => {});

  // ── NEGATIVE CONTROL: overlay-on-cta ──────────────────────────────────
  // Reproduces the exact t_b885f07a defect class: a fixed overlay sitting
  // over the CTA swallows the user's tap. The injected node is a FAITHFUL
  // replica of the consent banner (role="dialog" data-testid="consent-banner",
  // fixed bottom-3 z-[80]) so the hit-test reports the very element that
  // broke the probe in the first place.
  let faultApplied = FAULT === 'none' ? 'not-applicable' : null;
  let faultError = null;
  if (FAULT === 'overlay-on-cta') {
    await page.evaluate(() => {
      const el = document.createElement('div');
      el.setAttribute('data-testid', 'consent-banner');
      el.setAttribute('role', 'dialog');
      el.style.cssText =
        'position:fixed;left:12px;right:12px;bottom:12px;height:149px;z-index:80;background:#fff';
      document.body.appendChild(el);
    });
    await page.waitForTimeout(300);
    faultApplied = 'applied';
  }

  // ── STABILITY WAIT ────────────────────────────────────────────────────
  // The bottom sheet slides up over 350ms (globals.css .animate-slide-up).
  // While the panel is still moving, the CTA's centre can be BELOW the
  // viewport, and elementFromPoint() returns null for an off-viewport point
  // — a false "not hittable" verdict. Wait until the CTA's box stops moving
  // (the same stability rule Playwright's own click actionability check uses)
  // so the hit-test measures the SETTLED layout.
  //
  // The wait's RESULT is asserted: a CTA that never settles (never mounted,
  // or still animating after the deadline) must FAIL the run, not slip
  // through to a hit-test that would then report a misleading verdict.
  const ctaSettled = await waitForStableRect(page, continueBtn);

  // ── HIT-TEST: is the CTA actually the top element at its own centre? ───
  // This is the assertion that would have caught the consent banner at the
  // moment it shipped (t_21195f09): the button can be "visible" and still be
  // unpickable because something covers it. Asserting visibility alone is
  // what let the banner break the probe in the first place.
  const ctaHittable = await page.evaluate(() => {
    const btns = [...document.querySelectorAll('button')];
    const btn = btns.find((b) => (b.textContent || '').includes('المتابعة إلى الدفع بالبطاقة')) ||
      btns.find((b) => (b.textContent || '').toLowerCase().includes('continue to card payment'));
    if (!btn) return { found: false };
    const r = btn.getBoundingClientRect();
    const top = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2);
    const coveredBy = top && top.closest
      ? (top.closest('[role="dialog"]')?.getAttribute('data-testid') || null)
      : null;
    return {
      found: true,
      hittable: !!(top && (top === btn || btn.contains(top))),
      coveredBy,
      // null top element = the point is off-viewport or fully covered by a
      // non-element layer; both mean "the user cannot tap this".
      topTag: top ? top.tagName : null,
    };
  }).catch((e) => ({ found: false, evalError: String(e).slice(0, 160) }));

  // Click the CTA. A short timeout: a covered CTA retries for the default
  // 30s, and the deploy gate should learn "covered" in seconds, not minutes.
  let ctaClick = 'CLICKED';
  try {
    await continueBtn.click({ timeout: 12000 });
  } catch (e) {
    const msg = String(e.message || e);
    ctaClick = msg.includes('intercepts pointer events')
      ? 'INTERCEPTED_BY_OVERLAY'
      : 'CLICK_FAILED: ' + msg.split('\n')[0].slice(0, 120);
  }

  // The form must render after the CTA click. A failure here is a FAILURE,
  // not a crash: capture it so the report keeps the hit-test + click
  // diagnosis (an intercepted click is the interesting part, and throwing
  // away the diagnosis is what made the original failure so opaque).
  let formRendered = false;
  let formError = null;
  try {
    await page.locator('.mysr-form input').first().waitFor({ state: 'visible', timeout: 25000 });
    formRendered = true;
  } catch (e) {
    formError = String(e?.message || e).split('\n')[0].slice(0, 160);
  }
  await page.waitForTimeout(1500); // form finishes its own render

  // ── NEGATIVE CONTROL: pay-button + stylesheet faults ───────────────────
  // Applied AFTER the vendor form rendered, so they break exactly the
  // assertions they are meant to break (size / background / cssRules).
  //
  // CRITICAL — the vendor stylesheet puts `!important` on every utility it
  // owns (`div#mysr .flex{display:flex!important}`,
  // `div#mysr .bg-primary{background-color:…!important}`), and an
  // `!important` declaration beats a NORMAL inline style. Injecting
  // `submit.style.display='none'` therefore changed NOTHING: the button
  // stayed 350×44 and the probe PASSED a broken page — a false pass, which
  // is the exact failure this control exists to prevent. Measured on the
  // live page (scripts/artifacts/t_b885f07a-cascade.mjs):
  //   inline normal      → NOT applied (vendor !important wins)
  //   inline !important  → applied (inline beats author !important)
  //   sheet, low spec    → NOT applied (vendor selector is more specific)
  //   sheet, vendor spec → applied (same specificity, later in document order)
  // The faults therefore use inline styles with the 'important' priority —
  // the only form that reliably outranks the vendor rules.
  //
  // A fault that CANNOT be applied must FAIL the run loudly (PR-Agent r2
  // MINOR): the vendor is external — if Moyasar changes its markup or stops
  // matching `link[href*="moyasar.css"]`, a silently skipped injection would
  // make the negative control PASS a broken page, which is precisely the
  // false-pass the control exists to prevent.
  if (FAULT !== 'none' && FAULT !== 'overlay-on-cta') {
    const applied = await page.evaluate((fault) => {
      const submit = document.querySelector('.mysr-form button[type="submit"], .mysr-form button');
      if (fault === 'no-stylesheet') {
        const link = document.querySelector('link[href*="moyasar.css"]');
        if (!link) return { applied: false, why: 'no link[href*="moyasar.css"] found' };
        link.remove();
        return { applied: true };
      }
      if (!submit) return { applied: false, why: 'no .mysr-form button found' };
      if (fault === 'hidden-pay-button') {
        submit.style.setProperty('display', 'none', 'important');
        submit.style.setProperty('visibility', 'hidden', 'important');
      }
      if (fault === 'transparent-pay-button') {
        submit.style.setProperty('background-color', 'rgba(0, 0, 0, 0)', 'important');
        submit.style.setProperty('background-image', 'none', 'important');
      }
      return { applied: true };
    }, FAULT);
    faultApplied = applied.applied ? 'applied' : 'not-applied';
    if (!applied.applied) faultError = `fault "${FAULT}" could not be applied: ${applied.why}`;
    await page.waitForTimeout(400);
  }

  const result = await page.evaluate(() => {
    const submit = document.querySelector('.mysr-form button[type="submit"], .mysr-form button');
    const r = submit ? submit.getBoundingClientRect() : null;
    const cs = submit ? getComputedStyle(submit) : null;
    let cssRules = 0;
    for (const sheet of document.styleSheets) {
      if ((sheet.href || '').includes('moyasar.css')) {
        try { cssRules = sheet.cssRules.length; } catch { cssRules = -1; }
      }
    }
    const strayPink = [...document.querySelectorAll('div')].filter((d) => {
      const s = getComputedStyle(d);
      return s.backgroundColor === 'rgb(254, 226, 226)' &&
        d.getBoundingClientRect().height > 30 && !d.textContent.trim();
    }).length;
    return {
      inputCount: document.querySelectorAll('.mysr-form input').length,
      cssRules,
      submitFound: !!submit,
      submitLabel: submit ? (submit.textContent || '').trim().slice(0, 40) : null,
      submitW: r ? Math.round(r.width) : 0,
      submitH: r ? Math.round(r.height) : 0,
      submitBg: cs ? cs.backgroundColor : null,
      strayPink,
    };
  }).catch((e) => ({ evalError: String(e).slice(0, 160) }));

  const shot = `${OUT_DIR}topup-form-${locale}.png`;
  await page.screenshot({ path: shot, fullPage: false });
  await ctx.close();

  const pass =
    result.inputCount >= 3 &&
    result.cssRules >= 100 &&
    result.submitFound &&
    result.submitW >= 300 && result.submitH >= 40 &&
    result.submitBg && result.submitBg !== 'rgba(0, 0, 0, 0)' &&
    result.strayPink === 0 &&
    // A fault that could not be applied is NOT a pass — the negative control
    // would have silently proven nothing (PR-Agent r2 MINOR).
    (FAULT === 'none' || faultApplied === 'applied') &&
    // The form must have rendered — a click that never reached the form
    // (intercepted by an overlay) is exactly the defect class this probe
    // exists to catch.
    formRendered &&
    // The CTA must have settled before it was measured (an unsettled rect
    // yields a misleading hit-test verdict).
    ctaSettled &&
    // The CTA must have been reachable AND pickable — an overlay that eats
    // the tap is exactly the defect this probe exists to catch.
    ctaHittable.found && ctaHittable.hittable &&
    ctaClick === 'CLICKED';
  return {
    locale, pass, shot, fault: FAULT, faultApplied, faultError,
    ctaHittable, ctaClick, ctaSettled, formRendered, formError, bannerDismissedBy,
    ...result,
  };
}

// A dev-login / browser-launch failure is an ENVIRONMENT problem (exit 2), not
// a payment-form failure (exit 1). The deploy gate treats them differently:
// a red H7 says "the payment form is broken for real users", which must never
// be printed for a rate limit or a missing Chromium.
//
// BOTH launch steps are inside the guard: chromium.launch() can itself throw
// (a broken binary, a wrong LD_LIBRARY_PATH) and that is the same class of
// environment problem as a throttled dev-login.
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
    // Per-locale isolation (t_b885f07a): a locale that throws must be
    // REPORTED as a failure, not crash the whole run. Before this, the AR leg
    // dying on the consent banner took the EN leg down with it — the deploy
    // gate then printed a stack trace instead of a verdict.
    try {
      results.push(await checkLocale(browser, locale, token));
    } catch (err) {
      // Environment failures (a page.goto timeout, a browser-context crash,
      // a network blip mid-run) are NOT a broken payment form. Classifying
      // them as pass:false made the deploy gate print "the payment form is
      // broken for real users" for what was a transient — the phantom-outage
      // verdict the exit-2 contract exists to prevent (PR-Agent r4 MINOR).
      //
      // The split is deliberate:
      //   ENVIRONMENT → the page never LOADED (goto timeout, connection
      //                  reset, target/browser closed)
      //   APP DEFECT  → the page loaded but an expected element was missing
      //                  (the Top Up button, the amount input) — that IS a
      //                  broken wallet page and must stay a hard failure.
      const message = String(err?.message || err);
      const environment =
        /page\.goto|ECONNREFUSED|ECONNRESET|ETIMEDOUT|net::ERR|Target closed|has been closed|Socket|browser has been closed|Protocol error/i
          .test(message);
      results.push({
        locale,
        pass: false,
        env: environment,
        fault: FAULT,
        error: message.split('\n').slice(0, 3).join(' | ').slice(0, 300),
      });
    }
  }
} finally {
  // browser.close() can itself throw (Chromium already crashed) — and an
  // unhandled rejection here would exit 1, i.e. the deploy gate would print
  // "the payment form is broken for real users" for a browser teardown
  // problem (PR-Agent r5 MINOR). Teardown failures must never change the
  // verdict.
  await browser.close().catch(() => {});
}
console.log('TOPUP_FORM_CHECK ' + JSON.stringify(results));
const failed = results.filter((r) => !r.pass);
// An environment failure is NOT evidence that the payment form is broken:
// exit 2 (the probe could not run) instead of 1 (the form is broken).
if (failed.length && failed.every((r) => r.env)) {
  console.error('[env-error] the probe could not complete — environment failure, ' +
    'NOT a broken payment form:');
  for (const f of failed) console.error(`  - ${f.locale}: ${f.error}`);
  process.exit(2);
}
if (failed.length) {
  console.error(`[FAIL] top-up form check failed for: ${failed.map((f) => f.locale).join(', ')}`);
  for (const f of failed) {
    console.error(`  - ${f.locale}: ${f.error || `inputCount=${f.inputCount} cssRules=${f.cssRules} ` +
      `submit=${f.submitFound} ${f.submitW}x${f.submitH} bg=${f.submitBg} strayPink=${f.strayPink} ` +
      `faultApplied=${f.faultApplied} formRendered=${f.formRendered} ` +
      `cta=${JSON.stringify(f.ctaHittable)} click=${f.ctaClick}` +
      (f.faultError ? ` faultError=${f.faultError}` : '') +
      (f.formError ? ` formError=${f.formError}` : '')}`);
  }
  process.exit(1);
}
console.log('[ok] top-up card form styled with visible pay button (ar, en)');
