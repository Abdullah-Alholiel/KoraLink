# Blocked-card triage — run #240 (worker request D-20261128-04, 2026-11-28)

The Hermes Kanban mirror (`koralink-factory-loop`) holds **18 cards in `blocked` status**. Worker asked: for each, is it genuinely stuck (needs work with a recorded blocker) or waiting-on-owner, and is the premise still true? Claims≠facts code-reads done this run (greps cited per line). **Recommendation: a board-sweep run closes the 7 STALE rows** (mirror comment `verified-stale` + BOARD.md row removal or premise-note); none of the 18 blocks launch.

| # | Card | Board ID / topic | Verdict | Evidence (checked 2026-11-28) |
|---|---|---|---|---|
| 1 | t_8b005c9f | Admin Drawer right-anchored in LTR | **STALE (premise inverted)** | Owner rule d0862a7 anchors drawers RIGHT deliberately (DECISIONS.md ledger supremacy; run #77-era regression proved the opposite direction). Close. |
| 2 | t_94da5e90 | P2-182 audit escapeLikePattern dedup | **STALE** | `audit-list.service.ts:5,41-42` already imports + uses escapeLikePattern with `ESCAPE '\\'`. Work landed. Close. |
| 3 | t_1d3f8423 | P2-234 slot availability stale at tap | **MOSTLY STALE** | SlotPicker.tsx:47,186 already has `refetch` + a retry button on error. Residual (revalidate-on-select) is small polish, not blocked — reopen as P2 polish if ever prioritized. |
| 4 | t_c61e3642 | P2-238 completeProfile 23505 race → 500 | **STALE** | auth.service.ts:324-353 catches 23505 and retries auto-pick (comment documents exactly this fix). Close. |
| 5 | t_c140d801 | P2-239 PaymentSheet hardcodes SAR | **STALE (premise drifted)** | PaymentSheet.tsx:26,43 — currency is a prop defaulting 'SAR', not hardcoded. Close. |
| 6 | t_d85186ed | P2-240 socket token in localStorage | **WAITING-OWNER (security posture)** | socket.ts:34,66,74 still uses the localStorage Bearer path (cookie preferred when same-site). Fix = auth-posture change (cookie-only cross-site) — owner register (credentials/auth design). |
| 7 | t_4c704539 | P2-241 Reviewer A run-153 MINOR cluster | **PARKED BACKLOG** | bundled minors; no recorded blocker, just never picked. Convert to P2 backlog row. |
| 8 | t_256db7f3 | P2-280 join fee visible before commit | **PARKED (spot-check first per row)** | needs the spec'd spot-check before any build; product-shape question. Keep parked. |
| 9 | t_06a208ad | P2-281 Reviewer B run-176 design MINORs | **PARKED BACKLOG** | M-1..M-4 minors, aged. Convert to backlog. |
| 10 | t_796cfb2d | P2-362 payout-receipt PRIZE lookup host-scope — "FIXED run #206" | **STALE (title says it)** | card body records the fix; status never updated. Close. |
| 11 | t_114a80af | P2-369 topup reconcile hardening (expiry floor + bounded guard) | **STALE** | wallet.topup.service.ts:73-74,190,486,575 — expiry window + 'failed' handling + replay heal all present (t_b8468d98 pins). Close. |
| 12 | t_ce9a513a | FACTORY-LOOP convention card | **PERMANENT — never touches** | parent gate for the whole mirror; blocked-by-design. Do not close, ever. |
| 13 | t_e6dccff7 | P1 dispute appeal queue invisible | **PARKED (P1 backlog)** | real gap, no owner gate, just unbuilt; blocked status mislabels it — should be todo/backlog. |
| 14 | t_b463a01e | P1 Admin CSV on 11/14 pages | **MOSTLY STALE** | CSV now on 8 (dashboard) pages by grep (exports landed via PR #73/#75-era + partner CSV); residual = count the true remainder before closing. |
| 15 | t_5f077dcb | P1 AdminAuthGuard fine-grained RBAC | **WAITING-OWNER (P1-59 register)** | RBAC design = owner-only register; can() sweep (PRs #294/#295) covered the UI half. Keep blocked=owner. |
| 16 | t_0b2b69ba (chat idempotency/media/pagination) | P1 API/Chat bundle | **PARTLY BUILT (backlog remainder)** | optimistic-send idempotency landed (client_message_id reconcile pattern, references/optimistic-realtime-send.md); media + pagination caps = product scope → backlog. |
| 17 | t_d909dcf1 (refund events silent) | P2-193 refund notifications | **WAITING-OWNER (payments lane)** | refunds credit wallet silently in-app; push/email notify = payments/UX shape tied to P0-2 go-live. Keep owner-tagged. |
| 18 | P1-68 WS restore-token card | P1-68 spent restore-token session | **STALE** | app.gateway.ts:191-199 explicitly rejects `purpose:'restore'` JWTs at handshake (P1-68 fix comment in-tree). Close. |

**Tally: 8 STALE (close in a board sweep) · 1 MOSTLY-STALE w/ residual (P2-234) · 1 MOSTLY-STALE (CSV count) · 1 PARTLY-BUILT (chat bundle) · 3 WAITING-OWNER (P2-240 auth posture, P1-59 RBAC, P2-193 refund-notify) · 3 PARKED BACKLOG (P2-241/280/281 + dispute-appeal queue mislabeled) · 1 PERMANENT (convention card).**

---

## Addendum — 2026-12-02 (run #249, worker request D-20261202-02)

Tally UNCHANGED from the 2026-11-28 triage: **8 STALE · 2 MOSTLY-STALE (P2-234 residual, CSV count) · 1 PARTLY-BUILT · 3 WAITING-OWNER · 3 PARKED BACKLOG · 1 PERMANENT**. Delta since 11-28:

- **P1-45 admin push composer BUILT** (run #249, PR #331): closes the D-20261106-06 "decided but unproven" row from D-20261130-01 — the admin/venue-owner broadcast composer is real (route list in the PR; ownership verified server-side; 5/hour throttle; audit rows).
- **Unblockers for the 3 WAITING-OWNER rows:** P2-240 (socket token in localStorage) → owner auth-posture call (cookie-only cross-site); P1-59 (fine-grained RBAC) → owner RBAC design register; P2-193 (refund notifications) → payments lane at O3/P0-2 go-live.
- **Sweep recommendation stands:** a board-sweep run closes the 8 STALE rows (mirror comment `verified-stale` + row cleanup). None of the 18 blocks launch; live launch state = scripts/launch-sitting-check.sh (this PR).
