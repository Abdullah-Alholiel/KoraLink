# OWNER-QUEUE — Abdullah's one-stop action list (refreshed 2026-12-18 owner-delegated session, after run #280)

## Snapshot (2026-12-26 ~02:0xZ, factory run #296)
- **Run #296 (01:15Z):** verification run + lane build in flight. KC-40 + KC-41 CLOSED (24h re-probes LIVE GREEN — DM photos + delete/recall all legs on the deployed `730f2ef1` build). Board surgery: P2-421/422/425/426/427 flipped DONE (fixes landed run #246 PR #326 `8cae13ed`, verified on-tree). **PR #388 RE-PINNED `125a42e7` (281 ahead, TWO pending migrations 0067+0068, both additive-only) — merge = owner go, then prod migrations FIRST, then the three Coolify deploys.** P2-519 (DM date-group defects, Reviewer A) BUILT via zeroshot lane 01a2b003 (Opus 5.5) — PR at intake. Hex lane clean post-fold (430).
- **Loudest owner asks (unchanged):** Claude sign-in EXPIRES 2026-12-31..2027-01-03 (`claude auth login` with CLAUDE_CONFIG_DIR=/home/ubuntu/.claude — lane+tier-2 die without it) · ASK-9 lawyer SEND (overdue) · required-check wiring · B4 push phone test · NEW-12 storage posture.
- Staging serving `730f2ef1` releases (api `20261225T181140Z-`, pwa `033D7NmW5KH84RHgWl8s8-`, admin `jOZc5LtbqVOcA_POWQEtv-`).
Snapshot (run #298, 2026-12-27 ~01:2xZ): staging 289 ahead of main · promote pin **`6c0fe89e` refreshed + PR #388 title/body updated** (289 ahead, TWO pending migrations 0067+0068, both additive-only) · pending migrations 0067+0068 (additive-only) · services api/pwa/admin active · **run #298 built P2-522 (PR #425 squash `6c0fe89e`, PR-Agent r1-r7 triaged → r8 clean; deploy leg post-lock; KC-44 due 12-28)** · KC-42/43 CLOSED with final re-probes
Snapshot (run #297, 2026-12-26): staging 285 ahead of main · promote pin 125a42e7 (refresh post-deploy) · pending migrations 0067+0068 (additive-only) · services api/pwa/admin active

## Snapshot (2026-12-24 ~16:3xZ, factory run #293)
- **Run #293 (15:15Z):** P2-505b BUILT via zeroshot lane 01a2a8b3 (Opus 5.5) — **PR #420 squash `503c7837` MERGED+DEPLOYED** (admin dispute evidence-append withTimestamp — the PR-#415 twin; tripwire pins the admin twin; CI 15/15; deploy H1-H9 + release-verify ALL GREEN, dist proven). KC-38 CLOSED green (run-#292 chunks byte-identical); KC-39 opened (24h re-probe due 12-25). Promote PR #388 RE-PINNED `503c7837` (271 ahead, ZERO migrations).
- **NEW OWNER ASK — Claude sign-in EXPIRES 2026-12-31..2027-01-03**: without renewal the zeroshot lane (Opus 5.5) and `claude -p` tier-2 die next week. Close line: run `claude auth login` (or `claude setup-token` for unattended) with `CLAUDE_CONFIG_DIR=/home/ubuntu/.claude`.
- Old-stack retirement (D-20261129-06) would also silence the ×120 legacy-Render-pod Sentry quota noise (hibernated pod `srv-…hibernate…`, lastSeen 11-30).
- Staging serving `503c7837` releases (api `20261224T161657Z-`).
- Promote gap: **271 ahead of main** · pending migrations: ZERO (repo journal 68 = prod journal 68) · PR #388 pin = `503c7837` (current) · merge owner-only.

## Snapshot (2026-12-23 ~17:1xZ, factory run #291)
- **Run #291 (15:15Z):** P2-507 BUILT via zeroshot lane 01a2a38a (Opus 5.5) — **PR #417 squash `ebd77167` + PR #418 squash `2b85f67e` MERGED+DEPLOYED** (settings hub now carries an inline push toggle + the granular-prefs path; PR-Agent r1 analytics/timing MINORs fixed same-PR, r2 discoverability regression fixed in #418; CI 15/15 both). Deploy rc 0 on `3180ac2f`, release-verify + real-browser checks green; served settings chunk byte-verified. Board: P2-48 closed premise-stale; P2-508 added (wallet cards stub). KC-36 closes 12-24; KC-37 opened (24h re-probe).
- Promote gap: **265 ahead of main** · pending migrations: ZERO (repo 68 = prod 68) · PR #388 pin `87227c68` now 6 behind — refresh rides the next promote touch; merge owner-only.
- Staging serving `3180ac2f` releases (player-pwa `K53Ww4wIlw8mfdqq6k7m7-3180ac2f`).
- **Factory run #289 (15:15Z):** **INCIDENT+REPAIR** — run-#288's closeout commit `e03e548b` ("docs") carried working-tree REVERTS of PR #414's code (lightbox UX states, z-[85], DeleteAccountSheet locale, 3 i18n keys, tripwire test); the repo tip regressed while staging kept SERVING cc53c8b4 bytes (users never saw it). Found by Reviewer B's KC-35 verification. **PR #415 squash `87227c68` MERGED+DEPLOYED**: all five files restored byte-identical to `cc53c8b4` + P2-505 withTimestamp trio (3 bare .set() writes on updated_at tables) + source tripwire. All three apps re-published on `87227c689287` releases; release-verify ALL GREEN. CI 15/15; PR-Agent "No major issues". Promote PR #388 RE-PINNED `87227c68` (259 ahead, ZERO migrations).
- Owner reviews all 12-22/23 items per D-20261218-03 (TODAY). Sibling branch feat/observability-launch-visibility = stale duplicate, recommend delete after the 12-22 review.
- Prod: `release/v4` `f04392b3` — API health 200, PWA 200, admin 200 · Redis (Valkey) connected · top-up OFF · Turnstile ON (real keys)
- Staging: API/PWA 200, admin 307→login · serving `87227c68` releases (PWA FU88cPHSexj1j0EW_2q1k-, admin woZajlmFoFC-jOvhosyI4-, api 20261222T160051Z-)
- Promote gap: **259 ahead of main** · pending migrations: ZERO (repo journal 68 = prod journal 68) · PR #388 pin = 87227c68 (current)

**Run #288 (01:15Z 12-22):** P2-502/503/504 BUILT via zeroshot lane 01a29b5f (Opus 5.5) — **PR #414 squash `cc53c8b4` MERGED+DEPLOYED+LIVE-verified** (chat-photo lightbox loading/error states + z-[85] band + DeleteAccountSheet date locale; PR-Agent r1 session-brick MINOR fixed, r2 'PR Code Verified'; CI 15/15 ×2 heads). Deploy guard's FIRST LIVE refusal (exit 7 on fresh staged stale-KNOWN-CHECKS bytes) → restore → exit 0 → release-verify ALL GREEN; served chunk 6202 carries the new states (disk==HTTP sha). KC-33/34/10 CLOSED with live evidence; KC-35 opened (due 12-23). Staging on `cc53c8b4`.
- **Factory run #288 (01:15Z):** P2-502/503/504 BUILT via zeroshot lane 01a29b5f (Opus 5.5) — **PR #414 squash `cc53c8b4` MERGED+DEPLOYED+LIVE-verified** (chat-photo lightbox loading/error states + z-[85] band + DeleteAccountSheet date locale; PR-Agent r1 session-brick MINOR fixed, r2 'PR Code Verified'; CI 15/15 ×2 heads). Deploy guard's FIRST LIVE refusal (exit 7 on fresh staged stale-KNOWN-CHECKS bytes) → restore → exit 0 → release-verify ALL GREEN; served chunk 6202 carries the new states (disk==HTTP sha). KC-33/34/10 CLOSED with live evidence; KC-35 opened (due 12-23). Staging on `cc53c8b4`.
- Owner reviews all 12-22/23 items per D-20261218-03 (TODAY). Sibling branch feat/observability-launch-visibility = stale duplicate, recommend delete after the 12-22 review.
- Prod: `release/v4` `f04392b3` — API health 200, PWA 200, admin 200 · Redis (Valkey) connected · top-up OFF · Turnstile ON (real keys)
- Staging: API/PWA 200, admin 307→login · serving `cc53c8b4` releases (PWA K8MJ97Iy0mVS6SkyXY0L5-, admin Kt0bk3Zt8H4IF576-DYYy-, api 20261222T022119Z-)
- Promote gap: **~256 ahead of main** · pending migrations: ZERO (repo 68 = prod 68) · PR #388 pin f59f16f2 now ~8 behind — re-pin rides the next promote refresh

**Run #287 (15:15Z 12-21):** P2-500 remaining leg BUILT+MERGED+DEPLOYED (PR #413 squash `86665e8e` — truthful [FAIL] restart line on ALL THREE publish scripts + deploy tracked-drift guard exit 7/8, 11 PR-Agent rounds all triaged, r11 clean; drill-proven live). **Deploy on 86665e8e exit 0 (the new guard ran natively) + release-verify Mode A ALL GREEN.** KC-33 evidence banked; KC-34 opened (due 12-22). Promote PR #388 pin now 4 behind (f59f16f2 vs 86665e8e/252) — re-pin rides the next promote refresh. Owner asks unchanged.

**Run #286 (01:15Z 12-21):** P2-499 BUILT+MERGED+DEPLOYED (PR #412 squash `0f7e9807` — proactive offline guards on all 9 admin mutation surfaces, re-scoped claims≠facts from 12 pages to 4 pages + 5 shared drawers; census tripwire pins every mutating .tsx to use-online; PR-Agent r1 fixed r2 dispositioned; 15/15 checks; deploy exit 0 + release-verify ALL GREEN + served chunks byte-verified). **KC-31 + KC-32 CLOSED** (served-chunk evidence; run-#285 items P2-424a + P2-483 → DONE). Both staging worktrees' index-skew cleaned (the P2-424a/P2-483 'reversals' were stale index blobs, not real work). **Promote PR #388 re-pinned `f59f16f2` (248 ahead, ZERO migrations — repo 68 = prod 68; now 250 after the run's docs commits).** Owner asks unchanged: ASK-9 lawyer SEND overdue, required-check wiring, B4 phone test, B6 legal review, NEW-12 storage posture.

**Run #285 (15:15Z):** 2 items BUILT — PR #410 squash `ba3d8e32` MERGED (P2-424a: admin bearer JWT now rides ONLY /admin|/auth|/partner paths — Strix MEDIUM hardening; 7 PR-Agent rounds triaged) + PR #411 squash `943b89f2` MERGED (P2-483: chat-photo tap-to-zoom full-screen lightbox, full a11y) — BOTH DEPLOYED via deploy-staging.sh exit 0 on `943b89f2`; release-verify Mode A ALL GREEN. Stale worker-request ledger sweep: 3 DECISIONS rows closed premise-verified-BUILT (keep-warm createRequire, atomic prod backup, email fail-loud guard). KC-30 CLOSED (uploads ladder fire green 04:47Z); KC-32 opened (24h re-probe of #410/#411). Promote PR #388 RE-PINNED to `943b89f2` (247 ahead of main after this run's merges — ZERO migrations: repo 68 = prod 68).

## The sitting list (from readiness/owner-manual/v4-sitting-sheet.md — one sitting clears these)
| ID | What's needed | Close line | Deadline |
|----|--------------|------------|----------|
| ASK-9 | **Lawyer package SEND — package re-QC'd 2026-12-18, ready.** Fill the 4 fields at the top of `readiness/owner-manual/lawyer-email-draft.md`, attach `koralink-lawyer-package-2026-12-18.zip` (NOT the 12-10 ZIP — stale) | Send the email from a mailbox that works (not hello@koralink.sa) | OVERDUE — loudest |
| Domain | `koralink.sa` is **not registered** (NXDOMAIN 2026-12-18) — every legal text names hello@koralink.sa | register domain + mailbox, or pick another address (one-line swap) | before public launch |
| Beta fee | Prod `platform_margin_sar` has no row → code default **SAR 5** per joiner; with top-up OFF and 0-balance wallets a "free" beta join cannot be paid | first admin sets platform margin = 0 in admin Settings (audited) | before the first invite |
| Prod uploads timer | Nightly prod uploads offsite timer is **prepared, not installed** (claude-hermes guard asks before writing systemd units) — `docs/ops/prod-uploads-storage.md` §2a | "install the prod uploads timer" in an approved session | before the first venue |
| Required-check wiring | Make CI `gate` a REQUIRED check on staging (branch protection) | gh api or Settings→Branches→Protect staging→require 'gate' | before v4 promote |
| D-20261207-04 | Refund rail policy (card-reversal vs store-credit-only; P2-447) | one chat line | pre-launch |
| P2-475 | VAT/tax line stance on receipts (lawyer Q10/Q6 pair) | one chat line after lawyer | post-lawyer |
| P2-476 | Venue-image moderation policy (owner-shaped content policy) | one chat line | pre-open-onboarding |
| NEW-10 | Age-key escrow + backup repo go (F9 offsite is LIVE, push-gated) | create repo / hand escrow | pre-launch (backups push-gated) |
| D-20261203-14 | First real admin account — **default recorded 2026-12-18: a NEW address the owner signs up with** (prod has 0 admins) | owner signs up with that address, then it is promoted to admin | pre-launch |
| D-20261129-06 | Retire old Render/Vercel/Neon stack go/no-go | one chat line | post-promote |
| Sibling fork | `feat/observability-launch-visibility` is a stale duplicate (content merged via #384/#385; its tip reverts 2 shipped fixes) — abandon it; PR #399 is the live consent-banner lane | "abandon the fork" → factory closes it next run | any time |
| Promote | PR #388 merge (ZERO migrations, pin `d43b661b` re-pinned 2026-12-24 run #292, 269 ahead) — also carries the DRAFT free-beta terms clause to prod (prod copy lacks it today) | "go" → owner merges; Coolify deploys follow per runbook | the v4 sitting |
| P2-511 | Complete-profile funnel has no explicit "skip" exit (only the hidden avatar→personal-info route). Owner decides the funnel policy. | (a) add a "Skip for now" text button → play feed, or (b) keep completion strict | next onboarding touch |

## Resolved 2026-12-18 — owner-delegated session (authorization: D-20261218-03)
| Card | Outcome | Evidence |
|---|---|---|
| D-20261203-01 prod Redis | **DONE — premise stale** (release session added it 2026-12-16) | prod API env REDIS_HOST/PORT/PASSWORD set; Valkey 9 container healthy, coolify net only, no host port; Valkey `CLIENT LIST` shows the API IP 10.0.2.26 connected; health 200 |
| D-20261203-12 rotate Coolify token | **DONE — premise stale** (rotated 2026-12-16 16:18Z) | coolify-db `personal_access_tokens` has ONE row `koralink-deploy-2026-12` (created 12-16, expires 2027-12-16) — the 12-02 token no longer exists; the only reference (`~/.hermes/profiles/koralink/.deploy-tokens`) answers `GET /api/v1/servers` 200; other files only name the variable |
| D-20261207-03 / NEW-12 prod venue-photo storage + backup | **DONE (timer install pending)** — prod storage already live since v4 (Coolify SeaweedFS, buckets `koralink-venues`/`koralink-avatars`, empty; avatars OFF by flag); prod offsite backup built (PR #402), first verified push `koralink-uploads-prod-20261218-050651`, independent restore test OK | `docs/ops/prod-uploads-storage.md`; run report |
| D-20261204-04 beta payment posture | **Free invite beta CONFIRMED server-side**; two gaps recorded (fee default SAR 5 → set 0; DRAFT beta clause only on staging until promote) | prod `WALLET_TOPUP_ENABLED=false` → `/wallet/topup/config` enabled=false → sheet shows "temporarily unavailable"; no Moyasar keys on prod API |
| D-20261203-14 first prod admin | **Documented** — default = new address the owner signs up with; no action | prod: 0 admins |
| D-20261113-11 / -14 Moyasar webhook + Turnstile | **Recorded, flag-off** | `WALLET_WEBHOOK_ENABLED` unset on prod AND staging (off); no Moyasar secret on prod; Turnstile ON both (prod real keys, staging test keys); no secret copied anywhere |
| D-20261117-05 lawyer package | **Final QC done, NOT sent** — package was stale vs app + prod; fixed in PR #403; new ZIP `koralink-lawyer-package-2026-12-18.zip`; email draft lists the 4 fields up top | PR #403; `lawyer-docs-truth.test.ts` 14/14 |

## Closed since last refresh
- B9 prod Redis — CONFIRMED closed (run #279 via refreshed plan §0a; re-verified 2026-12-18)
- B4 push keys — CONFIRMED closed (same)
- D-20261206-03 prestate lock-liveness — executed + validated run #279
- NEW-12 storage posture — CLOSED 2026-12-18 (see table above)
