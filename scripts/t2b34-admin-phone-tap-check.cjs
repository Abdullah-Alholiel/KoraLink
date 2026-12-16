#!/usr/bin/env node
/** t_2b34eebe r1 — after the sms:false Email decision, a deliberate Phone
 * tab tap must STAND (tabs free; PR-Agent r1 clamp bug regression probe). */
const path = require('path');
const PW_CORE = `${process.env.HOME}/.npm/_npx/705bc6b22212b352/node_modules/playwright-core`;
const { chromium } = require(PW_CORE);
const EXE = process.env.PW_CHROMIUM || `${process.env.HOME}/.cache/ms-playwright/chromium-1234/chrome-linux/chrome`;
const BASE = process.env.ADMIN_BASE || 'http://localhost:3002';

(async () => {
  const browser = await chromium.launch({ executablePath: EXE, args: ['--no-sandbox'] });
  const ctx = await browser.newContext({ viewport: { width: 375, height: 664 }, hasTouch: true, isMobile: true });
  const page = await ctx.newPage();
  await page.goto(`${BASE}/login`, { waitUntil: 'domcontentloaded', timeout: 45000 });
  await page.waitForSelector('[role="tablist"]', { timeout: 10000 });
  await page.waitForTimeout(500);
  const emailSel = await page.getByRole('tab', { name: /email/i }).getAttribute('aria-selected');
  // Deliberate Phone tap.
  await page.getByRole('tab', { name: /phone/i }).click();
  await page.waitForTimeout(500);
  const afterPhoneTap = await page.evaluate(() => ({
    phone: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent.trim(),
    phoneInput: !!document.querySelector('#login-phone'),
  }));
  await page.screenshot({ path: path.join(__dirname, 'artifacts', 't2b34-admin-phone-tap-stands.png') });
  const pass =
    emailSel === 'true' &&
    /phone/i.test(afterPhoneTap.phone ?? '') &&
    afterPhoneTap.phoneInput;
  console.log(JSON.stringify({ pass, emailSel, afterPhoneTap }, null, 1));
  await browser.close();
  process.exit(pass ? 0 : 1);
})();
