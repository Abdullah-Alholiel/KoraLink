# OWNER-QUEUE — Abdullah's one-stop action list (refreshed 2026-12-18 owner-delegated session, after run #280)

## Snapshot (2026-12-19 ~16:1xZ, factory run #283)
- **Factory run #283:** P2-498 BUILT — PR #407 `62b8e6fa` (uploads-offsite push ladder: skip/recovery + stale-set prune + dead-helper removal; all 4 ladder branches LIVE-drilled on the real GitHub API; drill artifacts cleaned). KC-23 + KC-26 CLOSED with today's evidence (06:37Z reaper deleted the 1 orphan, buckets chat_prefix=0; 04:47Z uploads fire OK on the month-dir shape). **KC-30 opened: tonight's 04:47Z nightly is the first REAL fire on the ladder script — expect the fresh-PUT path (ladder branches engage only on same-base re-runs).** P2-499 scope corrected 8→12 pages; P2-500 scope extended (rollback is-active proof + loud sync warn).
- Owner reviews all 12-22/23 items per D-20261218-03 (unchanged). Sibling branch feat/observability-launch-visibility = stale duplicate, recommend delete after 12-22 review.
- **Owner away; delegated session 2026-12-18 answered the waiting cards with the recommended defaults** (D-20261218-03 in DECISIONS.md). Owner reviews 2026-12-22/23. Report: `kanban/RUNS/2026-12-18T0455Z-owner-delegated.md`.
- Merged this session (staging): **#402** `634c63af` (prod uploads offsite backup, tier B) · **#403** `c371be0c` (lawyer package final QC, tier C). **Factory run #281 merged:** #405 `8f98057b` (P2-470+P2-495, tier C) · **#399 `36031e51` (consent-banner — was awaiting merge; merged + deployed by the factory per the run directive; owner still reviews 12-22/23)**. **Run #282 merged:** #406 `ea7802ba` (P2-497 deploy publishing + scripts sync, tier C) + hotfixes. Open PRs: #388 (promote DRAFT, OWNER MERGE ONLY — re-pin due at merge-prep: staging 239 ahead at the docs tip; #407 rides after its merge), #407 (P2-498, CI at report time).
- Prod: `release/v4` `f04392b3` — API health 200, PWA 200, admin 200 (→ /dashboard login) · 4 players, 0 admins, 0 venues · Redis (Valkey) connected · top-up OFF · Turnstile ON (real keys)
- Staging: API/PWA 200, admin 307→login · Turnstile ON (Cloudflare test keys) · top-up ON (sandbox) · **API serving from `~/koralink-deploy/api/releases/` (P2-497 path, release 20261219T030236Z-ad7b23afd33a, cwd-verified run #283)**
- Promote gap: 239 ahead of main · pending migrations: ZERO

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
