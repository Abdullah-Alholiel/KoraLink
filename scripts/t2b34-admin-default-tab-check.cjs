#!/usr/bin/env node
/** t_2b34eebe — admin login default-tab check: at phone size, staging
 * (sms.enabled=false) must OPEN on Email; both tabs stay; skeleton resolves.
 * The /health request is LOGGED (url + status) so the probe shows whether the
 * browser fetch reached the API and what it answered. */
const path = require('path');
const PW_CORE = `${process.env.HOME}/.npm/_npx/705bc6b22212b352/node_modules/playwright-core`;
const { chromium } = require(PW_CORE);
const EXE = process.env.PW_CHROMIUM || `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`;
const BASE = process.env.ADMIN_BASE || 'http://localhost:3002';

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 664 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  const errors = [];
  const health = [];
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 140)); });
  page.on('response', (res) => {
    if (String(res.url()).includes('/health')) health.push(`${res.status()} ${res.url()}`);
  });
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('[role="tablist"]', { timeout: 10000 });
  await page.waitForTimeout(800);
  const r = await page.evaluate(() => {
    const tabs = [...document.querySelectorAll('[role="tab"]')];
    const sel = tabs.map((t) => ({ label: t.textContent.trim(), selected: t.getAttribute('aria-selected') }));
    return {
      sel,
      emailInput: !!document.querySelector('#login-email'),
      phoneInput: !!document.querySelector('#login-phone'),
      skeleton: !!document.querySelector('[data-testid="login-channel-skeleton"]'),
      turnstile: !!document.querySelector('[data-testid="turnstile-widget"]'),
      w: window.innerWidth,
      h: window.innerHeight,
    };
  });
  await page.screenshot({ path: path.join(__dirname, 'artifacts', 't2b34-admin-email-default.png') });
  const emailTab = r.sel.find((s) => /email/i.test(s.label));
  const phoneTab = r.sel.find((s) => /phone/i.test(s.label));
  const pass =
    emailTab?.selected === 'true' &&
    phoneTab?.selected === 'false' &&
    r.emailInput && !r.phoneInput && !r.skeleton &&
    phoneTab && emailTab;
  console.log(JSON.stringify({ pass, healthResponses: health, ...r, consoleErrors: errors.slice(0, 4) }, null, 1));
  await browser.close();
  process.exit(pass ? 0 : 1);
})();
