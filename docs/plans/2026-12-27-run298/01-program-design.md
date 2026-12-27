# Run #298 — P2-522 Admin Mutation Error-Surfacing (Gate 0–3 compact)

Cycle: 2026-12-27T01:15Z cron slot · lane `lane/run298-p2522` · branch base = origin/staging `25e2de66`

## Gate 0 — Retro (area audit)

- Rotation 298 % 4 = 2 → **Admin lane**. ADMIN STATE CHECK at boot: shared checkout `apps/admin` +
  API partner/admin modules **CLEAN** (zero dirty files, `git status` vs origin/staging empty) →
  admin-lane items ELIGIBLE; last admin-area commit = `710ad6ca` (PR #416, run #290).
- Board premise audit (claims≠facts on prestate candidates): P2-436 **already BUILT** (PR #416 run
  #290 — prestate row stale, not re-picked); P2-481 still **waiting-owner** (surface decision) →
  ineligible; P2-488/477/478 closed. P2-520 (DM REST read fallback) = PWA-lane slice, held for a PWA
  rotation.
- Recent admin commits: #416 (P2-436 raw-fetch boundary), #412 (P2-499 offline guards ×9), #410
  (P2-424a bearer allowlist). The reactive-error layer was the last un-covered mutation class.
- Standing bug-class sweep (Reviewer A, 10 classes): all clean on tip.

## Gate 1 — Product spec

- **Problem:** on three admin mutation surfaces a failed write vanished silently — operator sees
  the busy spinner reset, no error anywhere; an unhandled promise rejection hits the console.
  Surfaces: pitches `toggleActive` (is_active PATCH), matches `cancel` (POST cancel), partner
  settings `submit` (verification PUT — partner believes paperwork landed when it did not).
- **User story:** as an admin/partner, when my action fails (offline, 409, 500, session expired) I
  must see truthful localized copy telling me nothing was saved and to retry.
- **Success criteria:** every mutating admin UI file carries a catch; the three surfaces render
  classified copy via `role="alert"`; tripwire spec pins the census + idiom; zero new i18n keys.

## Gate 2 — Architecture

- Pure frontend (apps/admin). No API/schema/i18n changes. Fix mirrors the P2-451 venues pattern:
  `catch (e) → setState(apiErrorToMessage(e, tr, fallbackKey))`, reset at call start, render
  `role="alert"`. Copy reuses existing keys (`errors.failed` what/why/next, `adminPitches.failed`).
- Files: 3 pages + 1 new census spec `apps/admin/test/p2522-mutation-error-surfacing.test.ts`.

## Gate 3 — Program design (contract checklist)

- [x] Mutation UX contract: failure path returns classified localized copy (apiErrorToMessage
  bucket → `errors.<bucket>`, fallback key per page) — same shape venues/users/disputes already use.
- [x] No field silently undefined; no API shape touched; no adapter touched.
- [x] i18n keys: `errors.failed` EN+AR exist (:1045 both), `adminPitches.failed` EN+AR exist —
  parity preserved (no key count change).
- [x] a11y: `role="alert"` render block per surface (screen readers announce); reset before retry.
- Gates 1–3 executed autonomously per factory-loop skill (cron mode, no approval pauses).
