import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

// Run #218 (D-20261119-02, Life-OS worker request D-20261118-02): the legal
// drafts go to a lawyer NOW (launch critical path) — every claim that is false
// as of today must stay out of these pages. This tripwire bans the known
// false-today phrasings so a copy revert cannot silently reintroduce them.
// Cutover flip (2026-11-29 card 1, cutover-flip-checklist §1): production has
// run on the Riyadh VPS inside the Kingdom since 2026-11-16, so the hosting
// pins INVERTED — the OLD "outside now, moves at launch" phrasings are banned
// and the inside-Kingdom truth is REQUIRED (flip + pins live in the SAME
// commit, owner decision D-20261106-01). The remaining pins are unchanged:
//   - login is phone OR email OTP (email OTP live since run #46) — a
//     Saudi-phone-only claim is false today;
//   - the auth cookie is Secure only when COOKIE_SECURE=true (guaranteed in
//     production; unconditional "Secure" overclaims for staging).

// This spec lives in test/ (NOT test/lib/) — one level up = the PWA package root.
const ROOT = resolve(__dirname, '..');
const read = (p: string) => readFileSync(resolve(ROOT, p), 'utf-8');

describe('legal copy truth pins (run #218 D-20261119-02)', () => {
  const enRaw = read('src/messages/en.json');
  const arRaw = read('src/messages/ar.json');
  const en = JSON.parse(enRaw).legal;
  const ar = JSON.parse(arRaw).legal;

  it('EN legal ns states the post-cutover hosting truth (inside the Kingdom, Riyadh)', () => {
    expect(en.privacySharingBody1).toContain('servers inside the Kingdom (Riyadh)');
    expect(en.privacyTransfersBody1).toContain('run on servers inside the Kingdom (Riyadh)');
    expect(en.privacyTransfersBody1).not.toContain('currently run outside the Kingdom');
    expect(en.privacyTransfersBody1).not.toContain('move inside the Kingdom at launch');
    // Full-file bans: the pre-cutover "moves at launch" phrasings must not
    // reappear anywhere in the legal copy.
    expect(enRaw).not.toMatch(/outside the Kingdom; at launch/);
    // Scoped to hosting-outside context (PR-Agent r1): a generic "currently
    // runs …" status banner elsewhere in the app copy must NOT trip this pin.
    expect(enRaw).not.toMatch(/currently (?:run|hosts?)[a-z ]{0,20}outside the Kingdom/);
    expect(enRaw).not.toMatch(/move inside the Kingdom at launch/);
    expect(enRaw).not.toMatch(/planned to move inside the Kingdom/);
  });

  it('AR legal ns mirrors the post-cutover hosting truth (داخل المملكة, الرياض)', () => {
    expect(ar.privacySharingBody1).toContain('على خوادم داخل المملكة (الرياض)');
    expect(ar.privacyTransfersBody1).toContain('على خوادم داخل المملكة (الرياض)');
    expect(ar.privacyTransfersBody1).not.toContain('حالياً خارج المملكة');
    expect(ar.privacyTransfersBody1).not.toContain('عند الإطلاق');
    // Full-file bans: "currently outside the Kingdom" and the launch-move
    // phrasing must not reappear anywhere in the Arabic legal copy. The bare
    // phrase عند الإطلاق stays LEGAL elsewhere (termsPaymentsBody3 carries
    // "لا تتوفر خدمة السحب عند الإطلاق" until the §4.5 go-live flip rides its
    // own release) — only the hosting phrasings are banned here.
    // PR-Agent r1 hardening: match on a diacritic-stripped copy so a revert
    // pasted in the alternate tanween encoding (fathatan on the ya vs after
    // the alef — renders identically) cannot evade the ban; the semicolon
    // between phrases is optional and ASCII-tolerant.
    const arBare = arRaw.replace(/[\u064B-\u065F\u0670]/g, '');
    expect(arBare).not.toMatch(/حاليا\s*خارج المملكة/);
    expect(arBare).not.toMatch(/خارج المملكة[؛;]?\s*(وتنتقل|ومن المخطط)/);
    expect(arRaw).not.toMatch(/عند الإطلاق إلى خوادم داخل المملكة/);
  });

  it('EN never claims Saudi-phone-only signup (email OTP exists)', () => {
    expect(enRaw).not.toMatch(/Saudi phone number/);
    expect(en.privacyChildrenBody1).toMatch(/phone number or email address verified by one-time code/);
    expect(en.termsAccountsBody1).toMatch(/phone number or email address verified by one-time code/);
  });

  it('AR never claims Saudi-phone-only signup (رقم سعودي banned)', () => {
    expect(arRaw).not.toContain('رقماً سعودياً');
    expect(ar.privacyChildrenBody1).toContain('رقماً للهاتف أو عنوان بريد إلكتروني');
    expect(ar.termsAccountsBody1).toContain('رقماً للهاتف أو عنوان بريد إلكتروني');
  });

  it('cookie claims scope Secure to production (privacyCookiesBody1 AND privacySecurityBody1 — r2 pin covers the section-10 overclaim too)', () => {
    expect(enRaw).not.toContain('(HttpOnly, Secure),');
    expect(en.privacyCookiesBody1).toContain('Secure in production');
    expect(ar.privacyCookiesBody1).toContain('Secure في بيئة الإنتاج');
    expect(en.privacySecurityBody1).toContain('Secure in production');
    expect(ar.privacySecurityBody1).toContain('في بيئة الإنتاج');
  });

  it('AR termsAccountsBody1 carries the one-time qualifier (EN/AR legal-meaning parity — r2)', () => {
    expect(ar.termsAccountsBody1).toContain('برمز لمرة واحدة');
    expect(en.termsAccountsBody1).toContain('verified by one-time code');
  });

  // Run #253 (D-20261204-02 part 1): the package must state what the CODE does
  // today, not what we plan to do. Three truth pins:
  it('retention states offsite backups persist beyond the 30-day local cycle (upload-only offsite push)', () => {
    expect(en.privacyRetentionBody6).toContain('Local backups are overwritten on the normal 30-day cycle');
    expect(en.privacyRetentionBody6).toContain('offsite backup copies may be retained longer');
    expect(ar.privacyRetentionBody6).toContain('دورة النسخ الاعتيادية (٣٠ يوماً)');
    expect(ar.privacyRetentionBody6).toContain('خارج الموقع');
    // The old blanket claims must not reappear anywhere in the legal copy
    // (EN + AR — r3 PR-Agent tripwire gap on #346).
    expect(enRaw).not.toContain('backups are overwritten on the normal backup cycle (30 days)');
    expect(arRaw).not.toContain('تُستبدل النسخ الاحتياطية خلال دورة النسخ الاحتياطي الاعتيادية (٣٠ يوماً)');
  });

  it('portability lists the export scope (D-20261204-03: own chat/DMs/reviews now INCLUDED)', () => {
    expect(en.privacyRight5).toContain('machine-readable format');
    expect(en.privacyRight5).toContain('the match-lobby messages and personal messages you sent, your venue reviews');
    expect(ar.privacyRight5).toContain('بصيغة قابلة للقراءة آلياً');
    expect(ar.privacyRight5).toContain('رسائل غرف المباريات والرسائل الشخصية التي أرسلتها وتقييماتك للملاعب');
    // The PR-#346-era exclusion wording must not survive the inclusion build.
    expect(enRaw).not.toContain('match-lobby chat, personal messages and venue reviews are not included');
    expect(arRaw).not.toContain('ولا يشمل محادثات المباريات أو الرسائل الشخصية أو تقييمات الملاعب');
  });

  it('payments states the margin is embedded AND now itemised before payment (D-20261204-03)', () => {
    expect(en.termsPaymentsBody4).toContain('includes the platform margin');
    expect(en.termsPaymentsBody4).toContain('shown as its own line before you pay');
    expect(ar.termsPaymentsBody4).toContain('هامش المنصة');
    expect(ar.termsPaymentsBody4).toContain('يُعرض كبند منفصل قبل الدفع');
    // The old pre-payment disclosure claim is false today and banned catalog-wide.
    expect(enRaw).not.toContain('any platform fee is disclosed before payment');
    expect(arRaw).not.toContain('وأي رسوم منصة تُعلن قبل الدفع');
  });

  // D-20261214-01: launch runs with NEXT_PUBLIC_POSTHOG_KEY empty (owner
  // decision D-20261124-03) and initPostHog() is a no-op then — so the notice
  // must say analytics are NOT active at launch, never that they run today.
  it('analytics truth-at-launch: not active, disclosed before any switch-on (EN + AR)', () => {
    const EN_OFF = 'Product analytics are not active at launch';
    const AR_OFF = 'تحليلات الاستخدام غير مفعّلة عند الإطلاق';
    for (const key of ['privacySharingBody1', 'privacyCookiesBody1'] as const) {
      expect(en[key]).toContain(EN_OFF);
      expect(en[key]).toContain('disclose it here before it is enabled');
      expect(ar[key]).toContain(AR_OFF);
      expect(ar[key]).toContain('قبل تفعيلها');
      // Sentry crash reporting IS live and stays disclosed — including the EU
      // region qualifier on BOTH locales (the AR string is the legally
      // material transfer-safeguard disclosure; PR-Agent #379 r1 MINOR).
      expect(en[key]).toMatch(/Sentry[ (,]+EU region/);
      expect(ar[key]).toContain('Sentry');
      expect(ar[key]).toContain('منطقة الاتحاد الأوروبي');
    }
    // The old "analytics run today" phrasings are banned.
    expect(en.privacySharingBody1).not.toContain('product analytics (PostHog, US cloud)');
    expect(en.privacyCookiesBody1).not.toContain('product analytics run on PostHog (US cloud)');
    expect(ar.privacySharingBody1).not.toContain('وتحليلات الاستخدام (PostHog، سحابة أمريكية)');
    expect(ar.privacyCookiesBody1).not.toContain('وتُشغَّل تحليلات الاستخدام على PostHog');
    // Kingdom-hosting truth survives the reword.
    expect(en.privacySharingBody1).toContain('servers inside the Kingdom (Riyadh)');
    expect(ar.privacySharingBody1).toContain('على خوادم داخل المملكة (الرياض)');
    // Cookie/push-token content kept.
    expect(en.privacyCookiesBody1).toContain('Push tokens are stored only after you enable notifications');
    expect(ar.privacyCookiesBody1).toContain('رمز الإشعارات');
  });

  it('EN/AR full message catalogs keep equal leaf-key sets (D-20261214-01)', () => {
    const leaves = (o: Record<string, unknown>, p = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === 'object' ? leaves(v as Record<string, unknown>, `${p}${k}.`) : [`${p}${k}`],
      );
    const enLeaves = leaves(JSON.parse(enRaw)).sort();
    const arLeaves = leaves(JSON.parse(arRaw)).sort();
    expect(enLeaves.length).toBe(arLeaves.length);
    expect(enLeaves).toEqual(arLeaves);
  });

  it('truth-fix kept the draft-pending-lawyer framing and EN/AR leaf parity', () => {
    expect(Object.keys(en).sort()).toEqual(Object.keys(ar).sort());
    expect(en.draftBanner).toMatch(/Draft|pending lawyer/i);
    expect(ar.draftBanner).toContain('مسودة');
  });
});
