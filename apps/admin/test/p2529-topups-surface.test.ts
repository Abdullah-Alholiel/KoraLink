// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * P2-529 (run #303) — admin wallet top-up surface truth pins:
 *  1. i18n: the `topups` namespace exists EN+AR with equal key counts; the
 *     four confirm keys exist both locales; parity of the whole catalog.
 *  2. MONEY SAFETY: the page must NOT talk to Moyasar or the wallet writers
 *     directly — verify/reconcile ride the admin API's guarded endpoints.
 *     Tripwire bans raw moyasar/payment-URL strings from the page source.
 *  3. Money renders as the API's EXACT strings (amountSar rendered with the
 *     currency label, never re-formatted through a float helper).
 */
const PAGE = join(__dirname, '..', 'src', 'app', '(dashboard)', 'topups', 'page.tsx');
const EN = JSON.parse(readFileSync(join(__dirname, '..', 'src', 'messages', 'en.json'), 'utf8'));
const AR = JSON.parse(readFileSync(join(__dirname, '..', 'src', 'messages', 'ar.json'), 'utf8'));

function leaves(obj: unknown, prefix = ''): string[] {
  if (obj === null || typeof obj !== 'object') return [prefix];
  return Object.entries(obj as Record<string, unknown>).flatMap(([k, v]) =>
    leaves(v, prefix ? `${prefix}.${k}` : k),
  );
}

describe('P2-529 — admin topups surface truth pins', () => {
  it('topups namespace exists EN+AR with equal key counts (31 keys)', () => {
    expect(Object.keys(EN.topups ?? {}).length).toBe(31);
    expect(Object.keys(AR.topups ?? {}).length).toBe(31);
    expect(Object.keys(EN.topups).sort()).toEqual(Object.keys(AR.topups).sort());
  });

  it('the four confirm keys + status.credited exist in BOTH locales', () => {
    for (const key of [
      'topupVerifyConfirmTitle',
      'topupVerifyConfirmMessage',
      'topupReconcileConfirmTitle',
      'topupReconcileConfirmMessage',
    ]) {
      expect(typeof EN.confirm[key]).toBe('string');
      expect(typeof AR.confirm[key]).toBe('string');
    }
    expect(typeof EN.status.credited).toBe('string');
    expect(typeof AR.status.credited).toBe('string');
  });

  it('whole catalog stays in EN/AR leaf parity', () => {
    const en = leaves(EN).sort();
    const ar = leaves(AR).sort();
    expect(en).toEqual(ar);
  });

  it('page routes money ONLY through the guarded admin endpoints (tripwire)', () => {
    const src = readFileSync(PAGE, 'utf8');
    // The guarded endpoints are the ONLY money URLs on the page.
    expect(src.includes('/admin/topup-intents/')).toBe(true);
    // No raw Moyasar host / direct wallet-writer URLs may appear.
    expect(/moyasar\.com|\/v1\/payments/.test(src)).toBe(false);
    expect(src.includes('/wallet/topup/verify')).toBe(false);
    // The POST bodies/URLs are exactly the two admin actions.
    expect(src.includes('`/admin/topup-intents/${id}/verify`')).toBe(true);
    expect(src.includes("'/admin/topup-intents/reconcile'")).toBe(true);
  });

  it('money renders as the API exact string + currency label (never a float re-format)', () => {
    const src = readFileSync(PAGE, 'utf8');
    // Both renders (row cell + drawer) use the exact string form.
    expect(src.match(/\{selected\.amountSar\} \{selected\.currency\}/g)?.length).toBe(1);
    expect(src.includes('{t.amountSar} {t.currency}')).toBe(true);
    // Guard against reintroducing a float formatter on the string.
    expect(/formatMoney\(.*amountSar/.test(src)).toBe(false);
    expect(/parseFloat\(.*amountSar/.test(src)).toBe(false);
  });

  it('RBAC: verify + reconcile actions are capability-gated (topup.verify / topup.reconcile)', () => {
    const src = readFileSync(PAGE, 'utf8');
    expect(src.includes("can(role, 'topup.verify')")).toBe(true);
    expect(src.includes("can(role, 'topup.reconcile')")).toBe(true);
  });
});

describe('P2-530 — topups surface polish pins (run #304)', () => {
  it('status legend renders all three statuses with truthful i18n copy (both locales)', () => {
    // Truth rules: pending = no money landed; failed = no money moved +
    // re-heal possibility; credited = verified + landed. EN asserts English
    // truth phrases; AR asserts the Arabic equivalents (own test below).
    expect(EN.topups.legendPending).toContain('no money has landed');
    expect(EN.topups.legendFailed).toContain('no money moved');
    expect(EN.topups.legendFailed).toContain('credit');
    expect(EN.topups.legendCredited).toContain('landed');
    const src = readFileSync(PAGE, 'utf8');
    expect(src.includes('legendPending')).toBe(true);
    expect(src.includes('legendCredited')).toBe(true);
    expect(src.includes('legendFailed')).toBe(true);
  });

  it('date-range filter rides the SAME query string as table AND CSV export', () => {
    const src = readFileSync(PAGE, 'utf8');
    expect(src.includes("qs.set('createdFrom', createdFrom)")).toBe(true);
    expect(src.includes("qs.set('createdTo', createdTo)")).toBe(true);
    // Native date inputs — no new picker dependency.
    expect((src.match(/type="date"/g) ?? []).length).toBe(2);
    // Filter changes reset pagination.
    expect(src.includes('setPage(1)')).toBe(true);
  });

  it('drawer copy affordance exists with clipboard + fallback, i18n labels both locales', () => {
    const src = readFileSync(PAGE, 'utf8');
    expect(src.includes('copyPaymentId')).toBe(true);
    expect(src.includes('navigator.clipboard?.writeText')).toBe(true);
    expect(src.includes("document.execCommand('copy')")).toBe(true);
    expect(typeof EN.topups.copyPaymentId).toBe('string');
    expect(typeof AR.topups.copyPaymentId).toBe('string');
    expect(typeof EN.topups.paymentIdCopied).toBe('string');
    expect(typeof AR.topups.paymentIdCopied).toBe('string');
  });

  it('AR truth pins: legend carries the no-money-moved + re-heal semantics', () => {
    expect(AR.topups.legendPending).toContain('لم يصل أي مبلغ');
    expect(AR.topups.legendFailed).toContain('لم يُسحب أي مبلغ');
    expect(AR.topups.legendFailed).toContain('إيداعه');
    expect(AR.topups.legendCredited).toContain('أُودع');
  });
});
