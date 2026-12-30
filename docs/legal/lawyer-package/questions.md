# KoraLink — Questions for the Lawyer

*Prepared by the engineering team, 2026-11-30 (factory run #245); refreshed 2026-12-03
(kanban card t_1d638d90).*
*These are the questions engineering cannot answer on its own. Facts are in
`lawyer-brief.md` and `processors-and-transfers.md`; the product copy is in the
four exported `*.md` files.*

Each question states the engineering position, what we need ruled on, and what we
will do with the answer. **Q1–Q3 and Q9 are on the critical path** for the Saudi
launch; Q4–Q7 are needed before launch; Q8 can follow shortly after.

---

## Q1 — Entity and commercial registration (CR) 🔴 critical path

**Facts.** The product copy names the controller as "KoraLink Sports" — a placeholder.
No registered legal entity and no CR number exist yet. Owner decision D-20261113-03
put company registration *off* the launch path and deferred live payment keys until it
exists; live payments are therefore gated: card top-up is switched off in production
today and no payment keys are installed there, while the test environment uses
Moyasar **sandbox** keys.

**Question.** What legal form is required to (a) charge the SAR 5 per-joiner platform
fee, (b) hold player wallet balances, (c) sign processor agreements (Moyasar,
Unifonic, Brevo, Sentry, PostHog)? What can lawfully launch **before** registration
versus after?

**What we will do with the answer.** Set the controller name in the privacy notice and
terms, decide whether the launch is a "beta under an individual" or "under a company",
and decide whether live payment keys can be enabled at launch.

---

## Q2 — Holding player wallet balances

**Facts.** Players top up a wallet; the balance is spent on join fees and pitch costs.
Wallet credit is **in-app credit, not withdrawable** — owner decision D-20261106-08
defers withdrawals past launch, and the terms now say so explicitly (EN + AR). No
player money is held as a deposit; every charge is matched by a delivered service
(pitch booking / match fee).

**Question.** Does an in-app, non-withdrawable balance held by the platform raise any
of: (a) a payment-instrument / stored-value classification, (b) a safeguarding or
segregation obligation, (c) a "payment services" licence trigger under Saudi rules?
If yes, what must change before launch, and does the current posture — no card
payments in production today, sandbox keys only in the test environment — avoid it?

**What we will do with the answer.** Decide whether the wallet needs a different
disclaimer, a safeguarding arrangement, or a different product shape.

---

## Q3 — Platform fee and venue settlement

**Facts.** A **SAR 5 per-joiner platform fee** is part of the player price
(`apps/api/src/modules/matches/matches.service.ts` `calculatePricePerPlayer`
— the margin comes from the `platform_margin_sar` app setting, pinned by tests). Since December 2026 the fee is also shown to players **as its own
itemised line before payment** — "Platform fee" / "رسوم المنصة" on the host's
pre-publish cost summary and on the payment sheet (staging app; the line reaches
production with the next production release, not the deployed build today).
Venue partners are paid
through a settlement rail after matches complete; a settlement can be voided by
finance (pending-only, with an audit trail). Payout to a partner bank account is
**not yet implemented** — the partner payout shape is an open product question.

**Question.** Does the SAR 5 platform fee create any tax/VAT or invoicing obligation
that the copy must reflect? Does the settlement model need an invoice/record
obligation per venue?

**What we will do with the answer.** Shape the fee disclosure in the terms and
decide the partner settlement document trail before the first real payout.

---

## Q4 — Rights-request channel and response SLA 🟠 needed before launch

**Facts.** The privacy notice names **hello@koralink.sa** as the channel for privacy
questions, rights requests and complaints. **This address does not work yet: the
domain `koralink.sa` is not registered** (checked 2026-12-18: DNS NXDOMAIN, no whois
record) — a rights request sent there cannot be delivered. Registering the domain and
mailbox (or choosing another address) is a pending owner step before launch; the
legal texts read the address from a placeholder filled by two code constants (API and
app), so the swap is a two-line change. The underlying
rights tooling (access, rectification, erasure, restriction, portability, objection)
is **built and live-verified**. Tooling facts for this answer (status after the
D-20261204-03 build): (a) the data export includes the user's OWN match-lobby
chat, personal messages and venue reviews (schemaVersion 2, `users.service.ts
exportUserData`) — other players' content stays out; (b) account purge now
deletes the stored avatar FILE from object storage (best-effort, after the
anonymization tx commits), not just the `avatar_url` reference.

**Question.** Is a single shared mailbox sufficient as the contact channel, or does
PDPL/its Implementing Regulations require a named data-protection officer or
representative for a Saudi controller? Are there statutory response deadlines we must
meet, and what must the notice say about them? Does own-authored-only export
satisfy the portability right, and does best-effort file deletion satisfy
erasure, or must deletion be guaranteed?

**What we will do with the answer.** Provision the mailbox (or a DPD) and put the
correct channel + response time into the notice.

---

## Q5 — Product analytics disclosure vs. launch state 🟠 needed before launch

**Facts.** The privacy notice **names PostHog (US cloud) as a processor**. Owner
decision D-20261124-03 launches with the PostHog key **empty**, and engineering
verified that analytics is inert while the key is empty
(`ObservabilityProvider.tsx:44-46`), with autocapture and session recording disabled
regardless.

**Question.** Does naming a processor that is not actually running at launch create a
disclosure obligation (i.e. must the notice instead say "no product analytics are
collected")? And if analytics is enabled later (a redeploy), does the notice need a
re-issue, a consent banner, or a fresh PDPL consent basis?

**What we will do with the answer.** Either keep the naming and add a launch-state
qualifier, or change the copy now, and define the pre-launch gate for enabling
analytics.

- If analytics are enabled later, the US-transfer basis for PostHog (US cloud) must be
  settled first, before the key is set — see Q6 for the transfer-mechanism question.

---

## Q6 — Transfer safeguards for the processors outside the Kingdom 🟠 needed before launch

**Facts.** Production hosting and database are **inside the Kingdom (Riyadh)**
(verified from the production probes and instance metadata). Production media
storage (self-hosted S3) runs on the **same Riyadh VPS** since the 2026-12-16
release (verified 2026-12-18; avatar uploads stay off; zero files stored on that
date). Its encrypted offsite copy goes to the same private repository abroad as the
database backup (see Q7). Two processors operate outside the
Kingdom at launch: **Brevo (EU)** for email and **Sentry (EU)** for crash reporting.
Push notifications are not active at launch; if enabled later, the **push provider**
(region per contract) would become a third. The
notice says transfers rely on "the transfer mechanisms permitted by PDPL (such as risk
assessment, contractual safeguards, or your consent)" and that a record of transfers
is kept.

**Question.** Which mechanism should the transfer record actually use for each
processor (risk assessment, contractual clause, consent)? Is written consent required
for any of them given the app also serves Saudi users? Does the push provider need to
be named in the notice rather than described generically as "our push notification
service"?

**What we will do with the answer.** Write the transfer record, standardise the
processor clauses, and possibly name the push provider in the copy.

---

## Q7 — Offsite encrypted backup outside the Kingdom 🟠 needed before launch (transfer ALREADY happening)

**Facts.** Nightly encrypted database dumps (age/X25519) are **already being pushed to a
private GitHub repository outside the Kingdom — live since 2026-12-02** (nightly at 04:00
UTC via `koralink-offsite.service`; each push is decrypted and byte-verified against the
source dump before it is considered done; the private encryption key is held with the
owner). The dump contains the whole user database. Local backups stay inside the Kingdom.
The earlier plan wording ("owner action NEW-10 still open") is obsolete — the transfer
**already happens every night**, so this is no longer a future decision. The same
repository also receives an encrypted copy of the **uploaded media** (venue photos, chat
photos, dispute evidence): staging nightly since 2026-12-06; production — one manual,
remote-verified and restore-tested copy on 2026-12-18 (production held zero files), with
the nightly production schedule to be switched on before the first venue.

**Question.** Is storing an encrypted full-database copy on a non-Saudi platform
acceptable, and does it need its own transfer basis distinct from the processor
transfers in Q6? Should the backup stay in the Kingdom instead? If it must stop or
move, how quickly must the existing offsite copies be removed?

**Retention fact (for the erasure answer).** The offsite push is upload-only
(`scripts/db-offsite-push.sh` never deletes or prunes remote copies); only the
LOCAL backups rotate on the 30-day cycle. Offsite copies therefore persist until
affirmative action. The privacy notice now states this verbatim (retention §7).

**What we will do with the answer.** If ruled unacceptable, engineering switches the
backup target (e.g. a Kingdom-hosted object store), stops the nightly push, and removes
the offsite copies; otherwise we document the transfer basis in the transfer record.

---

## Q8 — Age gate and the two signup channels 🟡 short after launch

**Facts.** Accounts can be opened by **Saudi phone + SMS OTP** *or* **email + OTP**
(Brevo). The notice says the service is not directed at children under 13 and that
"accounts require a verified phone number or email address". The notice is silent on
whether an age gate applies to the email channel specifically.

**Question.** Does an age gate (or a self-declaration) need to apply to **both**
signup channels? Is a one-time-code verification of an email address a reasonable
verification for the "not directed at children" position, or does PDPL expect
something stronger?

**What we will do with the answer.** Add the age gate (or an explicit self-declaration)
to the email signup path, or record why the existing position suffices.

---

## Q9 — Terms wording for a launch with LIVE card payments 🔴 critical path

**Facts.** The published terms (EN `termsPaymentsBody3`, Arabic twin) currently say
top-ups "**use the Moyasar sandbox — test money only, nothing real is charged until
go-live**" (you can read the exact sentence in `terms.en.md` §5 in this package).
The "nothing real is charged" promise in it is true today. The "use the Moyasar
sandbox" part describes the test environment only: production card top-up is
switched OFF (`WALLET_TOPUP_ENABLED=false`) and no Moyasar keys are installed in
production, so production offers no top-up at all today and processes no payments,
sandbox or live. A boot-time guard refuses to start the API if a live secret key is
present without `MOYASAR_LIVE_ALLOWED=true`. The published sentence becomes
**false the day live keys are
enabled**. The proposed replacement sentence for a launch with real card payments,
English and Arabic, is in **`payments-live-wording.md`** in this package, marked
DRAFT FOR REVIEW, shown next to the current sentence. The owner has not yet decided
whether launch is email-only or adds Unifonic SMS; the account copy ("a phone number
or email address") stays true either way.

**Question.** Review the proposed replacement wording in `payments-live-wording.md`
(EN + AR): is it accurate and sufficient for a launch with live Moyasar card
payments, and does anything else in the "Payments and wallet" section need to change
at the same time (for example chargebacks, refund timing on live cards, or recurring
charges)? Second, the published sentence describes a wallet top-up feature that
production does not offer today (top-up is switched off there): is that acceptable
for launch, or should the sentence change before launch?

**What we will do with the answer.** Put the approved EN + AR sentences into the
app's legal message files, re-run `scripts/build-lawyer-package.py`, and ship the
wording with the live-key cutover.

---

## Q10 — Free invite beta clause 🟠 needed before launch (the DRAFT clause ships in the launch terms)

**Facts.** The service starts as a **free, invite-only beta**. During the beta,
players do not pay through the app: venues are **paid offline** (directly, outside the
platform). The service is still being built and may change or break, and beta data
(accounts, matches, messages, balances) **may be reset** before general availability.
Since 2026-12-16 the attached terms carry a **DRAFT** beta sentence at the end of
the payments section (in `terms.en.md` / `terms.ar.md`, marked "DRAFT (beta)"): venues are
paid directly outside the app, KoraLink is not the payment intermediary for the pitch
fee, and beta data may be reset. It does not yet cover "as is" / no warranty. Two facts
to weigh: (a) the sentence before it still says the wallet "can be topped up" via the
Moyasar sandbox — in production, wallet top-up is switched off during the beta; (b) the
app's per-joiner platform fee is an admin setting that will be set to **SAR 0** for the
free beta, so no fee is charged in the app.

**Question.** Please review (or redraft) that DRAFT free-beta clause for the terms covering:
(1) venues are paid offline during the free invite beta, and the platform is not a
party to that payment; (2) no warranty — the service is provided "as is" during the
beta; (3) beta data may be reset. Is such a clause enforceable as written under Saudi
law, does the no-warranty part need any carve-outs, and does a data reset need prior
notice to users (and interact with the retention and erasure statements in the
privacy notice)?

**What we will do with the answer.** Put the approved EN + AR clause into the app's
legal message files, re-run `scripts/build-lawyer-package.py`, and ship it before the
invite beta opens (or record why the existing terms suffice).

---

## Appendix — what is NOT a question (engineering has already decided)

These were owner decisions or shipped engineering facts; they are listed so the
lawyer knows they are settled and needs no time spent on them.

| Item | Position | Source |
|---|---|---|
| Wallet withdrawals | Deferred past launch; balance is in-app credit only, disclosed in the terms EN+AR | D-20261106-08; built run #240 (PR #312) |
| Host late-cancel forfeit | Pitch cost forfeited to the venue inside 12h of kick-off; joining players always refunded | D-20261115-04; built run #225 (PR #290) |
| Player no-show fee | The player's own paid share is debited; reversible exactly if the mark is cleared | D-20261113-10; built run #225 (PR #290) |
| Payments today | Card top-up switched OFF in production; no Moyasar keys installed there; sandbox keys only in the test environment; live-key boot guard (details in Q9; live-launch wording under review) | D-20261113-03; built run #240 (PR #312) |
| Hosting location | Production is inside the Kingdom (Riyadh VPS) since 2026-11-16; copy pinned by a test | PR #318; `p218-legal-truth-pins.test.ts` |
| Object storage location | **VERIFIED 2026-12-18 (was UNVERIFIED 2026-12-08):** production has its own self-hosted storage on the Riyadh VPS since the 2026-12-16 release (internal network only; avatar uploads off; zero files stored on 2026-12-18); encrypted offsite copy, restore-tested 2026-12-18 | D-20261207-03; `processors-and-transfers.md` §2; `docs/ops/prod-uploads-storage.md` |
| Calendar subscribe feed | Opt-in + revocable; shares the user's OWN roster (date/time + venue name/address) with their calendar app; dies with the account (deleted/banned/purged → same 404) | Built run #260 (PR #360) + run #261 (PR #361); `users.calendar_token`, migration 0065 |
| Signup consent record | Every login stamps the accepted terms version + time (`users.terms_accepted_at`/`terms_version`, migration 0063); no backfill by design (a fabricated stamp would be a false legal record) | Built run #257 (PR #354) |
| Card data | Full card numbers and CVC never touch KoraLink servers (Moyasar-hosted form, tokenised) | `termsPaymentsBody2`; wallet stores payment references only |
