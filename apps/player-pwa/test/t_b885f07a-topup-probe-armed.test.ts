import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const REPO = resolve(__dirname, '../../..');
const PROBE = readFileSync(resolve(REPO, 'scripts/verify-topup-form.mjs'), 'utf8');
const PROVIDER = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/providers/ObservabilityProvider.tsx'),
  'utf8',
);
const BANNER = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/components/common/ConsentBanner.tsx'),
  'utf8',
);
const SHEET = readFileSync(
  resolve(REPO, 'apps/player-pwa/src/components/layout/BottomSheet.tsx'),
  'utf8',
);

/**
 * The probe's CODE with every comment stripped.
 *
 * The source-string pins below matched the probe's own EXPLANATORY comments
 * as well as its code — e.g. the `waitForStableRect` docblock contains
 * "elementFromPoint()", so DELETING the actual hit-test left the guard green
 * (PR-Agent r5 MINOR). A pin that can be satisfied by prose is not a guard:
 * every code-level assertion below must run against this stripped source.
 *
 * The scanner is a proper character walk (STRING / TEMPLATE / REGEX / COMMENT
 * states), NOT a quote-parity heuristic: a heuristic truncated at the first
 * `//` on any even-quote line, including a `//` INSIDE a string literal such
 * as 'https://…' — which mangled the code so `toContain` pins could
 * false-fail and `not.toContain` pins could false-pass (PR-Agent r6 MINOR).
 */
function stripComments(src: string): string {
  let out = '';
  let i = 0;
  let state: 'code' | 'line' | 'block' | 'str' | 'tmpl' | 'regex' = 'code';
  const n = src.length;
  while (i < n) {
    const c = src[i];
    const next = src[i + 1];
    if (state === 'code') {
      if (c === '/' && next === '/') { state = 'line'; i += 2; continue; }
      if (c === '/' && next === '*') { state = 'block'; i += 2; continue; }
      if (c === '"' || c === "'") { state = 'str'; out += c; i += 1; continue; }
      if (c === '`') { state = 'tmpl'; out += c; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (state === 'line') {
      if (c === '\n') { state = 'code'; out += '\n'; }
      i += 1; continue;
    }
    if (state === 'block') {
      if (c === '*' && next === '/') { state = 'code'; i += 2; continue; }
      if (c === '\n') out += '\n'; // keep line numbering stable
      i += 1; continue;
    }
    if (state === 'str') {
      if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
      out += c;
      if (c === '"' || c === "'") state = 'code';
      i += 1; continue;
    }
    if (state === 'tmpl') {
      if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
      if (c === '`') { out += c; state = 'code'; i += 1; continue; }
      out += c; i += 1; continue;
    }
    if (state === 'regex') {
      if (c === '\\') { out += c + (next ?? ''); i += 2; continue; }
      if (c === '[') {
        // a character class may contain ']' — skip to its close
        let j = i + 1;
        while (j < n && src[j] !== ']') j += src[j] === '\\' ? 2 : 1;
        out += src.slice(i, j + 1);
        i = j + 1; continue;
      }
      if (c === '/') { out += c; state = 'code'; i += 1; continue; }
      out += c; i += 1; continue;
    }
  }
  return out;
}

/**
 * A regex literal is only a regex where a VALUE may start — after one of
 * these tokens. Elsewhere a `/` starts a division (which must NOT be treated
 * as a comment) and the scanner stays in `code`.
 */
function stripCommentsWithRegex(src: string): string {
  // Pre-mask the regex literals so the character walk can skip them: find
  // `/…/flags` occurrences that follow a value position.
  const REGEX_AFTER = /([=(,:[!&|?{;]|^|return|typeof|case|in|of|new)\s*$/;
  let masked = '';
  let i = 0;
  const n = src.length;
  while (i < n) {
    const c = src[i];
    if (c === '"' || c === "'" || c === '`') {
      const quote = c;
      masked += c; i += 1;
      while (i < n) {
        if (src[i] === '\\') { masked += src[i] + (src[i + 1] ?? ''); i += 2; continue; }
        masked += src[i];
        if (src[i] === quote) { i += 1; break; }
        i += 1;
      }
      continue;
    }
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i += 1;
      continue;
    }
    if (c === '/' && src[i + 1] === '*') {
      i += 2;
      while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i += 1;
      i += 2;
      continue;
    }
    if (c === '/') {
      const before = masked.slice(-40);
      if (REGEX_AFTER.test(before)) {
        // a regex literal — copy it verbatim
        let j = i + 1;
        let inClass = false;
        while (j < n) {
          if (src[j] === '\\') { j += 2; continue; }
          if (src[j] === '[') inClass = true;
          else if (src[j] === ']') inClass = false;
          else if (src[j] === '/' && !inClass) break;
          else if (src[j] === '\n') break;
          j += 1;
        }
        masked += src.slice(i, j + 1);
        i = j + 1;
        while (i < n && /[a-z]/.test(src[i])) { masked += src[i]; i += 1; }
        continue;
      }
    }
    masked += c; i += 1;
  }
  return stripComments(masked);
}

const PROBE_CODE = stripCommentsWithRegex(PROBE);

/**
 * t_b885f07a — the H7 top-up probe went BLIND when the analytics-consent
 * banner landed (t_21195f09): the banner (fixed bottom-3 z-[80]) sits OVER
 * the bottom sheet (z-[70]) and swallowed the probe's first click
 * ("subtree intercepts pointer events"). The probe failed before it ever
 * reached the form, so it could no longer detect a real top-up regression.
 *
 * These pins keep that from happening again:
 *  1. the probe seeds the ANALYTICS CONSENT KEY the APP actually reads —
 *     a drifted key would silently blind the probe again;
 *  2. the probe dismisses the banner defensively if it renders anyway;
 *  3. the probe HIT-TESTS the CTA (visibility alone is not enough — the
 *     button can be visible and unpickable);
 *  4. the probe has negative-control fault modes that MUST fail;
 *  5. the deploy gate keeps H7 ADVISORY (a red H7 must not fail a deploy).
 */
describe('t_b885f07a — H7 top-up probe stays armed against overlays', () => {
  it('the app and the probe agree on the analytics-consent storage key', () => {
    const appKey = PROVIDER.match(/ANALYTICS_CONSENT_KEY\s*=\s*'([^']+)'/)?.[1];
    expect(appKey).toBeTruthy();
    expect(appKey).toBe('koralink.analytics-consent.v1');

    // The probe must seed THAT key — a hardcoded copy that drifts is exactly
    // how the probe goes blind again.
    const probeKey = PROBE.match(/ANALYTICS_CONSENT_KEY\s*=\s*'([^']+)'/)?.[1];
    expect(probeKey).toBe(appKey);

    // ...and it must actually seed it (not merely name it).
    expect(PROBE_CODE).toContain('localStorage.setItem(consentKey, consentValue)');
    expect(PROBE_CODE).toContain('ANALYTICS_CONSENT_KEY, SEEDED_CONSENT');
  });

  it('the banner only renders while NO decision is stored (so a seeded key hides it)', () => {
    expect(BANNER).toContain('readAnalyticsConsent() === null');
    expect(BANNER).toContain('setVisible(true)');
  });

  it('the probe dismisses the banner defensively if it renders anyway', () => {
    expect(PROBE_CODE).toContain('consent-banner');
    // It must DECLINE, never accept: accepting would GRANT analytics consent
    // and open a posthog.com connection — the exact network dependency the
    // 'denied' seed exists to avoid (PR-Agent r1 MINOR).
    expect(PROBE_CODE).toContain('consent-decline');
    expect(PROBE_CODE).not.toContain("getByTestId('consent-accept').click");
  });

  it('the probe asserts the CTA SETTLED before it hit-tests it', () => {
    // An unsettled rect (the sheet slides up over 350ms) yields a misleading
    // hit-test verdict; the wait's result must be part of the PASS condition
    // (PR-Agent r1 MINOR). CODE only — the docblock mentions the same words.
    expect(PROBE_CODE).toContain('const ctaSettled = await waitForStableRect');
    expect(PROBE_CODE).toMatch(/ctaSettled &&/);
  });

  it('the probe HIT-TESTS the CTA — visibility alone is not enough', () => {
    // CODE only (PROBE_CODE strips the comments): a docblock mentioning
    // "elementFromPoint" must not satisfy this guard.
    expect(PROBE_CODE).toContain('elementFromPoint');
    expect(PROBE_CODE).toContain('hittable');
    // The hit-test must be part of the PASS condition, not just reported.
    expect(PROBE_CODE).toMatch(/ctaHittable\.found\s*&&\s*ctaHittable\.hittable/);
    // ...and the click itself must be part of it too.
    expect(PROBE_CODE).toMatch(/ctaClick === 'CLICKED'/);
  });

  it('the probe carries negative-control fault modes (it can still FAIL)', () => {
    for (const mode of ['overlay-on-cta', 'hidden-pay-button', 'transparent-pay-button', 'no-stylesheet']) {
      expect(PROBE_CODE).toContain(mode);
    }
    expect(PROBE_CODE).toContain('FAULT_MODES');
    // An unknown mode must be rejected (exit 2), never silently ignored.
    expect(PROBE_CODE).toContain('unknown --fault mode');
  });

  it('a fault that CANNOT be applied is a FAIL, not a silent pass', () => {
    // The vendor is external: if Moyasar changes its markup or stops
    // matching link[href*="moyasar.css"], a skipped injection would make the
    // negative control PASS a broken page (PR-Agent r2 MINOR).
    expect(PROBE_CODE).toContain("faultApplied = applied.applied ? 'applied' : 'not-applied'");
    expect(PROBE_CODE).toMatch(/FAULT === 'none' \|\| faultApplied === 'applied'/);
    // ...and it must never silently skip: no bare early return.
    expect(PROBE_CODE).not.toMatch(/if \(!submit\) return;/);
  });

  it('the vendor stylesheet outranks inline styles — the faults must use !important', () => {
    // The vendor CSS is written with !important on every utility it owns, so
    // a plain inline style would be DEFEATED and the negative control would
    // falsely pass. Pin the injection form so that cannot regress.
    expect(PROBE_CODE).toContain("setProperty('display', 'none', 'important')");
    expect(PROBE_CODE).toContain("setProperty('background-color', 'rgba(0, 0, 0, 0)', 'important')");
  });

  it('the deploy gate keeps H7 ADVISORY (a red H7 must not fail a deploy)', () => {
    const deploy = readFileSync(resolve(REPO, 'scripts/deploy-staging.sh'), 'utf8');
    expect(deploy).toContain('node scripts/verify-topup-form.mjs');
    // The probe's exit code must be captured and branched on — NOT `die`:
    // a red H7 prints [FAIL] … for the run report to escalate, and the
    // deploy still completes.
    const h7Start = deploy.indexOf('H7_EXIT=0');
    expect(h7Start).toBeGreaterThan(-1);
    const h7Block = deploy.slice(h7Start);
    expect(h7Block).toContain('node scripts/verify-topup-form.mjs || H7_EXIT=$?');
    expect(h7Block).toContain('[FAIL] H7 top-up card form real-browser check');
    // The WHOLE H7 block must be free of a deploy-aborting `die` — not just
    // its first 600 characters (PR-Agent r7 MINOR: a `die` appended deeper
    // into the block would have silently passed the bounded scan).
    expect(h7Block).not.toContain('die ');
  });

  it('the probe exercises BOTH locales', () => {
    // If a refactor dropped the Arabic leg, the whole suite would stay green
    // while Arabic top-up silently lost its post-deploy check — the very
    // blindness this PR fixes, for one locale only (PR-Agent r7 MINOR).
    expect(PROBE_CODE).toMatch(/for \(const locale of \['ar', 'en'\]\)/);
    // ...and the locale-specific copy must be there for both.
    expect(PROBE_CODE).toContain('المتابعة إلى الدفع بالبطاقة');
    expect(PROBE_CODE).toContain('Continue to card payment');
    expect(PROBE_CODE).toContain("'شحن'");
    expect(PROBE_CODE).toContain("'Top Up'");
  });

  it('the H7 block survives `set -e` and tells exit 2 from exit 1', () => {
    // `set -euo pipefail` is active in deploy-staging.sh: a bare probe call
    // that returns 1 would ABORT the deploy, which would break the whole
    // advisory contract. The call must be guarded.
    const deploy = readFileSync(resolve(REPO, 'scripts/deploy-staging.sh'), 'utf8');
    expect(deploy).toContain('node scripts/verify-topup-form.mjs || H7_EXIT=$?');
    // exit 2 = the probe could not RUN (dev-login throttled, no Chromium) —
    // an environment problem, never "the payment form is broken for real users".
    expect(deploy).toContain('[SKIP] H7 top-up card form real-browser check could not run');
    // exit 1 = the form really is broken → escalate.
    expect(deploy).toContain('[FAIL] H7 top-up card form real-browser check');
  });

  it('the probe treats a throttled dev-login as an ENVIRONMENT error (exit 2)', () => {
    // Consecutive probe runs trip the per-IP dev-login limit; an unhandled
    // 429 killed the run with a stack trace and no verdict.
    expect(PROBE_CODE).toContain('res.status === 429');
    expect(PROBE_CODE).toContain('[env-error]');
    // ...and it must be reported as an environment error, not as a form failure.
    expect(PROBE_CODE).toContain('process.exit(2)');
  });

  it('the browser launch is inside the environment guard too', () => {
    // chromium.launch() can itself throw (broken binary, wrong
    // LD_LIBRARY_PATH). Outside the guard it exited 1, which the deploy gate
    // prints as "the payment form is broken for real users" — the exact
    // phantom-outage verdict the exit-2 contract exists to prevent.
    const lines = PROBE.split('\n');
    const lineOf = (needle: string, from = 0): number => {
      for (let i = from; i < lines.length; i++) if (lines[i].includes(needle)) return i;
      return -1;
    };
    const guardIdx = lineOf('try {', lineOf('let token;'));
    const loginIdx = lineOf('await devLogin()');
    const launchIdx = lineOf('await chromium.launch(');
    const catchIdx = lineOf('} catch (e) {', guardIdx);
    const exitIdx = lineOf('process.exit(2)', catchIdx);
    expect(guardIdx).toBeGreaterThan(-1);
    // The order must be: try → devLogin → chromium.launch → catch → exit(2).
    expect(loginIdx).toBeGreaterThan(guardIdx);
    expect(launchIdx).toBeGreaterThan(loginIdx);
    expect(catchIdx).toBeGreaterThan(launchIdx);
    expect(exitIdx).toBeGreaterThan(catchIdx);
  });

  it('the deploy script keeps the deploy-dir publish and the H8 chunk check', () => {
    // Regression guard on MY OWN diff: this task touches only the H7 block.
    // An earlier revision of this branch carried a STALE deploy-staging.sh
    // (copied from a branch that predated PR #395) and silently reverted
    // the deploy-dir publish + the H8 served-chunks probe — a CRITICAL
    // regression the PR-Agent caught. The base must stay intact.
    const deploy = readFileSync(resolve(REPO, 'scripts/deploy-staging.sh'), 'utf8');
    expect(deploy).toContain('publish-standalone.mjs');   // STEP 5 deploy-dir swap
    expect(deploy).toContain('H8 served chunks');         // the outage detector
    expect(deploy).toContain('check-served-chunks.sh');
  });

  it('an environment failure exits 2, an APP defect exits 1', () => {
    // A page that never loaded (goto timeout, connection reset, target
    // closed) is an environment problem; a page that loaded but is missing
    // the Top Up button is a BROKEN WALLET and must stay a hard failure.
    // Both were classified as pass:false, so the gate printed "the payment
    // form is broken for real users" for a transient (PR-Agent r4 MINOR).
    expect(PROBE_CODE).toContain('env: environment');
    expect(PROBE_CODE).toContain('failed.every((r) => r.env)');
    // The environment branch exits 2 BEFORE the fail branch.
    const envExit = PROBE_CODE.indexOf('process.exit(2);', PROBE_CODE.indexOf('failed.every'));
    const failExit = PROBE_CODE.indexOf('process.exit(1);', PROBE_CODE.indexOf('failed.every'));
    expect(envExit).toBeGreaterThan(-1);
    expect(failExit).toBeGreaterThan(envExit);
    // The classifier must NOT treat a missing element as environmental.
    expect(PROBE_CODE).not.toMatch(/environment\s*=\s*[^;]*TimeoutError/);
  });

  it('the backstop reports whether it ACTUALLY dismissed the banner', () => {
    // A swallowed click timeout would claim the banner was dismissed while it
    // still covers the sheet — degrading the diagnosis of the overlay-defect
    // class this probe exists to catch (PR-Agent r4 MINOR).
    expect(PROBE_CODE).toContain("'decline-backstop-FAILED'");
    expect(PROBE_CODE).not.toContain(".click({ timeout: 8000 }).catch(() => {})");
  });

  it('the CTA must ATTACH before the stability wait spends its budget', () => {
    // Without this wait the stability check spends its whole 15s budget on a
    // locator that has not attached yet (slow staging hydration) and fails an
    // otherwise healthy run (PR-Agent r5 MINOR).
    expect(PROBE_CODE).toContain("continueBtn.waitFor({ state: 'attached'");
  });

  it('the browser teardown cannot change the verdict', () => {
    // browser.close() can throw (Chromium already crashed); an unhandled
    // rejection there exits 1 → the gate would print "the payment form is
    // broken for real users" for a teardown problem (PR-Agent r5 MINOR).
    expect(PROBE_CODE).toContain('browser.close().catch(');
  });

  it('the code-level pins are NOT satisfiable by prose', () => {
    // The comment-stripper must actually strip: a docblock mentioning
    // "elementFromPoint" must NOT satisfy the hit-test pin (PR-Agent r5).
    expect(PROBE).toContain('elementFromPoint');       // the prose still has it
    expect(PROBE_CODE).not.toContain('elementFromPoint() returns null'); // the prose is gone
    expect(PROBE_CODE.length).toBeLessThan(PROBE.length);
  });

  it('the stripper does not mangle a // inside a string literal', () => {
    // The probe builds URLs as `https://${TS_NET}:10000` — a `//` inside a
    // template literal / string. A quote-parity heuristic truncated the code
    // at that slash, so `toContain` pins could false-fail and
    // `not.toContain` pins could false-pass (PR-Agent r6 MINOR).
    const withUrl = "const PWA = `https://${TS_NET}:10000`; // a comment\nconst X = 1;";
    const stripped = stripCommentsWithRegex(withUrl);
    expect(stripped).toContain('https://${TS_NET}:10000');
    expect(stripped).not.toContain('a comment');
    expect(stripped).toContain('const X = 1;');
  });

  it('the z-ladder still puts the banner ABOVE the bottom sheet (consent stays reachable)', () => {
    // Regression guard on the APP-side decision: lowering the consent banner
    // below the sheet ladder (z-[70]) would make the consent buttons
    // UNREACHABLE while a sheet is open (measured: accept/decline clicks
    // become INTERCEPTED_BY_OVERLAY). The banner stays above the sheet; the
    // PROBE handles the banner instead.
    expect(BANNER).toContain('z-[80]');
    expect(SHEET).toContain('z-[70]');
  });
});
