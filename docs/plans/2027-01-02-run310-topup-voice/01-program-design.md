# P1-81 Top-up credit voice — Program Design (Gates 1–3, autonomous)

**Board row:** P1-81 (Reviewer B run #309, parent-verified: 0 notification/activity/mailer refs in the credit authority).
**Scope:** success-path voice for the top-up credit. NOT touched: the money tx, its guards, idempotency/replay semantics, or the second-payment Sentry strand alert (deliberate ops surface, P0-2-era design).

## User story
As a player, when my card top-up lands in my wallet I get a push + an in-app feed entry ("SAR 100.00 was added to your wallet"), so money events are never silent. Reuses the P2-193 `refund_credited` money-voice pattern exactly.

## Contract (exact shapes)

### 1. Push catalog addition (apps/api/src/modules/notifications/push-text.ts)
Add `'topup_credited'` to the `PushKey` union with vars `{ amount: string }` (the SAME shape `refund_credited` uses), and a catalog entry:

```
topup_credited: {
  en: { title: '💸 Wallet topped up',
        body: (v) => `${payoutAmount(v.amount, 'en-GB')} was added to your wallet.` },
  ar: { title: '💸 تم شحن المحفظة',
        body: (v) => `تم إضافة ${payoutAmount(v.amount, 'ar-SA')} إلى محفظتك.` },
}
```
Title deliberately generic (lock-screen truncation rule, same as payout_paid). Money copy goes through the SAME `payoutAmount()` Intl formatter as refund_credited/payout_paid (one source of truth for money strings).

### 2. Voice wiring (wallet.topup.service.ts)
New private `notifyTopupCredited(userId, amountSar, intentId)` — fired AFTER the credit tx COMMITS, best-effort (`.catch` swallow + Sentry warn message):
- push: `sendPushToUsers([userId], 'topup_credited', { amount }, { entityId: intent.id })`
- in-app feed: `notificationsService.notifyUser(userId, { title: <localized-catalog title source is the in-app side's own concern — notifyUser takes its own title/body>, verb 'topup', linkPath '/wallet', actorId undefined })` with EN+AR title/body composed from the same catalog strings via a tiny exported helper so backend copy stays single-source.

Call sites (exactly two, both inside `creditPaidPaymentToIntent`):
- NEW-credit path: fire when the tx returns `credited: true` (i.e. NOT on `alreadyCredited: true` replays — replay must never re-voice a past credit; the unique-violation race-heal retry returns replay-shaped result and also does not re-fire).
- Webhook path needs no separate wiring — `creditFromWebhook` delegates to the SAME `creditPaidPaymentToIntent`, so one call site inside the credit authority covers both verify and webhook entry points.

### 3. In-app notification row shape (notifications.service.ts contract, verified)
`notifyUser(userId, { title, body, verb: 'topup', linkPath: '/wallet', actorId: undefined })` → feed row with `links: true` (DeepLink=/wallet), actor_name NULL, no activity_links row. The PWA NotificationSheet renders title/body/link row — zero PWA changes required.

### 4. Spec pins (NEW spec file, focused)
- verify-credit success → `topup_credited` push composed with correct SAR amount + `notifyUser` called with verb 'topup' + linkPath '/wallet'.
- Replay paths (`intent already credited same payment`, sequential replay) → `credited: false, alreadyCredited: true` returned → **NO notify** (no false/duplicate money voice).
- Guard failures (currency/amount mismatch) throw before the tx → no tx, no notify.
- Money assertions UNTOUCHED: the tx body (ledger → balance → guarded intent flip + race heal) is byte-identical to the pre-change tree except the post-commit voice block.

## i18n
push-text.ts is the single source (backend-only catalog, deliberately out of messages/*.json per its header — the PWA i18n leaf parity stays untouched). EN+AR live in-catalog; per-subscriber locale renders at send time ('ar' → Arabic, else English).

## Verification plan (Gate 4)
`npx turbo run build --concurrency=1` 3/3 → focused jest spec green → full API jest → merged-tree build → deploy post-lock (run #304+ pattern) → live release-verify Mode A + dist marker greps.

## Risks & mitigations
- **Best-effort voice must not fail money truth:** voice block wrapped in its own try/catch; Sentry warn only.
- **Duplicate voice:** notify ONLY on the new-credit return path (the exact-once design of the credit authority already isolates that path).
- **No new surface, no migration, no owner decision** — additive backend-only change to an existing wired pattern.
