# Run #253 — D-20261204-02/-03 (lawyer-package truth + privacy-notice parity)

## Gate 0 — Retro (compact)

- Area audited: `docs/legal/lawyer-package/` (generated package), `users.service.ts`
  (exportData/purge), matches pricing paths, PaymentSheet/CostFooter.
- Worker requests D-20261204-02 (run 15:15Z, finish Sat 12-05) + D-20261204-03 (staging
  parity) dated TODAY — highest launch-lane priority (lawyer send = Sunday 12-06).
- DECISIONS.md read first (ledger supremacy): no owner standard contradicts truth-fixing
  the package (the request explicitly says "state only what the code does… raise [policy]
  as lawyer questions" — reversible, worker-scoped).
- Prior-run claims (run #252 / PR #345): Reviewer B CONFIRMED all 4 with file:line.
- Health snapshot: 3/3 services active, API health 200, zero err entries in 5h.
- fix:feat ratio healthy; no tech-debt regressions found in the touched areas.

## Gates 1-3 — Compact (both items)

**Problem.** The lawyer package (generated from the app's `legal` i18n namespace) made
claims the code does not satisfy: all backups rotate at 30d (false — offsite push is
upload-only), platform fee "disclosed before payment" (false — embedded in price, no
line), Q3 cited a nonexistent file. AND the app itself did not do what the notice
promises: export omitted own chat/DMs/reviews, purge kept the avatar file, no fee line
before payment.

**User story.** As the lawyer, I review a package whose every engineering statement is
true today. As a player, the export contains what the notice says it contains; after
account purge my avatar file is really gone; before I pay, the platform fee is its own
line.

**Scope.** IN: 6 package files regenerated; 3 i18n keys per phase (truthful per merged
tree); export v2 (own-authored only); purge avatar-file deletion (best-effort, own-path
guard); fee lines (PaymentSheet + CostFooter); reschedule margin from settings; ICS
PLAYER_URL; meta line. OUT: retention-policy changes, refund rail, purge-repository
guarantees (lawyer questions, owner-only).

**Contract (Gate 3 checklist):**
- [x] Export v2: schemaVersion:2 + 3 new arrays; v1 keys all retained (spec pins).
- [x] purgeExpiredAccounts returns count (unchanged); avatar deletion best-effort
      AFTER tx; no throw path added.
- [x] PaymentSheet.platformFee?: number|null — null hides the line (no wrong number).
- [x] MatchDetailApi.pitch_cost_sar? (server column already in findOne payload).
- [x] reschedule re-price: same formula, margin from settings.getNumber (fallback const).
- [x] ICS URL: PLAYER_URL w/ trailing-slash strip, fallback koralink.app.
- [x] i18n: payment.platformFee + host.platformFee EN+AR; 3 legal keys ×2 locales;
      leaf parity pinned (p218).

## Gate 4 — Slices shipped

1. PR #346 (MERGED a1e75099): D-20261204-02 part 1 — truthful copy (EN+AR) + package
   rebuild + Q3/Q4/Q7 facts + 3 truth pins. Gates: vitest 199/1478, tsc 0, turbo 3/3.
   PR-Agent r1: 1 IMPORTANT (erasure overclaim) + 2 MINOR — all 3 resolved in #347.
2. PR #347: D-20261204-03 — export v2, purge avatar delete, fee lines, trio + package
   rebuild to the NEW truth + AR tripwire gap fix. Gates: API jest 180/1904, PWA vitest
   199/1478, tsc 0×2, turbo 3/3.

No migrations (zero schema changes) → no db:migrate, no journal tripwire run needed
(nothing under apps/api/drizzle touched).
