# Cover email to the lawyer

*Copy everything below the line into your email client. Fill the two bracketed
fields and forward. The attachments are the files in this folder.*

---

**Subject:** KoraLink — Saudi PDPL + platform terms review request (launch-critical, 8 questions)

Dear [Lawyer name],

We are launching KoraLink, a Saudi app for booking padel and football pitches and
organising amateur matches. Before we go live we would like you to review our data
privacy notice and terms of use against the Saudi Personal Data Protection Law (PDPL)
and its Implementing Regulations, and to answer the questions listed in the attached
brief.

**Three points on where we are, so you can calibrate the review:**

1. **Our production data is hosted inside the Kingdom.** The app, API, database and
   object storage run on our own infrastructure in Riyadh. The remaining cross-border
   flows are transactional email, crash reporting, and push notifications (details and
   the data shared with each processor are in the attached processors table).
2. **Payments are sandbox-only.** We have not enabled live card processing, and no real
   money moves yet. A boot-time guard prevents a live payment key from running
   accidentally.
3. **The copy we are sending is the copy users actually see.** The attached privacy
   notice and terms are exported directly from the product's own text files (English
   and Arabic), so you are reviewing the exact wording that will be published, not a
   paraphrase.

**What we need from you:**

- A review of the attached **privacy notice** and **terms** (English; Arabic mirrors
  are attached for reference).
- Written answers to the **8 questions** in the brief. Questions 1–3 are on our
  critical path for the launch; 4–6 are needed before launch; 7–8 can follow shortly
  after. We have marked which is which.
- An indication of your **estimated turnaround**, since the launch date depends on it.

**How the product works, in one paragraph:** players create an account with a Saudi
mobile number and one-time code, or an email address and one-time code; they top up an
in-app wallet by card; the wallet is spent on pitch bookings and match fees, with a SAR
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
- `questions.md` — the 8 questions, with our engineering position on each
- `processors-and-transfers.md` — processor table, data locations, cross-border flows
- `privacy-notice.en.md` / `privacy-notice.ar.md` — the privacy notice as users see it
- `terms.en.md` / `terms.ar.md` — the terms of use as users see them
- `pdpl-rights-and-refunds.md` — the data-rights and refund/no-show extracts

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
