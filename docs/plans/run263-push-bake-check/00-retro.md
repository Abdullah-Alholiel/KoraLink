# Run #263 — D-20261209-01 push-key bake check (compact Gates 0–3)

## Gate 0 — Retrospective (context)

Rotation 263%4=3 → DB/Infra lane. Launch-first Step 0 (factory-loop v1.5.4): oldest unbuilt
WORKER request = **D-20261209-01** (DECISIONS.md:146, dirty-tree foreign edit — recorded by the
Life OS worker, not yet built). D-20261209-02 (plan/sitting-sheet refresh) is the next-oldest;
its life-os half was ALREADY done by the worker session (production-plan §5 refreshed 12-08,
go-no-go-sheet.md carries the sitting checklist) — only the repo side could remain, and the
worker-request doc's "PREPARED-CHANGES" anchor no longer exists (superseded by D-20261204-01's
owner-manual restructure; only a Dec-2 backup copy remains). Adaptation recorded below.

Also carried into this slice: **Reviewer A run #263 CONFIRMED finding** —
`scripts/release-verify.sh:88` parsed `%{header_json}` with `python3 -c … || true`: on any host
without python3 the probe silently degraded to ACAO="" and FALSE-PASSED the CORS check. Same
file, same review round → fixed in the same PR.

Phase 1.6 Sentry triage: KORALINK-API-20 (broadcasts COUNT `bd` alias 500, 1 event 12-08
01:23Z) = the exact bug PR #359 fixed same-run; fix verified present in source + dist → CLOSED,
no new row.

## Gate 1 — Product spec (compact)

- **Problem:** NEXT_PUBLIC_VAPID_PUBLIC_KEY is baked into the PWA client bundle at BUILD time
  (player-pwa/Dockerfile ARG). If the owner sets it as a runtime-only Coolify variable at the
  v4 push-key step (B4), v4 deploys with push silently off ("not-configured") and the phone
  test fails with no diagnostic. No repo doc says "Build Variable, not runtime"; no post-deploy
  check can catch it.
- **User story:** as the owner deploying v4 with push keys, I get a FAIL (not a silent no-push)
  if the key didn't bake, with the fix in the failure message.
- **Scope IN:** release-verify.sh §7 bake check (opt-in 5th arg), CORS false-pass fix,
  promote-flow.md + env-matrices.md doc rows, spec pins. **OUT:** prod key provisioning itself
  (owner), runtime changes of any kind, the staging keyless posture (unchanged).
- **Success criteria:** live-proven positive/negative/skip paths + jest pins green + turbo 3/3.

## Gate 2 — Architecture (compact)

Shell-script-only change: `scripts/release-verify.sh` gains optional arg 5
(VAPID_KEY_PREFIX). Check greps served `/_next/static/chunks/*.js` (shell list, cap 60 —
run-#263 live probe: the baked API URL sat at chunk #15 of 29, head -8 missed it) for the
literal prefix via `grep -qF`, falls back to sw.js body + its chunk refs. Absent = FAIL with
the Build-Variable guidance; arg omitted = SKIP line (staging stays keyless by design).
Design constraint: Next.js inlines NEXT_PUBLIC_* VALUES — the variable name never appears in
the bundle, hence prefix-grep not name-grep.

## Gate 3 — Program design (contract checklist)

- [x] Script contract: `release-verify.sh <API> <PWA> [ADMIN] [SHA] [VAPID_PREFIX]` — 5th arg
      optional; empty = skip (staging); provided-but-absent = FAIL exit 1.
- [x] Failure copy names the exact trap + fix ("set as a Coolify BUILD variable on the PWA
      app; player-pwa/Dockerfile bakes it at build").
- [x] CORS parse = pure grep/sed (`sed -n 's/.*"access-control-allow-origin":\["…"\].*/\1/p'`),
      no python3, no `|| true` swallow; pin forbids `^ACAO=$.*python3`.
- [x] Docs: promote-flow.md post-release block + env-matrices.md production-table row
      (Build-Variable rule) + staging-table pointer. i18n: none (no UI strings).
- [x] Pins: 8 new `it()` blocks in release-preflight.spec.ts (28/28 pass).
- [x] Behavioral proof (live, staging funnel): skip → ALL GREEN; prefix "tail2948f9" → ok with
      chunk path evidence; bogus prefix → FAIL + exit 1.

## Adaptation record (worker-request deviation, reversible-only honored)

D-20261209-01 said "PREPARED-CHANGES item 7" — that file no longer exists (superseded by the
D-20261204-01 owner-manual restructure). Adapted to the CURRENT anchors: owner-manual Task 4
already carries the BAD-branch copy ("keys or the rebuild are missing"), env-matrices.md +
promote-flow.md now carry the Build-Variable rule + check. substance preserved: doc + post-
deploy PRESENT/ABSENT grep + spec. The worker-request text asked for a "script or release-
verify step" — release-verify step chosen (no new script).
