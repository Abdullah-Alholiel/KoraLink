# Cover email to the lawyer

*Copy everything below the line into your email client. Fill the **four bracketed
fields** — `[Lawyer name]`, `[Your name]`, `[Email]`, `[Phone]` — and forward. The
attachments are the files in this folder plus `lawyer-brief.md`.*

---

**Subject:** KoraLink — Saudi PDPL + platform terms review request (launch-critical, 10 questions)

Dear [Lawyer name],

We are launching KoraLink, a Saudi app for booking padel and football pitches and
organising amateur matches. Before we go live we would like you to review our data
privacy notice and terms of use against the Saudi Personal Data Protection Law (PDPL)
and its Implementing Regulations, and to answer the questions listed in the attached
brief.

**Four points on where we are, so you can calibrate the review:**

1. **Our production data is hosted inside the Kingdom.** The app, API, database and
   uploaded media (venue photos, chat photos, dispute evidence) run on our own
   infrastructure in Riyadh. The cross-border flows are transactional email, crash
   reporting, and — already running — a nightly encrypted offsite backup of the
   database to a private repository abroad. An encrypted offsite copy of the uploaded
   media goes to the same repository (for production: one verified copy so far, made
   nightly before the first venue joins). Details are in the attached processors table;
   question 7 asks you to rule on that transfer. SMS,
   push notifications and product analytics are not active at launch.
2. **We start as a free, invite-only beta; no card payments run in production.** Card
   top-up is switched off in production and no payment keys are installed there, so no
   real money moves through the app; during the beta, venues are paid directly outside
   the app. The terms carry a short DRAFT beta sentence for you to review
   (question 10). Because a later public launch with real card payments needs different
   wording, we have attached our **proposed replacement sentence** (English and
   Arabic, marked as a draft) in `payments-live-wording.md` (question 9).
3. **The contact address in the notices is not live yet.** The privacy notice and
   terms name `hello@koralink.sa`; that domain is not registered yet, and we will set
   up the address (or replace it) before launch. Question 4 asks what the rights
   channel and response time must be.
4. **The copy we are sending is the copy users actually see.** The attached privacy
   notice and terms are exported directly from the product's own text files (English
   and Arabic), so you are reviewing the exact wording that will be published, not a
   paraphrase.

**What we need from you:**

- A review of the attached **privacy notice** and **terms** (English; Arabic mirrors
  are attached for reference).
- Written answers to the **10 questions** in the brief. Questions 1–3 and 9 are on our
  critical path for the launch; 4–7 and 10 are needed before launch; 8 can follow
  shortly after. We have marked which is which.
- An indication of your **estimated turnaround**, since the launch date depends on it.

**How the product works, in one paragraph:** players create an account with an email
address and a one-time code (phone sign-in may be added later); hosts open matches at
partner venues that other players join; each match has a lobby chat, and disputes can
be filed with photo evidence; venue partners manage their pitches in a partner
console; our operations team has an internal admin console. The app also contains an
in-app wallet built for card top-ups through a licensed processor (Moyasar), with a
per-joiner platform fee — both are switched off or set to zero for the free beta.
Full details are in the attached brief.

**One point we would appreciate your view on early:** analytics are off at launch, and
the notice says so; if we switch them on later they would run on PostHog's EU cloud with
consent. We would like to know whether that wording is sufficient and what must happen
before analytics are enabled (question 5).

Attached files:

- `lawyer-brief.md` — engineering brief: what the product does, who processes what, and
  the claims we know are still open
- `questions.md` — the 10 questions, with our engineering position on each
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

Thank you — the answers to questions 1, 2, 3 and 9 unblock our launch date directly.
Please reply with any questions you need answered directly — we can provide a
walkthrough of the app, the data flows, or the wallet and settlement logic.

Best regards,
[Your name]
KoraLink
[Email] · [Phone]

---
