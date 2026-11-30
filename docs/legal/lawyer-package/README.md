# KoraLink — Lawyer Package

*Prepared by the engineering team for legal review. **Facts only — no legal
conclusions.** Prepared 2026-11-30 (factory run #245, Life OS worker request
D-20261130-02).*

## What to send, and in what order

| # | File | What it is | Priority |
|---|---|---|---|
| 1 | `cover-email.en.md` | The email to forward — copy everything under the line, fill two bracketed fields, attach the files below | Send first |
| 2 | `questions.md` | The **8 questions** with our engineering position on each and what we will do with the answer. Q1–Q3 are launch-critical | **Core ask** |
| 3 | `lawyer-brief.md` (one level up) | What the product does, the controller/entity position, and the claims we know are still open | Context |
| 4 | `processors-and-transfers.md` | Processor table, data locations, cross-border flows, rights tooling | Context |
| 5 | `privacy-notice.en.md` | The privacy notice **as users see it** | Review |
| 6 | `terms.en.md` | The terms of use **as users see them** | Review |
| 7 | `pdpl-rights-and-refunds.en.md` | PDPL rights + refund/no-show extract | Review |
| 8 | `privacy-notice.ar.md`, `terms.ar.md`, `pdpl-rights-and-refunds.ar.md` | Arabic mirrors — for reference and for the PDPL Arabic-language question | Reference |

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

The three hand-written files (`questions.md`, `processors-and-transfers.md`,
`cover-email.en.md`) carry the engineering analysis and the actual ask.

## What is settled and needs no lawyer time

Wallet withdrawals (deferred past launch, in-app credit only), the host late-cancel
forfeit, the player no-show fee, sandbox-only payments, hosting inside the Kingdom,
and card-data handling are **owner decisions or shipped engineering facts**. They are
listed in the appendix of `questions.md` so the lawyer knows not to spend time on
them.

## Known gaps the package deliberately does not hide

1. **The controller name is a placeholder** ("KoraLink Sports") and there is no CR
   number — question 1 exists precisely for this.
2. **`hello@koralink.sa` has no reachable mail infrastructure** — the notice names it
   as the rights channel; question 4 asks what the channel and response time must be.
3. **The offsite backup target is outside the Kingdom** and the owner action that
   would enable it (NEW-10) is still open — question 7 asks whether it is acceptable.
4. **The copy names PostHog while analytics is off at launch** — question 5 asks
   whether that needs a launch-state qualifier.

## Regenerating / verifying

```bash
python3 scripts/build-lawyer-package.py   # regenerate + assert EN/AR parity
```
