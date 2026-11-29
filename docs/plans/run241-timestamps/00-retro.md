# Run #241 — withTimestamp hardening candidate (Reviewer A run-#241 IMPORTANT-2) — REFUTED, nothing to build

## Outcome: REFUTED (claims≠facts, 2026-11-29)

Reviewer A flagged two bare `.set()` updates skipping `updated_at`:
`media.service.ts:221` (setUserAvatar) and `venues.service.ts:542` (rating recompute).

**Parent code read DISSOLVED the finding:** both tables' `updated_at` columns carry drizzle's
`.$onUpdateFn(() => new Date())` (schema.ts:284-286 users; venues block at schema.ts:358-365
with the same chain), so Drizzle injects the stamp into EVERY application-code UPDATE — bare
`.set()` payloads included. The flagged sites are already correct. No code was changed; the
lane worktree prepared for this item was removed unused.

**Scope guard honored (run-#186 trap):** the plan considered wrapping the flagged payloads in
`withTimestamp(...)`. Before editing, the target columns were verified — `transactions` has NO
`updated_at` column at all (Reviewer A's first finding, the refund flip, is therefore
doubly-refuted: no column to stamp + the FOR UPDATE lock + in-tx status re-assert already cover
the race). `withTimestamp` on a columnless table = live 500; the check prevented that.

## Full disposition of Reviewer A run-#241 findings

| Finding | Verdict | Evidence |
|---|---|---|
| I-1 transactions refund flip bare `.set()` | REFUTED | `transactions` has no `updated_at` (schema block at :560-580 carries created_at only); FOR UPDATE lock + `status !== 'Completed'` re-assert inside tx (transactions.service.ts:91-101) covers concurrency; `onConflictDoNothing` covers replay |
| I-2 media avatar + venue rating bare `.set()` | REFUTED | `$onUpdateFn` auto-stamp on both tables (schema.ts:284-286, :361-365) |
| I-3 match-fees.ts imports @nestjs + drizzle (domain-purity) | REFUTED as drift | file predates the hex baseline; api_exc_total 355 baseline INCLUDES it; hex-audit run #241 clean 11/11; AGENTS.md §1.2 standing baseline |

## Reviewer B run-#241 gap-pass corrections (same claims≠facts pass)

| Claim | Verdict | Evidence |
|---|---|---|
| P0-2 "no dispute SLA/escalation" | REFUTED | disputes.scheduler.ts:22 daily SLA sweep → escalateOverdueDisputes → sla_escalated flag + evidence entry (P1-63, run #109); admin filter at disputes.service.ts:75 |
| P1-4 "no push-category preference API" | REFUTED | user_notification_prefs table (schema.ts:299+) + PATCH via users.service.ts:825-862 + send-path mute gate notifications.service.ts:288-316 |
| P0-1 dispute creation accepts no attachments | CONFIRMED | create-dispute.dto.ts:11-25 — only type + reason; boarded as NEW P1 card t_62d1ce47 |
| P1-3 wallet history page/offset only | CONFIRMED | wallet.controller.ts:107; boarded as NEW P2 card t_dc665356 (with the official Drizzle cursor guide cited) |

Net: 0 CRITICAL, 0 buildable IMPORTANTS; 2 new board rows; Moyasar webhook guards verified
intact end-to-end (Reviewer A 20-call sweep).
