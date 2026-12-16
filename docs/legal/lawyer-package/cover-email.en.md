# Cover email to the lawyer

*Copy everything below the line into your email client. Fill the two bracketed
fields and forward. The attachments are the files in this folder.*

---

**Subject:** KoraLink — Saudi PDPL + platform terms review request (launch-critical, 9 questions)

Dear [Lawyer name],

We are launching KoraLink, a Saudi app for booking padel and football pitches and
organising amateur matches. Before we go live we would like you to review our data
privacy notice and terms of use against the Saudi Personal Data Protection Law (PDPL)
and its Implementing Regulations, and to answer the questions listed in the attached
brief.

**Three points on where we are, so you can calibrate the review:**

1. **Our production data is hosted inside the Kingdom.** The app, API and database
   run on our own infrastructure in Riyadh. (One caveat we flag ourselves: the
   self-hosted media storage is verified on our staging infrastructure and the
   production hosting is verified, but production media storage is not yet
   switched on — production uploads are disabled today, so no user files are
   stored anywhere until that owner decision lands. Details in the attached
   processors table, flagged UNVERIFIED.) The remaining cross-border
   flows are transactional email, crash reporting, push notifications, and — already
   running — a nightly encrypted offsite backup of the database to a private
   repository abroad (details in the attached processors table; question 7 asks you
   to rule on that transfer).
2. **No card payments run in production today.** Card top-up is switched off in
   production and no payment keys are installed there, so no real money moves yet;
   the test environment uses Moyasar sandbox keys, and a boot-time guard prevents a
   live payment key from running accidentally. Because a public launch with real card
   payments needs different terms wording, we have attached our **proposed replacement
   sentence** (English and Arabic, marked as a draft) in `payments-live-wording.md`,
   and made it question 9 so you can review both wordings in one pass.
3. **The copy we are sending is the copy users actually see.** The attached privacy
   notice and terms are exported directly from the product's own text files (English
   and Arabic), so you are reviewing the exact wording that will be published, not a
   paraphrase. (Note: this refresh also adds the Arabic text of PDPL right 8 — the
   no-waiver right — which was missing from the earlier Arabic export.)

**What we need from you:**

- A review of the attached **privacy notice** and **terms** (English; Arabic mirrors
  are attached for reference).
- Written answers to the **9 questions** in the brief. Questions 1–3 and 9 are on our
  critical path for the launch; 4–7 are needed before launch; 8 can follow shortly
  after. We have marked which is which.
- An indication of your **estimated turnaround**, since the launch date depends on it.

**How the product works, in one paragraph:** players create an account with a Saudi
mobile number and one-time code, or an email address and one-time code; they top up an
in-app wallet by card — which in today's sandbox-only beta means test money, not real
charges (card top-up is switched off in production until the live-payments launch,
question 9) — the wallet is spent on pitch bookings and match fees, with a SAR
5 per-joiner platform fee; hosts can open matches that others join; each match has a
lobby chat, and disputes can be filed with photo evidence; venue partners manage their
pitches and see their own settlements in a partner console; our operations team has an
internal admin console. Full details are in the attached brief.

**One point we would appreciate your view on early:** the product copy names a
product-analytics processor (PostHog, US) even though we launch with that key empty
and no analytics are collected. We would like to know whether the notice should say
"no product analytics" instead, and what the position should be if we enable
analytics later (question 5).

Attached files:

- `lawyer-brief.md` — engineering brief: what the product does, who processes what, and
  the claims we know are still open
- `questions.md` — the 9 questions, with our engineering position on each
- `processors-and-transfers.md` — processor table, data locations, cross-border flows
- `privacy-notice.en.md` / `privacy-notice.ar.md` — the privacy notice as users see it
- `terms.en.md` / `terms.ar.md` — the terms of use as users see them
- `pdpl-rights-and-refunds.en.md` / `pdpl-rights-and-refunds.ar.md` — the data-rights
  and refund/no-show extracts
- `payments-live-wording.md` — DRAFT proposed terms wording for a launch with live
  card payments (question 9)

(All of the above except `lawyer-brief.md` are in the attached `lawyer-package` folder;
the brief is attached alongside it.)

The placeholder controller name ("KoraLink Sports") and the missing commercial
registration are deliberate and known — question 1 covers exactly what we need to
register, and in what order, before we publish.

Thank you. Please reply with any questions you need answered directly — we can provide
a walkthrough of the app, the data flows, or the wallet and settlement logic.

Best regards,
[Your name]
KoraLink
[Email] · [Phone]

---
