# KoraLink — Lawyer Package

*Prepared by the engineering team for legal review. **Facts only — no legal
conclusions.** Prepared 2026-11-30 (factory run #245, Life OS worker request
D-20261130-02); refreshed 2026-12-03 (kanban card t_1d638d90) — offsite backup now
live, `release/v3` in production, live-payments wording draft added; refreshed
2026-12-08 (D-20261208-03) — opt-in calendar feed + signup consent record added
below, object-storage location flagged UNVERIFIED pending an owner decision;
refreshed 2026-12-10 (factory run #265, D-20261210-02) — cover-email storage claim
qualified, sandbox-only beta framing made explicit, attachment list matches the
folder (the brief ships alongside it), 9-question count corrected in the brief;
refreshed 2026-12-18 (owner-delegated session, final pre-send QC) — legal texts
re-exported from the live app copy (free-beta DRAFT clause, launch-state SMS / push /
analytics wording), production storage now VERIFIED, contact address flagged
PENDING (domain not registered).*

## Engineering facts added 2026-12-08 (recent product changes the lawyer should know about)

1. **Opt-in calendar feed.** A player can subscribe their phone calendar app to
   their own upcoming matches (`users.calendar_token`, additive migration 0065,
   PR #360). What it shares: match date/time and the venue name/address for the
   user's own roster only. It is opt-in (no token exists until the user taps
   Subscribe), revocable in-app (every copy of the link starts failing with 404),
   and it dies with the account — deleted, banned and purged accounts return the
   same 404 (PR #361, run #261).
2. **Signup consent record.** Each login records WHICH version of the terms the
   user accepted and WHEN (`users.terms_accepted_at` + `users.terms_version`,
   migration 0063, PR #354). No backfill by design — a fabricated consent stamp
   would be a false legal record; each account self-stamps on its next login.
3. **Object storage location — VERIFIED on production 2026-12-18 (was UNVERIFIED
   2026-12-08).** The privacy copy says hosting/database/storage run "inside the
   Kingdom (Riyadh)". Since the `release/v4` deploy (2026-12-16) production has its
   own self-hosted S3 storage (SeaweedFS, Coolify service `koralink-prod-storage`) on
   the same Riyadh VPS (instance metadata `me-riyadh-1`), reachable only on the
   internal network. Venue photos, chat photos and dispute evidence store there;
   **avatar uploads stay switched off** on production. On 2026-12-18 the stored
   count was **zero files** (no venues yet). An **encrypted offsite copy** of the
   production upload buckets goes to the same private GitHub repository as the
   database backup (one manual verified copy + restore test 2026-12-18; the nightly
   production schedule is switched on before the first venue) — that is a
   transfer outside the Kingdom, covered by Q7 together with the database copy.
4. **Support / privacy contact address — PENDING, does not work yet.** Every legal
   text names `hello@koralink.sa`. As of 2026-12-18 the domain **`koralink.sa` is not
   registered** (DNS NXDOMAIN, no whois record), so mail to that address cannot be
   delivered. The owner will register the domain and mailbox (or pick another
   address) before launch; the legal texts read the address from a placeholder
   filled by two code constants (`apps/api/src/common/constants.ts`,
   `apps/player-pwa/src/lib/support-contact.ts`), so the swap is a two-line change. Q4 asks what the channel and response time must be.

## What to send, and in what order

| # | File | What it is | Priority |
|---|---|---|---|
| 1 | `cover-email.en.md` | The email to forward — copy everything under the line, fill two bracketed fields, attach the files below | Send first |
| 2 | `questions.md` | The **10 questions** with our engineering position on each and what we will do with the answer. Q1–Q3 and Q9 are launch-critical | **Core ask** |
| 3 | `payments-live-wording.md` | DRAFT EN+AR terms wording for a launch with **live** card payments, shown next to the current sandbox sentence (Q9) | **Core ask** |
| 4 | `lawyer-brief.md` (one level up) | What the product does, the controller/entity position, and the claims we know are still open | Context |
| 5 | `processors-and-transfers.md` | Processor table, data locations, cross-border flows, rights tooling | Context |
| 6 | `privacy-notice.en.md` | The privacy notice **as users see it** | Review |
| 7 | `terms.en.md` | The terms of use **as users see them** | Review |
| 8 | `pdpl-rights-and-refunds.en.md` | PDPL rights + refund/no-show extract | Review |
| 9 | `privacy-notice.ar.md`, `terms.ar.md`, `pdpl-rights-and-refunds.ar.md` | Arabic mirrors — for reference and for the PDPL Arabic-language question | Reference |

## How the exported files are produced

The privacy notice, terms and PDPL/refund extracts are **generated from the
product's own message files** (`apps/player-pwa/src/messages/{en,ar}.json`, the
`legal` namespace) by `scripts/build-lawyer-package.py`:

```bash
python3 scripts/build-lawyer-package.py
```

Consequences worth knowing:

- **The package cannot drift from the product.** If the app's legal text changes,
  re-running the script updates the package; the script also asserts **EN/AR key
  parity** and exits non-zero if a section exists in one language only.
- **The exports are copies, not sources.** To change what the lawyer reads, change
  the app message files and re-run the script — never edit the `.md` files here.
- Section discovery is automatic: any `<prefix>SomethingH` heading and
  `<prefix>SomethingBody<n>` paragraph is picked up without touching the script.

The four hand-written files (`questions.md`, `payments-live-wording.md`,
`processors-and-transfers.md`, `cover-email.en.md`) carry the engineering analysis
and the actual ask.

## What is settled and needs no lawyer time

Wallet withdrawals (deferred past launch, in-app credit only), the host late-cancel
forfeit, the player no-show fee, hosting inside the Kingdom, and card-data handling
are **owner decisions or shipped engineering facts**. They are listed in the appendix
of `questions.md` so the lawyer knows not to spend time on them. (Sandbox-only
*payments* is still the current owner decision — launch is a beta with sandbox
payments, real money a later milestone (D-20261113-03, D-20261114-03) — implemented
today as card top-up switched OFF in production, with the test environment on
sandbox keys; turning test-mode top-up on in production for launch is still a
pending execution step. The *wording for a launch with live payments* is now under
review — question 9.)

## Known gaps the package deliberately does not hide

1. **The controller name is a placeholder** ("KoraLink Sports") and there is no CR
   number — question 1 exists precisely for this.
2. **`hello@koralink.sa` does not work yet — the domain `koralink.sa` is not
   registered** (checked 2026-12-18) — the notice names it as the rights channel;
   question 4 asks what the channel and response time must be.
3. **The offsite backup copy is outside the Kingdom and ALREADY RUNNING** — since
   2026-12-02 the nightly encrypted database dump is pushed to the private GitHub
   repository and byte-verified; question 7 asks whether that transfer is acceptable
   (and, if not, how fast the offsite copies must be removed).
4. **Analytics are off at launch** — since 2026-12-14 the copy says so and names
   PostHog only as a possible future, consent-gated EU-cloud processor; question 5
   still asks whether that wording is enough.

## Regenerating / verifying

```bash
python3 scripts/build-lawyer-package.py   # regenerate + assert EN/AR parity
```
