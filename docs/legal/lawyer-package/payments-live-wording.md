# Proposed terms wording for a launch with LIVE card payments

> **DRAFT FOR REVIEW — not published anywhere yet.** The app's terms today still
> carry the sandbox sentence below. Card top-up is switched OFF in production today
> (`WALLET_TOPUP_ENABLED=false`) and no Moyasar payment keys are installed there at
> all, so production processes no payments — sandbox or live; only the test
> environment runs on Moyasar **sandbox** keys. A boot-time guard refuses to start
> the API if a live secret key is ever present without `MOYASAR_LIVE_ALLOWED=true`,
> so a live key cannot run accidentally. This draft ships only together with the
> live-key cutover, which is gated on the company registration decision
> (D-20261113-03) and has not been made.

## The sentence being replaced

Current published text — English (`terms.en.md` §5, key `termsPaymentsBody3`,
second sentence of the paragraph):

> "Top-ups and card payments in the current beta use the Moyasar sandbox — test
> money only, nothing real is charged until go-live."

Current published text — Arabic (same sentence, `terms.ar.md` §5):

> «أرصدة الإضافة والمدفوعات في النسخة التجريبية الحالية تعمل عبر بيئة «ميسر»
> التجريبية (Sandbox) — أموال تجريبية فقط، ولا تُحصَّل أي مبالغ حقيقية قبل الإطلاق
> الفعلي.»

Everything else in that paragraph stays unchanged (the wallet-ledger receipt
sentence and the "in-app credit, not withdrawable" sentence).

## Proposed replacement — English

> "Top-ups and card payments are processed by our licensed payment processor
> (Moyasar). Payments you make are real charges to your card in Saudi Riyal
> (SAR); the amount is shown to you in the app for your confirmation before you
> pay. Any refund due to you under these Terms is credited to your in-app wallet
> as described in section 6 (Refunds and cancellation)."

## Proposed replacement — Arabic

> «تُنفَّذ عمليات شحن المحفظة والمدفوعات بالبطاقة عبر مزود المدفوعات المرخص
> «ميسر». والمدفوعات التي تجريها هي مبالغ حقيقية تُحصَّل من بطاقتك بالريال السعودي
> (ر.س)، ويُعرض عليك المبلغ داخل التطبيق لتأكيده قبل الدفع. وأي مبلغ مستردّ لك بموجب
> هذه الشروط يُضاف إلى محفظتك داخل التطبيق كما هو موضح في القسم ٦ (الاسترداد وإلغاء
> الحجز).»

## Engineering notes (why the draft says what it says)

- The processor sentence mirrors the already-published §5 sentence about Moyasar
  ("Card payments run through our licensed processor (Moyasar); KoraLink does not
  store full card numbers") — no new processor is introduced.
- "Real charges … shown and confirmed in the app before you pay" keeps the
  section's existing promise that prices are shown before confirming a booking
  or join, and states the one fact that changes with live keys: money is real.
- Refunds are described as **wallet credit**, not card reversals, because that is
  what the product does today (in-app credit only; withdrawals deferred past
  launch, D-20261106-08). We deliberately do not promise card-level refunds the
  code cannot yet make.
- The wording is written so it can replace the sandbox sentence in
  `apps/player-pwa/src/messages/{en,ar}.json` (key `termsPaymentsBody3`) in one
  edit, followed by a re-run of `scripts/build-lawyer-package.py` — so the
  published terms and this package stay in lockstep.
- Question 9 in `questions.md` asks the lawyer to review exactly this draft.
