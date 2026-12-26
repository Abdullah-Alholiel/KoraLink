# Run #295 — Gate 0 Retro (DM recall + photo-cap truth)

**Date:** 2026-12-25T1515Z · **Lane:** DB & Infra rotation (295%4=3) · **Branch:** lane/run295-dm-recall (from origin/staging `00f3895d`)

## What this cycle touches

DM (personal_messages) surface — merged run #294 (PR #421 `1319c624`): photo attachments
end-to-end. Live deploy `20261225T035143Z-0f86e50ef04f`, ALL GREEN.

## Review inputs (this run, claims≠facts applied)

- **Reviewer A (code quality):** 0 CRITICAL / 1 IMPORTANT / 3 MINOR.
  - IMPORTANT — **systemd `StartLimitIntervalSec`/`StartLimitBurst` sit under `[Service]` in
    `apps/player-pwa/deploy/koralink-pwa.service:26-27` + `apps/admin/deploy/koralink-admin.service`
    (modern systemd ignores them there → restart-rate protection silently OFF). The API unit was
    fixed in PR #406 (comment names the lesson); PWA/admin were never back-ported. Parent-verified
    in source + in the INSTALLED units (`~/.config/systemd/user/koralink-{pwa,admin}.service:33-34`
    carry the same misplaced keys; the installed API unit has the `[Unit]`-section fix). → **This
    run's item 2** (tiny lane + PR).
  - MINORs → pickup-lane fold-ins (0063/0065 non-idempotent DDL; `::text` cast note;
    db-backup-prod python literal quoting).
- **Reviewer B (product gaps + run-#294 verification):** all 4 run-#294 claims VERIFIED
  (composer/bubble/lightbox wiring, i18n keys both locales, offline-queue attachment carriage,
  participant-only serve). Gaps ranked; the sharpest is **self-inflicted run-#294 fallout**:
  - **P1 — `dmPhotoCapReached` promises a remedy that doesn't exist** (en/ar.json:1154 "Older
    photos would need to be removed" — no message delete route exists;
    conversations.controller.ts exposes only POST/GET).
  - P1 — DM messages are irrevocable (typos/privacy permanent; PDPL-sensitive market).
  - P1 — avatar upload runtime-gated: **REFUTED as a staging gap** — `apps/api/.env:58
    AVATAR_UPLOAD_ENABLED=true` (staging ON; prod posture = owner-queue row, NEW-12 class).
  - P1 — no distance sort in discovery (venues have coords; real gap, next venues touch —
    board row, not this run).
  - P2s — broadcasts scheduling, Apple Pay/mada, recurring-match PWA UI, player-to-player rating
    → board rows (P3/roadmap), not this run.

## Decision (pick)

**Item 1 = DM message delete/recall (sender-only soft delete) + photo-cap copy truth.** Kills TWO
reviewer-B P1s with one contract: the cap promise becomes true (deleting own photo messages frees
slots via best-effort storage-object delete), and accidental sends become recoverable. Fully
reversible, additive migration, no owner gate, no money/credentials surface.

**Item 2 = systemd StartLimit placement fix (PWA + admin units).** Back-port the PR-#406 API-unit
fix; 3-line move + comment; deployed same-run (daemon-reload; no restart needed for the limit to
arm).

**Not built this run (deliberately):** push retraction (Web Push has NO server-side retraction
primitive — delivered notifications are unretractable on iOS; industry parity: WhatsApp/Telegram
also cannot retract delivered pushes; documented in 01-program-design), distance sort (needs
geolocation UX decisions → board row), admin-portal items (clean but no board item demands one).

## Tech-debt observed (recorded, not fixed)

- Snapshot-chain convention: 0066/0067 snapshots don't carry the new columns (raw-SQL-only
  convention copies the previous snapshot; drizzle-kit generate is dead on this VPS). The CI
  journal tripwire (8 specs) is the real gate — consistent with the established convention.
- `mergePersonalMessages` + WS reconcile pattern is now 762 lines in useConversations.ts — the
  delete listener rides the existing mount effect; no refactor this cycle.
