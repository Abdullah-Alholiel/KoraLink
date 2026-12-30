import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run #277 (worker request D-20261216-01): the privacy notice must describe
// processing AS IT RUNS at the launch state — SMS/OTP is off (email codes are
// live; /health carries sms.enabled=false), push is off (no VAPID keys; the
// same not-active-at-launch pattern run #273/#274 established for analytics),
// and the terms must carry the DRAFT free-beta clause the lawyer package asks
// about (questions.md Q10). This tripwire bans regression to the "active
// channel" phrasings and pins the new truths.

const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf-8');

describe('launch-state legal copy truth (run #277, D-20261216-01)', () => {
  const enRaw = read('src/messages/en.json');
  const arRaw = read('src/messages/ar.json');
  const en = JSON.parse(enRaw).legal;
  const ar = JSON.parse(arRaw).legal;

  it('EN/AR message files keep exact leaf-key parity (deep walk, PR-Agent r2 on PR #386)', () => {
    // Deep recursive walk — a nested object added under one locale only must
    // fail this pin, not just top-level legal keys.
    const leafPaths = (o: unknown, prefix = ''): string[] => {
      if (o === null || typeof o !== 'object') return [prefix];
      return Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
        leafPaths(v, prefix ? `${prefix}.${k}` : k),
      );
    };
    const enTree = JSON.parse(enRaw);
    const arTree = JSON.parse(arRaw);
    expect(leafPaths(enTree).sort()).toEqual(leafPaths(arTree).sort());
    // the legal namespace specifically stays leaf-equal too
    expect(leafPaths(en).sort()).toEqual(leafPaths(ar).sort());
  });

  it('EN verification-data sentence states the EMAIL truth and no SMS claim', () => {
    expect(en.privacyDataCategoriesBody6).toContain('sent by email');
    expect(en.privacyDataCategoriesBody6).not.toContain('SMS');
    expect(en.privacyDataCategoriesBody6).toContain('disclosed here first');
  });

  it('AR verification-data sentence states the EMAIL truth (التحقق / البريد الإلكتروني)', () => {
    expect(ar.privacyDataCategoriesBody6).toContain('التحقق');
    expect(ar.privacyDataCategoriesBody6).not.toContain('الرسائل القصيرة');
    expect(ar.privacyDataCategoriesBody6).toContain('البريد الإلكتروني');
    // corruption guard: the verification word must be التحقق, never التحقيق
    expect(ar.privacyDataCategoriesBody6).not.toContain('التحقيق');
  });

  it('EN lawful-basis gates push behind not-active-at-launch', () => {
    expect(en.privacyLawfulBasisBody3).toContain('Push notifications are not active at launch');
    expect(en.privacyLawfulBasisBody3).not.toMatch(/^Consent: push notifications/);
    expect(en.privacyLawfulBasisBody3).toContain('withdraw consent');
  });

  it('AR lawful-basis gates push behind not-active-at-launch', () => {
    expect(ar.privacyLawfulBasisBody3).toContain('غير مفعّلة عند الإطلاق');
    expect(ar.privacyLawfulBasisBody3).not.toContain('الموافقة: الإشعارات الفورية،');
  });

  it('EN sharing qualifies BOTH SMS and push as not active (no data flows today)', () => {
    expect(en.privacySharingBody1).toContain('not active at launch');
    expect(en.privacySharingBody1).toContain('no SMS or push service receives your data today');
    // hosting + analytics truths from prior cycles stay intact
    expect(en.privacySharingBody1).toContain('servers inside the Kingdom (Riyadh)');
    expect(en.privacySharingBody1).toContain('PostHog');
  });

  it('AR sharing qualifies BOTH SMS and push as not active (no data flows today)', () => {
    expect(ar.privacySharingBody1).toContain('غير مفعّلة عند الإطلاق');
    // PR-Agent r1 (PR #386): the qualifier must jointly cover Unifonic AND
    // push — the plural dual form (فهما غير مفعّلين) attaches to both.
    expect(ar.privacySharingBody1).toContain('فهما غير مفعّلين عند الإطلاق');
    expect(ar.privacySharingBody1).toContain('لا يستلم أي مزود رسائل قصيرة أو إشعارات بياناتك اليوم');
    expect(ar.privacySharingBody1).toContain('داخل المملكة (الرياض)');
    // corruption guards: no typo forms reintroduced
    expect(ar.privacySharingBody1).not.toContain('مفعّلك');
    expect(ar.privacySharingBody1).not.toContain('البطاكات');
  });

  it('EN terms carry the DRAFT free-beta clause (venues paid offline, data may reset)', () => {
    expect(en.termsPaymentsBody4).toContain('venues are paid directly outside the app');
    expect(en.termsPaymentsBody4).toContain('not the payment intermediary');
    expect(en.termsPaymentsBody4).toContain('Beta data may be reset');
    expect(en.termsPaymentsBody4).toContain('DRAFT');
    // the fee-line truth from PRs #347/#348 stays intact
    expect(en.termsPaymentsBody4).toContain('includes the platform margin');
    expect(en.termsPaymentsBody4).toContain('shown as its own line before you pay');
  });

  it('AR terms carry the DRAFT free-beta clause (venues paid offline, data may reset)', () => {
    expect(ar.termsPaymentsBody4).toContain('خارج التطبيق');
    expect(ar.termsPaymentsBody4).toContain('ليس وسيط الدفع');
    expect(ar.termsPaymentsBody4).toContain('تُعاد بيانات فترة التجربة');
    expect(ar.termsPaymentsBody4).toContain('مسودة');
    expect(ar.termsPaymentsBody4).toContain('هامش المنصة');
    expect(ar.termsPaymentsBody4).toContain('يُعرض كبند منفصل قبل الدفع');
    // PR-Agent r1 (PR #386): brand name consistency — the legal namespace
    // writes the entity with a space everywhere (privacyIntro, termsIntro).
    expect(ar.termsPaymentsBody4).toContain('«كورا لينك»');
    expect(ar.termsPaymentsBody4).not.toContain('كورالينك');
  });

  it('effective date advances with the material change (16 December 2026)', () => {
    expect(en.lastUpdatedValue).toBe('16 December 2026');
    expect(ar.lastUpdatedValue).toBe('١٦ ديسمبر ٢٠٢٦');
    expect(enRaw).not.toContain('13 November 2026');
    expect(arRaw).not.toContain('١٣ نوفمبر ٢٠٢٦');
  });
});
