# OWNER-QUEUE — Abdullah's one-stop action list (refreshed 2026-12-18 owner-delegated session, after run #280)

## Snapshot (2026-12-21 ~18:0xZ, factory run #287)
- **Factory run #284:** P2-490 BUILT (PR #408 `7abe0abc` — global-error crash screen follows the user's locale + digest/what-next; PR-Agent r1-r3 triaged) · P2-501 BUILT (PR #409 `6ad8fd29` — deploy-sync refuses dirty/untracked sources, drill-proven; rollback is-active proof; marker-pre-swap both twins). **Full post-merge deploy on `6ad8fd29` exit 0 through the release-dir path — the sync loop ran the NEW P2-501 guards; release-verify Mode A ALL GREEN; API in release `20261220T023058Z-6ad8fd298250`.** KC-29 CLOSED (5-point evidence); KC-30 stays for tonight's 04:47Z fire; KC-31 opened (P2-490 24h re-probe, due 12-21). **Supply-chain rows P2-421/422/425/426/427 CLOSED as already-built run #246 (PR #326) — stale-TODO cells flipped.** Promote PR #388 re-pinned `6ad8fd29` (244 ahead, ZERO migrations).
- Owner reviews all 12-22/23 items per D-20261218-03 (unchanged). Sibling branch feat/observability-launch-visibility = stale duplicate, recommend delete after 12-22 review.
- Owner away; delegated session 2026-12-18 answered the waiting cards with the recommended defaults (D-20261218-03 in DECISIONS.md). Owner reviews 2026-12-22/23.
- Prod: `release/v4` `f04392b3` — API health 200, PWA 200, admin 200 (→ /dashboard login) · Redis (Valkey) connected · top-up OFF · Turnstile ON (real keys)
- Staging: API/PWA 200, admin 307→login · Turnstile ON (Cloudflare test keys) · top-up ON (sandbox) · **API serving from `~/koralink-deploy/api/releases/20261220T023058Z-6ad8fd298250` (cwd-verified run #284)**
- Promote gap: **252 ahead of main** · pending migrations: ZERO (repo 68 = prod 68)

- **Factory run #287 (15:15Z 12-21):** P2-500 remaining leg BUILT+MERGED+DEPLOYED (PR #413 squash `86665e8e` — truthful [FAIL] restart line on ALL THREE publish scripts + deploy tracked-drift guard exit 7/8, 11 PR-Agent rounds all triaged, r11 clean; drill-proven live). **Deploy on 86665e8e exit 0 (the new guard ran natively) + release-verify Mode A ALL GREEN.** KC-33 evidence banked; KC-34 opened (due 12-22). Promote PR #388 pin now 4 behind (f59f16f2 vs 86665e8e/252) — re-pin rides the next promote refresh. Owner asks unchanged.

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
| Promote | PR #388 merge (ZERO migrations) — also carries the DRAFT free-beta terms clause to prod (prod copy lacks it today) | "go" → owner merges; Coolify deploys follow per runbook | the v4 sitting |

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
