# Run #285 — Gate 0 Retrospective + Compact Gates 1–3

Cycle: 2026-12-20T15:15Z fire (run #285, rotation 1 → API lane). Mode: autonomous.

## Gate 0 — Retrospective

Baseline: `ae7e5edb` (origin/staging tip at boot; run #284's docs commit).

- **Fix:feat ratio (last 15 on staging):** 5 fix / 3 feat / 7 docs — healthy.
- **Launch plan check (Life-OS launch-first):** production-plan §2 re-read — conditions
  3 (Moyasar keys), 4 (lawyer send), 5-push (VAPID) remain WAITING ON OWNER. No F-item
  buildable. Standard launch-first line recorded in the run report.
- **Worker-request ledger sweep (Phase 0 step 0):** `kanban/DECISIONS.md` WORKER-request
  rows re-verified against origin/staging code:
  - D-20261115-03 keep-warm resolve-by-name — ALREADY BUILT (`scripts/keep-warm-render.mjs`
    uses `createRequire` by package NAME; docblock cites D-20261113-40). Stale row → close.
  - D-20261121-06 atomic prod backup — ALREADY BUILT (`scripts/db-backup-prod.sh:27-29,39,104-117`
    carries the exact tmp+mv+trap pattern with the D-20261121-06 docblock). Stale row → close.
  - D-20261118-02 / D-20261119-02 email fail-loud — ALREADY BUILT
    (`apps/api/src/common/security/email-delivery.ts` `assertEmailDelivery()` throws at boot
    for prod-like runtimes with a missing provider/key; drift tripwire
    `email-delivery.drift.spec.ts` pins adapter↔guard parity; docblock cites D-20261119-02
    run #218). Stale reminder rows → close.
- **ADMIN STATE CHECK:** `git status --short apps/admin apps/api/src/modules/partner` → clean;
  `koralink-admin.service` active; admin log unchanged since 6ad8fd29. Admin items ELIGIBLE.
- **Standing bug-class sweep (Reviewer A):** all clean (0 CRITICAL / 0 IMPORTANT). Two
  MINORs on the dispute-attachment reaper (unbounded candidate iteration; evidence jsonb
  not trimmed) → recorded as follow-up leads, not boarded (P3-noise discipline).
- **Prior-run verification (Reviewer B):** run #284 claims 6/6 CONFIRMED with file:line
  (crash-copy locale order; global-error role=alert + digest; i18n 1417=1417; deploy-sync
  refuses before cmp; publish-api rollback proof; marker-before-swap). KC-31 source-side
  evidence banked (24h live re-probe owed next run).

## Gates 1–3 (compact, per item)

### Item 1 — P2-424(a): admin bearer path-allowlist
- **Problem:** the admin console's long-lived JWT rode EVERY outgoing call; the API accepts
  a bearer on every route → credential exposure to player-scoped endpoints (Strix MEDIUM
  `koralink-src_a28e`, parent-verified).
- **Scope:** client-side attach guard ONLY (part (a) of the boarded row). The API-side
  extractor narrowing is part (b) — separate surface, deliberately not smuggled in.
- **Contract:** `MANAGED_API_PATH_RE = /^\/(admin|auth|partner)(\/|\?|#|$)/` (exported);
  attach = `token != null && re.test(path)`; `credentials: 'include'` unchanged and primary.
  Call-site reality verified by Reviewer A #285: every console path literal is one of the
  three families → zero behavior change on the live surface.
- **Tests:** regex matrix (managed + query-strings; `/administer|/authentication|/partnerX`
  excluded; empty/relative excluded), source tripwire on the guard shape, health-signals
  stays the raw-fetch exception.
- **Files:** `apps/admin/src/lib/api.ts`, `apps/admin/test/p2424-bearer-allowlist.test.ts`.

### Item 2 — P2-483: chat-photo lightbox
- **Problem:** photo bubbles capped `max-h-64`, no zoom; no full-screen viewer exists in
  the PWA (Reviewer B #276, re-confirmed #285).
- **Contract:** tap bubble → full-screen overlay (modal band z-[80]), portaled via
  `<Portal>` (iOS stacking rule); state = message id → URL re-resolved from the live list
  every render (optimistic blob preview reconciles while open); dismissal = backdrop/X/
  Escape, never image-tap; `chatUrl()` managed-path guard unchanged (foreign path → no
  affordance at all); i18n `chatSheet.lightboxAria` EN+AR (parity 1418=1418).
- **Files:** `MatchChat.tsx`, `messages/{en,ar}.json` (+1 key each),
  `test/components/MatchChat.lightbox.p2483.test.tsx` (6 pins).

## Contract verification checklist (Gate 3)
- [x] No API surface changed → no mutation-return contract impact.
- [x] Frontend types: `MatchMessage` fixture matches `useMessages.ts:330` exactly (tsc 0).
- [x] Adapter reuse: lightbox reuses `chatUrl` + the bubble's derivation — no new API shape.
- [x] i18n: +1 key EN+AR, parity 1418=1418 verified programmatically.
- [x] Every user-facing string localized (overlay aria + close via existing `common.close`).
