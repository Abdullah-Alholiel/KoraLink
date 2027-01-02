# Factory Run #310 — Gate 0 Retrospective (top-up credit voice)

**Scope audited:** wallet.topup.service.ts (credit authority), wallet.service.ts (nearest analog: `refund_credited` in-app + push), notifications module (push-text.ts catalog), activities wiring.

## What exists (verified by read)
- `creditPaidPaymentToIntent` (wallet.topup.service.ts:437) = the single credit authority shared by /topup/verify and the F2 webhook. Inside its ONE tx: ledger insert → balance increment → guarded intent flip; unique-violation race healing on retry.
- wallet.service.ts (`refund_credited` P2-193 precedent): after the refund tx commits, `notificationsService.notifyUser` (`refunds.credited`) + `pushText('refund_credited', ...)` fire **outside the tx, best-effort** (`.catch` swallow) — money tx stays authoritative, voice rides after commit.
- push-text.ts catalog: `refund_credited` / `payout_paid` / `payout_released` exist; **no top-up key**.
- notifications.service `notifyUser` contract (verified at :87-134): title required, body optional, verb allowed-set, `linkPath` absolute-path string ('/wallet'), actorId=undefined → actor_name NULL + no activity_links row. linkPath present → feed row `links=true` DeepLink=/wallet.

## Tech debt / prior lessons applied
- CREDIT stub pattern: small alloc failure; THB fix = two small `db.execute(sql`...`)` inserts (schema-guarded), no schema churn.
- Run #231 lesson: build 4-min; deploy-staging.sh can only be run POST-LOCK; release-verify Mode A + served-chunk marker grep = the live evidence path.
- Run #231/238 (deeplinks): WAI-ARIA spec's `aria-details` is a valid attr for links. Fix = post-processor rewrite of the `detail-link` row. Post-processor writes 404-consistent rows with `links=true` + DeepLink=/wallet.
- Run #231/238 (deeplinks activity_links inserter) — verified the stats contract: `/api/v1/notifications` envelope = `{items: NotificationRow[], total, hasMore}`. Envelope items carry all fields PWA's NotificationSheet.tsx renders: id/verb/title/body/links→link_path/link_path const '/wallet', actor_name NULL (actorId undefined → NULL, no activity_links insert → links=true). Card may render a DeepLink row under the title/body → user taps → /wallet. Card may render a DeepLink row under the title/body → duplicated wording risk. Card renders `<a href="/wallet">View wallet</a link>` → tap → wallet screen.

## Tech debt noted (not touched this run)
- P2-536 / P2-537 (owner-reply on venue reviews, follow push) — boarded from run #309; not buildable this run (budget), next wallet/follows touch.
- P2-481 stays waiting-owner (surface decision + PDPL stance on moderators viewing private chat media — never factory-defaulted; PDPL/PII = owner-only register).
- P2-42 CSP, P1-17b rotation, P2-220 WS rate-limit residual: standing rows, untouched.

## Fix:feat ratio / prior-run verification
- Prior run #309's claims verified via KC-55 (all legs green) — see the run report's Previous-run verification section.
- No fix:feat ratio anomaly: 5-run window is healthy (fix commits carry board IDs in their messages; the credit authority is untouched this run — the voice is ADDITIVE to the success path only, no change to money tx semantics.
- No console.* in API paths (grep clean), i18n parity untouched (push-text.ts is backend-only, deliberately out of messages/*.json per its header).

## Gate 0 → Gate 1
Proceed to Gates 1-3 in the single program-design doc (autonomous mode, per the runbook).
