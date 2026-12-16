#!/usr/bin/env node
/**
 * t_2b34eebe — login layout box check (brief-mandated).
 *
 * For /en/login and /ar/login at 375x548, 390x664 and 390x844: prints the
 * heading box, the header boxes (language toggle / logo row), and whether
 * any header element overlaps the heading. PASS requires heading.top >=
 * header bottom on EVERY case (no overlap) — plus the page must SCROLL
 * (doc scrollHeight > innerHeight) when content is taller than the screen.
 *
 * Runs against the local standalone server (localhost:3000, the same build
 * deploy-staging ships). Artifacts → scripts/artifacts/t2b34-*.
 */
const path = require('path');
const fs = require('fs');
// playwright-core is not a repo dependency — resolve the npx-cached copy
// (proven recipe, koralink-ui-verification §10: chromium-1234 + this path).
const PW_CORE = `${process.env.HOME}/.npm/_npx/705bc6b22212b352/node_modules/playwright-core`;
const { chromium } = require(PW_CORE);

const EXE = process.env.PW_CHROMIUM || `${process.env.HOME}/.cache/ms-playwright/chromium-1248/chrome-linux-arm64/chrome`;
const PWA = process.env.PWA_BASE || 'http://localhost:3000';
const OUT = path.join(__dirname, 'artifacts');
fs.mkdirSync(OUT, { recursive: true });

const CASES = [
  { name: 'en-548', locale: 'en', width: 375, height: 548, path: 'login' },
  { name: 'en-664', locale: 'en', width: 390, height: 664, path: 'login' },
  { name: 'en-844', locale: 'en', width: 390, height: 844, path: 'login' },
  { name: 'ar-548', locale: 'ar', width: 375, height: 548, path: 'login' },
  { name: 'ar-664', locale: 'ar', width: 390, height: 664, path: 'login' },
  { name: 'ar-844', locale: 'ar', width: 390, height: 844, path: 'login' },
  // t_2b34eebe: the verify screen shares the (auth) layout — measure it too
  // (deep-linked with an email param; no send happens). Turnstile armed on
  // staging makes it the tallest auth screen; 548 is the stress case.
  { name: 'verify-en-548', locale: 'en', width: 375, height: 548, path: 'verify?email=probe@example.com' },
  { name: 'verify-ar-548', locale: 'ar', width: 375, height: 548, path: 'verify?email=probe@example.com' },
  { name: 'verify-en-844', locale: 'en', width: 390, height: 844, path: 'verify?email=probe@example.com' },
  // The brief: "Check with the install banner showing" — a fresh context
  // WITHOUT the dismissal keys; the banner CTA is clicked (the real-device
  // path), THEN the boxes are measured.
  { name: 'banner-en-548', locale: 'en', width: 375, height: 548, path: 'login', withBanner: true },
];

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const results = [];
  for (const c of CASES) {
    const ctx = await browser.newContext({
      viewport: { width: c.width, height: c.height },
      hasTouch: true,
      isMobile: true,
      serviceWorkers: 'block',
    });
    // Dismiss the install-landing overlay deterministically BEFORE app code —
    // unless this case specifically checks the banner showing.
    if (!c.withBanner) {
      await ctx.addInitScript(() => {
        const now = String(Date.now());
        localStorage.setItem('koralink.install-landing-dismissed-at.v2', now);
        localStorage.setItem('koralink.install-banner-dismissed-at', now);
        localStorage.setItem('koralink.pwa-seen-app-before', now);
      });
    }
    const page = await ctx.newPage();
    try {
      await page.goto(`${PWA}/${c.locale}/${c.path}`, { waitUntil: 'domcontentloaded', timeout: 45000 });
      await page.waitForTimeout(3500);
      // Install-landing may still cover the page in a fresh context — its
      // CTA exists in every state; click it away if present.
      for (const t of ['Continue to the web app', 'المتابعة إلى تطبيق الويب']) {
        const btn = page.getByText(t, { exact: false }).first();
        if (await btn.count().catch(() => 0)) { await btn.click({ timeout: 2000 }).catch(() => {}); break; }
      }
      await page.waitForTimeout(1500);
      // The location banner covers the header in fresh contexts — dismiss it.
      for (const lbl of ['Not now', 'ليس الآن']) {
        const b = page.locator(`button[aria-label="${lbl}"]`);
        if (await b.count().catch(() => 0)) { await b.click({ timeout: 1500 }).catch(() => {}); break; }
      }
      await page.waitForTimeout(400);
      const r = await page.evaluate(() => {
        const box = (e) => {
          if (!e) return null;
          const b = e.getBoundingClientRect();
          return { top: Math.round(b.top), bottom: Math.round(b.bottom), left: Math.round(b.left), right: Math.round(b.right) };
        };
        const heading = document.querySelector('h1, h2');
        // Header chrome: the page ROOT's first child row (login = language
        // toggle + logo; verify = back button + logo). The page root is
        // <main>'s direct child div (the min-h-full flex column).
        const root = document.querySelector('main > div');
        const headerRow = root ? root.firstElementChild : null;
        const headerBox = box(headerRow);
        const headerBottom = headerBox ? headerBox.bottom : 0;
        const hb = box(heading);
        const overlaps = [];
        if (hb && headerBox && headerBox.bottom > hb.top && headerBox.top < hb.bottom) {
          overlaps.push({ el: 'header-row', box: headerBox });
        }
        return {
          heading: heading && heading.textContent.trim().slice(0, 40),
          headingBox: hb,
          headerBox,
          headerBottom,
          overlaps,
          scrollH: document.documentElement.scrollHeight,
          innerH: window.innerHeight,
          scrolls: document.documentElement.scrollHeight > window.innerHeight + 1,
        };
      });
      const pass = r.headingBox && r.headingBox.top >= r.headerBottom - 1 && r.overlaps.length === 0;
      await page.screenshot({ path: path.join(OUT, `t2b34-${c.name}.png`) });
      // ── Scroll proof (t_2b34eebe): the brief requires "when the content is
      // taller than the screen the page scrolls". The staging login (email-
      // only, sms:false) fits even at 548px — so after the natural measures,
      // inject a 600px spacer INTO the content block and prove the page then
      // scrolls (scrollH > innerH) AND the bottom CTA becomes reachable by
      // scrolling (mechanism proof: scroll-container + min-height:auto work;
      // the old bug clipped content under the header with no scroll at all).
      const tall = await page.evaluate(() => {
        const block =
          document.querySelector('[data-testid="login-content"]') ??
          // verify: the centered content div is the h1's flex-col parent.
          document.querySelector('h1')?.parentElement;
        if (!block) return null;
        const sp = document.createElement('div');
        sp.style.height = '600px';
        block.appendChild(sp);
        return true;
      });
      await page.waitForTimeout(300);
      const scrollProof = await page.evaluate(() => {
        // The (auth) scroller is <main class="scroll-container"> (the auth
        // layout's overflow-y-auto flex child) — the DOCUMENT never scrolls
        // inside the MobileFrame shell. Measure THAT scroller.
        const scroller = document.querySelector('main');
        const scrolls = scroller ? scroller.scrollHeight > scroller.clientHeight + 1 : false;
        const cta = [...document.querySelectorAll('button')].find((b) =>
          /Continue|متابعة|المتابعة|Verify|تحقق/.test(b.textContent || ''),
        );
        let reachable = false;
        if (cta) {
          cta.scrollIntoView({ block: 'center' });
          const b = cta.getBoundingClientRect();
          reachable = b.top >= 0 && b.bottom <= window.innerHeight + 1;
        }
        return {
          scrolls,
          ctaReachable: reachable,
          scrollH: scroller ? scroller.scrollHeight : 0,
          clientH: scroller ? scroller.clientHeight : 0,
        };
      });
      await page.screenshot({ path: path.join(OUT, `t2b34-${c.name}-tall.png`) });
      const scrollOk = scrollProof.scrolls && scrollProof.ctaReachable;
      results.push({ case: c.name, pass: pass && scrollOk, ...r, scrollProof });
      console.log(`${c.name}: ${pass && scrollOk ? 'PASS' : 'FAIL'} headingTop=${r.headingBox?.top} headerBottom=${r.headerBottom} overlaps=${JSON.stringify(r.overlaps)} | naturalScrolls=${r.scrolls} tallScrolls=${scrollProof.scrolls} ctaReachable=${scrollProof.ctaReachable} (main ${scrollProof.scrollH}>${scrollProof.clientH})`);
      console.log(`  heading="${r.heading}" box=${JSON.stringify(r.headingBox)}`);
    } catch (e) {
      results.push({ case: c.name, pass: false, error: String(e).slice(0, 200) });
      console.log(`${c.name}: ERROR ${String(e).slice(0, 200)}`);
    }
    await ctx.close();
  }
  await browser.close();
  const failed = results.filter((r) => !r.pass);
  console.log(`\nRESULT: ${results.length - failed.length}/${results.length} PASS`);
  if (failed.length) process.exit(1);
})();
