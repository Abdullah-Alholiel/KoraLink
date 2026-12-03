#!/usr/bin/env node
/**
 * t_2b34eebe — wallet callback failure-HEADING check (real browser, real page
 * code, intercepted verify response).
 *
 * Seeds sessionStorage with the topup intent/payment ids (the same keys the
 * real flow writes), drives /en/wallet/topup/callback, and intercepts the
 * POST /wallet/topup/verify response:
 *   A) 409 { code: 'payment_failed_terminal' } → heading "Card declined",
 *      body declined copy, "Try another card" CTA (no dead retry)
 *   B) 409 { code: 'payment_not_paid' }        → heading "Confirming your
 *      payment", body checking copy, retry CTA present
 * Also probes the AR locale for state A.
 * No env edits, nothing leaves the box, no money moves.
 */
const path = require('path');
const PW_CORE = `${process.env.HOME}/.npm/_npx/705bc6b22212b352/node_modules/playwright-core`;
const { chromium } = require(PW_CORE);
const EXE = process.env.PW_CHROMIUM || `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`;
const PWA = process.env.PWA_BASE || 'http://localhost:3000';

const CASES = [
  { name: 'en-declined', locale: 'en', code: 'payment_failed_terminal', expectHeading: 'Card declined', expectCta: 'Try another card', expectRetry: false },
  { name: 'en-confirming', locale: 'en', code: 'payment_not_paid', expectHeading: 'Confirming your payment', expectCta: 'Retry confirmation', expectRetry: true },
  { name: 'ar-declined', locale: 'ar', code: 'payment_failed_terminal', expectHeading: 'تم رفض البطاقة', expectCta: 'جرّب بطاقة أخرى', expectRetry: false },
];

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  // The callback route is AuthGuard-protected — seed a REAL dev-login token
  // (koralink-ui-verification §8 PRIMARY-A: real token → AuthBootstrap's
  // /users/me probe SUCCEEDS → no wipe/bounce). API base = the funnel host
  // (localhost hairpin fails on this box).
  const API = 'https://aa.tail2948f9.ts.net:8443/api/v1';
  const lr = await fetch(`${API}/auth/dev-login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ phone: '+966500000001', surface: 'player' }),
  });
  if (!lr.ok) {
    console.log(`dev-login failed: ${lr.status} — cannot probe the authed callback page`);
    process.exit(2);
  }
  const { token } = await lr.json();
  let failures = 0;
  for (const c of CASES) {
    const ctx = await browser.newContext({
      viewport: { width: 375, height: 664 },
      hasTouch: true,
      isMobile: true,
      serviceWorkers: 'block',
    });
    await ctx.addInitScript((tok) => {
      const now = String(Date.now());
      localStorage.setItem('koralink.install-landing-dismissed-at.v2', now);
      localStorage.setItem('koralink.install-banner-dismissed-at', now);
      localStorage.setItem('koralink.pwa-seen-app-before', now);
      // Replicate the app's OWN login writes (fetcher.setAuthToken + authSlice).
      localStorage.setItem('koralink_token', tok);
      localStorage.setItem('koralink-app-store', JSON.stringify({
        state: {
          user: {
            id: 'e2e-live-callback', fullName: 'Ahmed Al-Rashid', handle: 'ahmed_r',
            avatarUrl: null, pom_count: 0, phone: '+966500000001', skillLevel: 'Advanced',
          },
          token: tok,
          isAuthenticated: true,
          isOnboarded: true,
          preferences: { locale: 'en', theme: 'system', notificationsEnabled: true },
          isHydrated: true,
        },
        version: 0,
      }));
      window.sessionStorage.setItem('koralink:topup-intent-id', 'intent_t2b34_probe');
      window.sessionStorage.setItem('koralink:topup-payment-id', 'pay_t2b34_probe');
    }, token);
    // Intercept ONLY the verify call (the API itself is never contacted).
    await ctx.route('**/wallet/topup/verify*', (route) => {
      route.fulfill({
        status: 409,
        contentType: 'application/json',
        body: JSON.stringify({ message: `${c.code}: probe`, code: c.code, statusCode: 409 }),
      });
    });
    const page = await ctx.newPage();
    await page.goto(`${PWA}/${c.locale}/wallet/topup/callback?id=pay_t2b34_probe`, {
      waitUntil: 'domcontentloaded',
      timeout: 45000,
    });
    // Wait for the outcome to render (the failed state's XCircle or WifiOff).
    await page.waitForSelector('svg', { timeout: 15000 });
    await page.waitForTimeout(1200);
    const r = await page.evaluate(() => {
      const ps = [...document.querySelectorAll('p')].map((p) => p.textContent.trim());
      const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent.trim());
      return { ps, buttons };
    });
    await page.screenshot({ path: path.join(__dirname, 'artifacts', `t2b34-callback-${c.name}.png`) });
    // Heading = the bold failure line (the FIRST <p> in the failed card).
    const heading = r.ps.find((p) => p.length > 0 && !p.includes('…')) ?? '';
    const okHeading = heading === c.expectHeading;
    const okCta = r.buttons.some((b) => b.includes(c.expectCta));
    const noRetry = c.expectRetry || !r.buttons.some((b) => b.includes('Retry confirmation') || b.includes('إعادة محاولة التأكيد'));
    const pass = okHeading && okCta && noRetry;
    if (!pass) failures++;
    console.log(`${c.name}: ${pass ? 'PASS' : 'FAIL'} heading="${heading}" (want "${c.expectHeading}") cta=${okCta} retryHidden=${noRetry}`);
    console.log(`  all text: ${JSON.stringify(r.ps)} buttons: ${JSON.stringify(r.buttons)}`);
    await ctx.close();
  }
  await browser.close();
  console.log(`\nRESULT: ${CASES.length - failures}/${CASES.length} PASS`);
  process.exit(failures ? 1 : 0);
})();
