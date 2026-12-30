# Run #304 — Cycle: P2-530 topups surface polish + reconcile-audit parity (Gate 0)

## Step-0 ledger read (DECISIONS.md first)
- No owner-standard conflicts: this item touches `apps/admin` + `apps/api/src/modules/admin` only;
  no design/UX reversal against the ledger (drawer stays the shared left-anchored RecordDrawer;
  money never moves from the page — the P2-529 tripwire contract is preserved and extended).
- D-20261218-01 checked (Reviewer B raised it as unbuilt): ledger row 2026-12-18 CLOSES it —
  "not needed if the fee is 0 (0-SAR join proven, rehearsal-20261213)". No build.

## Area audit (recent commits touching this surface)
- `be08b0ea` PR #430 (run #303): P2-529 built the surface (list + guarded verify + reconcile +
  CSV export + drawer). Specs: `topup-intents.service.spec.ts` (6+ pins), `topup-intents.money-routes.spec.ts`,
  `apps/admin/test/p2529-topups-surface.test.ts` (9 pins).
- Fix:feat ratio healthy (recent runs are feature+polish pairs; no reactive-fix loop on this surface).
- Tech debt found THIS run (fold-in): `reconcile()` audits `before: null` while `verify()` records
  truthful pre/post (PR #430 r3 fix) — parity gap on the audit trail of a money surface.

## Step-0 worker-request sweep (D-20261128-03 — ALL unbuilt requests resolved)
Run #304 verified every pre-#290 `WORKER request` row against live code (claims≠facts):
- D-20261215-01 (P2-473 NaN guard): **BUILT run #274** — PR #380 `62f88b00`, `parseIntParam` +
  spec; wired in both cited controllers.
- D-20261214-01 (PostHog wording + lawyer Qs): **BUILT** — privacy copy EN+AR "not active at
  launch / EU cloud / disclose before enabled" (en/ar.json privacySharingBody1+privacyCookiesBody1,
  landed with PR #384 `2bded260`); lawyer-package questions carry the PostHog + Q10 free-beta rows.
- D-20261216-01/-02, D-20261213-01/-02, D-20261214-02: closed by runs #277/#289 (PRs #385-#387).
- Contact page exists (`[locale]/contact/page.tsx` + i18n ns); watchdog §6 prod probes done run #251.
→ No unbuilt worker request remains; the runbook's "oldest first" queue is EMPTY.

## Premise-stale closures this run (premise ≠ failure — the work already shipped)
- **P2-488** (CHAT_UPLOAD_CAP consumption): BUILT run #280 — PR #401 `525bd1c2` (code-only cap
  branch, MatchChat.tsx:421; i18n photoCapReached EN+AR present). The board row predates the fix.
- **P2-516** (venue distance sort / near me): ALREADY SHIPPED — Nearby default pill → useLocation
  coords → server lat/lng → `distance_m ASC` order (venues.service.ts:207) + stable nulls-last
  client sort (clubs/page.tsx:185) + formatDistance rendering (MatchCard.tsx:186 pattern). Residual
  (radius control) stays folded into the row's own note.
- **P2-150** (cross-session build lock): standing protections are live doctrine — worktree lanes
  (Phase 3.9), `gh pr list` dup-guard (P2-150 itself), gated mirror cards (t_ce9a513a parent),
  tracked-drift deploy guard. No further code to build.

## Build pick (why P2-530)
- Rotation 304%4=0 (PWA lane + design lens) — but every PWA-lane TODO row is owner-gated
  (PSP/RBAC/product-shape) or premise-built; the only non-gated, non-admin-dirty, user-visible
  surface work is **P2-530** (extends the brand-new P2-529 ops surface; admin tree clean at
  step-0: `git status --short apps/admin apps/api/src/modules/partner` = empty).
- F-items (production plan §2/§5): none buildable — all remaining conditions owner-gated
  (F3 Moyasar sitting, F4 lawyer send, F5 push keys).
