# OWNER-QUEUE — Abdullah's one-stop action list (refreshed run #280, 2026-12-18)

## Snapshot (run #280)
- Open PRs: #399 (consent-banner, sibling — ALL checks green, review artifact verified, awaiting owner/sibling decision to merge) · #388 (promote DRAFT, re-pinned `21504a93`, ALL checks green — OWNER MERGE ONLY)
- Promote gap: 226 ahead of main · last promote 2026-12-16 (`f04392b3`) · pending migrations: ZERO (journals at 68 both sides)
- Services: api/pwa/admin all active · API health 200 · journal err clean ×3 (5h) · Sentry: 1 one-off external-connect timeout (KORALINK-API-21 ×1, MINOR, no action)
- Staging tip: `525bd1c2` (PR #401 P2-488 merged+deployed)

## The 20-minute sitting list (from readiness/owner-manual/v4-sitting-sheet.md — one sitting clears these)
| ID | What's needed | Close line | Deadline |
|----|--------------|------------|----------|
| ASK-9 | Lawyer package SEND (package is truthful + rebuilt; run #255 proved it) | Send the email (owner's mailbox) | OVERDUE — loudest |
| Required-check wiring | Make CI `gate` a REQUIRED check on staging (branch protection) | gh api or Settings→Branches→Protect staging→require 'gate' | before v4 promote |
| NEW-12 | Storage posture for prod (SeaweedFS S3 vs owner-managed) | one chat line: keep SeaweedFS / swap / defer | pre-launch |
| D-20261207-04 | Refund rail policy (card-reversal vs store-credit-only; P2-447) | one chat line | pre-launch |
| P2-475 | VAT/tax line stance on receipts (lawyer Q10/Q6 pair) | one chat line after lawyer | post-lawyer |
| P2-476 | Venue-image moderation policy (owner-shaped content policy) | one chat line | pre-open-onboarding |
| NEW-10 | Age-key escrow + backup repo go (F9 offsite is LIVE, push-gated) | create repo / hand escrow | pre-launch (backups push-gated) |
| D-20261203-14 | First real admin account (admin console bootstrapping) | owner creates from the console | pre-launch |
| D-20261129-06 | Retire old Render/Vercel/Neon stack go/no-go | one chat line | post-promote |
| Sibling fork | `feat/observability-launch-visibility` is a stale duplicate (content merged via #384/#385; its tip reverts 2 shipped fixes) — abandon it; PR #399 is the live consent-banner lane | "abandon the fork" → factory closes it next run | any time |
| Promote | PR #388 merge (ZERO migrations; all checks green at `21504a93`) — after the sitting items above | "go" → owner merges; Coolify deploys follow per runbook | the v4 sitting |

## Closed since last refresh
- B9 prod Redis — CONFIRMED closed (run #279 via refreshed plan §0a)
- B4 push keys — CONFIRMED closed (same)
- D-20261206-03 prestate lock-liveness — executed + validated run #279
