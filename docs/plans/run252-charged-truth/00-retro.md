# Run #252 — Charged-declined money-truth copy (t_eadbc741 residual)

## Gate 0 — Retrospective

**Step 0 (worker requests):** D-20261203-01 (declined top-up message + dead retry) found
**premise-stale** — PR #340 commit `6f1920dc` already built the exact acceptance: `declined`
EN+AR copy ("nothing was charged"), `TERMINAL_DECLINE_CODES` hides the dead retry, terminal
CTA = "Try another card" (callback page :269-277). D-20261203-02 (P2-437) merged run #251
(PR #344) and was **verified this run**: siteKey=PRESENT, `2d086067` on origin/staging,
watchdog §6 log carries all 5 prod probes (api/pwa/pwa-ar/admin all 200 at 01:18Z).
→ No unbuilt worker request remains; board pick proceeds.

**Area audit (PR #340 / 6f1920dc):** the truthful-failure rewrite (D2) fixed `checking` and
`callbackRetry` but MISSED the third false-money sentence: `wallet.topup.callbackChargedDeclined`
(en.json:790 / ar.json:790) still says "Your bank will return the money automatically" /
"سيُعاد المبلغ تلقائياً من بنكك" — while the mapper module's own comment
(topup-callback-messages.ts:57-60) forbids exactly that claim: "a captured mismatch payment is
NOT auto-refunded by the bank; support sorts it out."

**API money truth (verified):** a captured amount/currency-mismatch charge is never refunded
automatically — `wallet.topup.service.ts:451-452`: "alert ops for a PSP-side refund (no Moyasar
refund path exists yet; owner-known gap)". The copy's promise is false and this is a CHARGED
payment (money left the player's account) — the highest-trust surface in the app.

**Test contradiction:** the tripwire test (`topup-callback-page.offline.test.tsx:200-206`)
exempts `callbackChargedDeclined` from the "no bank-refund claim" rule; its comment even says
"its truth is a support case" — while the copy ships the bank line. Comment and assertion disagree.

**Tech debt snapshot:** mapping/tests are otherwise exemplary (state machine verified clean by
Reviewer A; i18n parity 1370=1370; hex clean). One stale key suspect: `amountMismatch` may be
dead after the PR #340 remap (left in place — i18n key deletion is a separate risky operation).

## Gates 1-3 — Program design (compact)

**Problem:** a player whose top-up payment is captured but refused by KoraLink (amount or
currency mismatch) reads "Your bank will return the money automatically" — false; nothing
auto-refunds. Error-message standard (2026-09-06): what happened + why + what to do next,
money flows add the reassurance, EN+AR.

**User story:** as a player whose card was charged for a declined top-up, I must read where my
money actually is and how it comes back (support refund), not a bank promise that never executes.

**Scope:**
- IN: `callbackChargedDeclined` copy EN+AR (charge truth + support refund path via the
  `{email}` ICU placeholder, D-20261201-01 single-source constant); tripwire test fix
  (drop the exemption, ban the bank line EN+AR, pin the new copy); render passes
  `{ email: SUPPORT_EMAIL }` (extra ICU values are ignored by next-intl for keys without the
  placeholder).
- OUT: any backend refund path (owner-gated money movement); `amountMismatch` key deletion;
  notification/product-gap rows (boarded separately).

**Contract:**
- `t(failedKey, { email: SUPPORT_EMAIL })` — all other keys render unchanged (no placeholder →
  values unused). i18n key set unchanged (value-only edit) → parity 1370=1370 preserved.
- New copy EN: "This payment was declined before it could be added to your wallet. Your card was
  charged — contact support at {email} and we will arrange your refund."
- New copy AR: "تم رفض هذه الدفعة قبل إضافتها إلى محفظتك. تم خصم المبلغ من بطاقتك — تواصل مع
  الدعم على {email} وسنرتب استرداد المبلغ."

**Gate 3 checklist:**
- [x] No API change (copy-only slice) — mutation contract N/A.
- [x] Frontend type carries the value (ICU placeholder accepted by next-intl `t`).
- [x] No field silently undefined: `SUPPORT_EMAIL` imported from the single-source constant.
- [x] i18n keys: `callbackChargedDeclined` exists in BOTH locales (edited in place); no new keys.

**Gates:** slice 1 = copy + render + tests + targeted suites green; slice 2 = turbo
--concurrency=1 (3/3) + pwa vitest full + type-check; slice 3 = PR → CI 8/8 → PR-Agent triage
→ squash-merge (fallback: direct push with justification if PR path breaks).
