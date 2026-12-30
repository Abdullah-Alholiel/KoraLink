# KoraLink — Lawyer Brief (draft for legal review, prepared by the engineering team)

**Date:** 2026-11-14 · **Status:** DRAFT — facts only, no legal conclusions.
**Prepared per:** Life OS worker request D-20261114-01 (kanban/DECISIONS.md). Every claim
below cites product source (file:line) or an owner decision ID. Items needing the lawyer's
judgment are marked **TODO-lawyer**. The engineering team verified the FACTS; the LAW is
entirely the lawyer's call.

**Booking note:** lawyer booking is the launch critical path (D-20261113-12, due 2026-11-16).
This brief exists so the lawyer's first pass can start from facts, not discovery.

> **2026-11-30 refresh (factory run #245, Life OS worker request D-20261130-02):** the
> send-ready package now lives in **`docs/legal/lawyer-package/`** — a README index, a
> one-tap cover email, the 9 questions, the processor/transfer table, and the privacy
> notice + terms + PDPL/refund extracts in **EN + AR**, all generated from the product's
> own message files (`scripts/build-lawyer-package.py`, which asserts EN/AR parity).
> §3 and §4 claims 1–2 below were refreshed against live state: production hosting is
> **inside the Kingdom** since the 2026-11-16 cutover (the legacy Render/Vercel/Neon
> rows are retired), and the privacy copy **already names PostHog (US cloud)** while the
> key is deliberately **empty at launch** (D-20261124-03).
>
> **2026-12-03 refresh (kanban card t_1d638d90):** production now runs Coolify
> **`release/v3`** (commit `727d7bb9`, verified live 2026-12-03). The offsite
> encrypted backup **went LIVE 2026-12-02** — the nightly age-encrypted dump is
> pushed to the private GitHub repository and byte-verified after every push (the
> old "NEW-10 still open" wording is obsolete; the transfer already happens every
> night). Production has **no SMS provider** — the login opens on Email; Unifonic
> stays configured in code with the owner decision pending (the copy's "phone
> number or email address" remains true either way). The package then carried
> **9 questions** (STALE — 10 since Q10 was added 2026-12-14; see the 2026-12-18 note): Q7 became "the transfer is already happening", and new **Q9**
> asks the lawyer to review the proposed **live-payments terms wording**
> (`docs/legal/lawyer-package/payments-live-wording.md`, DRAFT FOR REVIEW).
>
> **2026-12-18 refresh (owner-delegated session, final pre-send QC):** production runs
> **`release/v4`** (commit `f04392b3`, live since 2026-12-16). The package now carries
> **10 questions** (Q10 = free invite beta clause). Production media storage is
> **verified** on the Riyadh VPS (avatars off, zero files on 2026-12-18) with an
> encrypted offsite copy. The privacy copy now says analytics, SMS and push are **not
> active at launch** (PostHog would be EU cloud, consent-gated, if ever enabled) — the
> older notes below about "PostHog (US cloud)" describe the copy as it was then. The
> contact address `hello@koralink.sa` is **pending**: the domain is not registered yet.

---

## 1. Entity & registration — INCOMPLETE

| Item | Status |
|---|---|
| Legal entity name | Placeholder "KoraLink / KoraLink Sports" in product copy. **No registered entity confirmed.** |
| CR number | **MISSING** (owner decision D-20261113-03: company registration is NOT on the launch path; live payment keys are deferred until it exists). |

**TODO-lawyer:** what legal form is required to (a) charge the SAR 5 platform fee,
(b) hold player wallet balances, (c) sign processor agreements — and what can launch
before registration vs after.

## 2. What the product does (verified facts)

- Players book padel/football pitches and join matches (staging app live; ~200 verified
  engineering runs). Accounts open via **Saudi phone + SMS OTP (Unifonic)** or
  **email + OTP (Brevo)** — both paths active in code
  (`apps/api/src/modules/auth/auth.controller.ts`, `email-auth.controller.ts`).
- Money: player wallet topped up by card via **Moyasar** (switched off in production
  today — see the payments bullet below); join fees are debited from the
  wallet; a **SAR 5 per-joiner platform fee** is part of the price
  (`apps/player-pwa/src/lib/match-pricing.ts`, pinned by tests) and is shown to
  players as its own itemised "Platform fee" / "رسوم المنصة" line on the cost
  summary and payment sheet before they pay (staging app; the line reaches
  production with the next production release); refunds per a **12-hour rule**
  (full refund ≥12h before start, forfeit inside it — owner decision D-20261110-06,
  enforced in `apps/api/src/modules/matches/matches.service.ts`).
- Payments are switched OFF in production today: `WALLET_TOPUP_ENABLED=false` and no
  Moyasar keys are installed there, so production processes no payments — sandbox or
  live. The test environment uses Moyasar **sandbox** keys (owner decision
  D-20261113-03 — no real money until production keys, which are gated on company
  registration).
- Data rights tooling is built: account deletion/anonymisation, data export, restore,
  purge (PDPL-rights family P0-6, live-verified).
- Backups: nightly encrypted-at-rest dumps, **30-day retention**
  (`scripts/db-backup-prod.sh`).

## 3. Processors & data locations (as of 2026-12-03)

| Processor | Service | Data shared | Location TODAY |
|---|---|---|---|
| Unifonic | SMS/OTP delivery | phone number, OTP codes | KSA company — **configured in code, not active in production on 2026-12-02; owner decision pending** |
| Moyasar | card processing | card data (tokenized; full numbers never stored by KoraLink) | KSA company (SAMA-licensed per Moyasar's public statements — **TODO-lawyer verify**) |
| Brevo | transactional email (OTP + notifications) | email address | EU (Brevo SAS) |
| Sentry | error monitoring (project region EU: de.sentry.io) | error payloads (may contain data fragments) | EU |
| PostHog | product analytics | pseudonymous IDs + app events | **EU cloud** (`eu.i.posthog.com`, code default since 2026-12-17; was US) — **OFF at launch** (key empty per owner decision D-20261124-03; consent-gated if ever enabled; see §4 claim 2) |
| Oracle Cloud | app + DB hosting (this VPS) | full user DB | **Riyadh, KSA** (region me-riyadh-1, verified from the instance metadata today) |
| SeaweedFS | self-hosted object storage (avatars, venue photos) | uploaded media | same Riyadh VPS — **VERIFIED on production 2026-12-18:** own prod storage since the 2026-12-16 release, internal network only; avatar uploads off; zero files stored on that date; encrypted offsite copy to the private backup repository (see Q7) |
| Render (US-West) | **RETIRED at the 2026-11-16 cutover** — no longer serves prod traffic | legacy prod API host | n/a (retired) |
| Vercel | **RETIRED at the 2026-11-16 cutover** — no longer serves prod traffic | legacy prod PWA host | n/a (retired) |
| Neon (US-West) | **RETIRED at the 2026-11-16 cutover** — no longer serves prod traffic | legacy prod Postgres | n/a (retired) |

**Cutover note (verified):** the production cutover plan (docs/plans/prod-on-vps.md) moved
prod API + DB onto the **Riyadh VPS** (completed 2026-11-16; Coolify `release/v3` since
the release/v3 bookkeeping merge — verified live 2026-12-03, commit `727d7bb9`).
"Hosting inside the Kingdom" is now TRUE for prod traffic. Database and
local backups live on the Riyadh VPS. Media storage (self-hosted S3) runs on the
same Riyadh VPS for production since the 2026-12-16 release (verified 2026-12-18;
avatar uploads off; zero files stored that day; D-20261207-03). The offsite backup copy
(age-encrypted, private GitHub repository — **live since 2026-12-02**, byte-verified
nightly) is stored **outside the Kingdom**, so the lawyer should rule on that transfer
(Q7). No legal conclusions here.

## 4. Product claims that are FALSE or unverifiable TODAY (TODO-lawyer each)

Source file: `apps/player-pwa/src/messages/en.json` (Arabic mirror carries the same claims).

> **Refresh 2026-11-21 (factory run #221):** claims 1 and 3 below were FIXED in copy by
> PR #283 (2026-11-18, run #218) — the app text now states the true position and is pinned
> by `apps/player-pwa/test/p218-legal-truth-pins.test.ts`. They stay listed so the lawyer
> sees what changed and rules on the underlying PDPL question, which the copy fix does NOT
> answer. Claims 2, 4, 5 are unchanged and still open.

| # | Where | Claim (verbatim) | Verified reality | TODO-lawyer |
|---|---|---|---|---|
| 1 | en.json:1169 `privacySharingBody1` / :1192 `privacyTransfersBody1` | ~~"Our primary hosting and databases run inside the Kingdom."~~ **FIXED by PR #283, then CORRECTED by PR #318** — the copy now states hosting is inside the Kingdom (EN+AR pinned by `apps/player-pwa/test/p218-legal-truth-pins.test.ts`). | **REFRESHED 2026-11-30 (run #245):** the "underlying reality unchanged" note is STALE — the Coolify/Riyadh cutover **completed 2026-11-16** (verified live 2026-11-29). Production hosting, database and object storage now run **inside the Kingdom**; the Render/Vercel/Neon legacy stack retired. The copy is TRUE for prod today. | **STILL OPEN (narrowed):** whether the *pre-cutover* US processing (before 2026-11-16) required a transfer mechanism or a retrospective record; and which mechanism applies to the remaining foreign processors (Brevo EU, Sentry EU, push provider) — packaged as **Q6** in `docs/legal/lawyer-package/questions.md`. |
| 2 | `privacySharingBody1` (en.json:1169) / `privacyCookiesBody1` (en.json:1200) | **DISCLOSED NOW** — the notice names product analytics as a processor: *"and product analytics (PostHog, US cloud)"*; the cookies paragraph repeats it. | **REFRESHED 2026-11-30 (run #245):** the "no disclosure" premise is STALE — the copy names PostHog (US cloud) in both the sharing and cookies paragraphs (EN + AR, `privacySharingBody1` / `privacyCookiesBody1`). What is true NOW is the **launch state**: owner decision **D-20261124-03** launches with the PostHog key **empty**, and engineering verified analytics is inert while it is (`apps/player-pwa/src/providers/ObservabilityProvider.tsx:44-46` — `initPostHog()` returns immediately on an empty key; `autocapture: false` + `disable_session_recording: true` at :53-54 regardless). The key is a build-time baked `NEXT_PUBLIC_*` value, so enabling analytics is a redeploy. | Does naming a processor that is **not running at launch** create a disclosure obligation (i.e. must the notice say "no product analytics are collected"), and if analytics is enabled later (a redeploy), does the notice need re-issue / a consent banner / a fresh PDPL consent basis? **Now packaged as Q5 in `docs/legal/lawyer-package/questions.md`.** |
| 3 | en.json `privacyChildrenBody1` / `termsAccountsBody1` | ~~"…Saudi phone number verified by one-time code."~~ **FIXED by PR #283** — copy now says a phone number **or email address**, verified by one-time code (EN+AR pinned). | Underlying reality unchanged: email-OTP signup creates accounts without a phone (`email-otp.service.ts`). | **STILL OPEN:** whether an age gate must apply to BOTH signup channels and what verification is reasonable. |
| 4 | en.json:1138/:1176/:1196 | "…complaints: hello@koralink.sa" | **PENDING (re-checked 2026-12-18)** — the domain koralink.sa is **not registered** (DNS NXDOMAIN, no whois record); mail to the address cannot be delivered until the owner registers it (or picks another address). | n/a (ops fix: provision the mailbox before launch; factory flagged to owner 2026-11-14). |
| 5 | en.json:1219 `termsPaymentsBody2` | "…our licensed processor (Moyasar)…" | **UNCHANGED** — Moyasar publicly states SAMA licensing; KoraLink's own contract/merchant status unverifiable by the factory. | Confirm the licensing statement is accurate to repeat in terms; confirm what happens contractually while there are no live keys (production has no Moyasar keys; the test environment uses sandbox keys). |

Claims that are TRUE and verified (no action): the 12-hour refund rule (en.json:1204 —
matches shipped code + owner decision D-20261110-06); 30-day backup overwrite
(en.json:1155); "no full card numbers stored" (en.json:1200 — wallet stores only Moyasar
payment references).

### 4.1 Host late-cancel forfeit & player no-show fee — shipped 2026-11-23 (factory run #225)

Two owner-decided money rules (launch condition 6) are now enforced in code. Disclosure
lives in the Terms, section 6 "Refunds and cancellation" (`legal.termsRefundBody5`) and
section 7 "Acceptable use" (`legal.termsConductBody5`), EN + AR. Both keys are listed in
`apps/player-pwa/src/messages/{en,ar}.json` AND rendered on the Terms page
(`apps/player-pwa/src/app/[locale]/terms/page.tsx` paragraph lists, extended in the same
commit).

**Rule A — host late-cancel forfeit (D-20261115-04).** Code: `MatchesService.cancelMatch`
+ helper `isLateHostCancel` (`apps/api/src/modules/matches/matches.service.ts`).
- Applies to KoraLink-booked pitches only (`booking_mode = 'koralink'`) where the host
  was debited a pitch cost (`pitch_cost_sar > 0`) at match creation.
- Cutoff: server wall clock (`Date.now()`) compared to the match's stored
  `scheduled_at` (timestamptz). The cancel is "late" when it is NOT at least
  12 hours before kick-off — i.e. anything inside the final 12h, AND anything
  at or after the scheduled start (an unstarted match stays cancellable, and
  cancelling it after kick-off cannot dodge the forfeit).
- Exactly 12h or more before kick-off → full refund.
- Started matches are exempt: cancelling an InProgress match (the in-app
  emergency cancel) keeps the full 100% pitch refund regardless of the clock.
- Effect of a late cancel: the booked slot is still released and the host
  receives **no wallet credit** (no ledger row for the host). The forfeited
  amount is STAMPED on the match row (`matches.pitch_forfeited_sar`) and the
  venue-settlement generator counts stamped rows exactly like completed
  bookings — the venue is paid through the normal settlement rail, with a
  per-match auditable record visible to admin and partner consoles.
- Joining players are always refunded 100% of the fee they paid (`refund-join-<rosterId>`
  REFUND credits), regardless of timing. The forfeit touches only the host's pitch cost.
- Non-late cancels refund the host exactly the stored `pitch_cost_sar` under the
  idempotency key `refund-<matchId>` (unchanged from before).

**Rule B — player no-show fee (D-20261113-10).** Code: `MatchesService.markNoShow`.
- Only the match host can mark, only on an InProgress/Completed match, after the
  configured grace window (pre-existing gates).
- Charged only when the player **actually paid to join** (their roster row's
  `fee_paid_sar` snapshot > 0). Players who joined free are never charged.
- Amount: the match's `price_per_player` — the per-player share the player paid at join.
  It is debited from the player's in-app wallet as a `MATCH_FEE` DEBIT ledger row.
- If the wallet cannot cover the fee, the whole mark is rejected (no flag, no fee, no
  karma change — all in one database transaction).
- Karma: the penalty is −5 floored at the player's current karma (a player at
  0 loses nothing); the amount actually applied is stored per roster episode
  (`match_players.no_show_karma_applied`) and the un-mark restores exactly
  that amount — mark/clear is symmetric even at the floor (capped at 100).
- Idempotency: fees are per charge INSTANCE within the roster episode —
  `noshow-fee:<rosterRowId>:<n>` for the nth charge and
  `noshow-fee:<rosterRowId>:r<n>` for its reversal (both UNIQUE in the
  ledger). A mark charges the seat once; clearing the mark reverses the
  standing charge; marking again charges a new instance. Sequential retries
  of the same flip replay (no double charge); concurrent flips collide on the
  UNIQUE key and surface as 409.
- Reversal: when the host clears a mark and a standing (not-yet-reversed)
  fee instance exists, the exact charged amount is credited back as a REFUND
  under that instance's reversal key `noshow-fee:<rosterRowId>:r<n>` (once
  only). Clearing the mark also closes the auto-opened no-show dispute
  (pre-existing behavior).
- Karma on re-mark: the floor clamp applies at each mark against the player's
  CURRENT karma, and each mark stamps its own applied amount on the roster
  row — reversal always restores the latest mark's exact amount.
- Note for counsel (fee cycle): a mark → clear → mark cycle charges,
  refunds, and charges again (each flip is money-real; the ledger shows every
  episode). The unaffordable-fee case blocks the whole mark (no attendance
  record without payment) — engineering chose that over recording an
  uncollectable fee; flag if the terms need a debt/pending-charge model.
- Note for counsel (forfeit scope): the forfeit rule covers HOST-initiated
  cancels only (`POST /matches/:id/cancel`). Platform auto-cancels
  (underfilled matches past their start, expired booking holds, stranded
  rows) keep the existing policy — full refund to the host — and cannot be
  triggered by the host directly. Residual: a host could passively let a
  booking run underfilled to capture the auto-cancel refund; flag if the
  venue-side terms need that platform-cancel path to carry its own forfeit
  rule (a separate policy decision, not part of D-20261115-04 as decided).
- Where the fee goes: today it is debited from the player only; it is not credited to
  the host or venue. Question for counsel: should the terms say who receives it?

## 5. Open questions for the lawyer (owner-approved agenda, D-20261114-01)

1. **Stored-value wallet & SAMA:** does holding prepaid player balances (wallet ledger,
   `apps/api/src/modules/wallet/`) constitute a regulated stored-value/e-money activity?
   What structure is acceptable (e.g. escrow, payout deadlines, float limits)?
2. **VAT / ZATCA on the SAR 5 platform fee:** is the fee taxable? Does KoraLink need
   e-invoicing integration for receipts (the app issues in-app receipts —
   `GET /wallet/receipt/:txId` — not tax invoices)?
3. **PDPL cross-border transfers:** the §4 claim-1 position pre- and post-cutover;
   required transfer mechanism and record-keeping.
4. **Entity form & CR** (§1): minimum legal form to launch with card payments
   switched off in production (the test environment runs on sandbox keys), and to
   later enable live keys.
5. **Terms-of-service risk allocation:** host/venue liability for pitch quality and
   no-shows; minors on the platform (§4 claim 3).
6. **Privacy notice amendments** arising from §4 claims 1-3 — engineering will patch the
   copy same-day once the lawyer states the required positions.

## 6. Timeline pressure

- Lawyer booking is the launch critical path (D-20261113-12: start by 2026-11-16;
  first review pass estimated 4-15 business days).
- The §4 amendments are one engineering run once decided — they do not need to block the
  first lawyer pass; this brief gives the lawyer the true state now.

---

*Prepared by the KoraLink engineering factory (run #207). Facts verified 2026-11-14 from
product source, live environment probes, and the owner decision ledger (kanban/DECISIONS.md).
No legal conclusions are expressed or implied.*
