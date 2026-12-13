# Run #271 — Gate 0 Retro (DB & Infra lane, 271%4=3)

**Date:** 2026-12-13 15:1xZ · **Mode:** full · **Reviewer:** glm-5.3-flash (zai, probe 200, smoke-tested)

## Dispositions executed before any build pick
- **KC-17 CLOSED ok** — both offsite timer legs (db 04:00:00Z, uploads 04:47:01Z) ran the MERGED sharded
  scripts: SHARDED lines, reassembly proofs, db RESTORE OK 32 tables, uploads canary sha_match, both
  last-success marks advanced (04:00:05Z / 04:47:07Z), zero FAIL lines.
- **KC-19 CLOSED ok** — 24h re-probe of PR #376: served admin chunks carry nested `dashboard2` EN+AR +
  both empty-state strings; served partner chunk carries `role:"img"`; disk build (02:00:15Z) predates
  service start (02:00:35Z); :3002 root 307. Reviewer B independently confirmed nested position +
  968/968 leaf parity + zero dotted top-level keys.
- Worker-request scan (D-20261128-03): **2 NEW unbuilt rows dated today** — D-20261213-01 (pin script)
  + D-20261213-02 (0-SAR booking proof). Run #270's "no unbuilt requests" line predated them.
  D-20261213-02's terms-line sub-request is PREMISE-STALE (termsRefundBody3 EN+AR + lawyer package
  terms.en.md:54 / terms.ar.md:54 already say "refunded to their wallets").
- Strix: not due (13th; due 1st–3rd).
- Error triage: zero err-level journal entries in 5h across api/pwa/admin.
- Hex lane: clean 10/10 (parent + Reviewer A agree).

## Reviewer findings (claims≠facts treatment applied)
- Reviewer A: 0 CRITICAL / 0 IMPORTANT / 6 MINOR. Actionable + parent-VERIFIED REAL:
  uploads-offsite-push.sh:391 derives the remote month dir from the RUN date while
  db-offsite-push.sh:224 derives it from the artifact stamp (comment at :243 declares the
  month-boundary-retry rule). → **P2-470**.
  Note-only: prune-loop whitespace parse (harmless for generated names), release-verify `set -uo`
  without -e (deliberate), 0064 ledger CASCADE tension (activities never deleted in app code),
  0063/schema.ts consistency VERIFIED-clean, sw.js precache size (revisioned, no drift).
- Reviewer B: run-#270 claims ALL CONFIRMED. Gaps: **admin has NO route-level error.tsx** (only
  global-error.tsx + not-found.tsx — parent-verified via find) → **P2-471**; stale spec comment on
  p2469 test (INVALID_KEY rationale now historical); sw.js precache diet (P3 polish).
  Verified-positive: i18n parity exact both apps (1400/1400 PWA, 968/968 admin), NetworkOnly on
  money/auth routes, offline banner, web-push, Moyasar+webhook, socket redis adapter.

## Recent-commit audit (fix:feat ratio healthy)
2c320d5f docs · 8bacf8f1 fix(admin) · 959bc036 docs · 486fd730 docs · ec8c9818 fix(admin) — 2 fix /
0 feat in window, no reactive loop.

## Build slate this run
1. D-20261213-01: scripts/print-v4-pin.sh (one-source pin line) + stale-surface refresh
   (sheet, plan §5, OWNER-QUEUE, PR #341 body). RESULT.md "17 blocked" sub-item already correct
   (17 unique cards on the live board, table lists 17) — premise-stale, recorded not rebuilt.
2. D-20261213-02: 0-SAR booking E2E proof on staging (EN+AR, rehearsal file + screenshots);
   blocks fixed only if <1-run sized; terms line = premise-stale (evidence above).
