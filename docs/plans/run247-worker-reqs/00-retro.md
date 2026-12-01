# Run #247 — Step-0 worker requests D-20261201-01 / D-20261201-02

## Gate 0 — Retro (2026-12-01)

**Review window (Phase 2):** PR #325 `30daff4b` (lawyer package, docs) + PR #326 `8cae13ed`
(supply-chain deps bundle). Reviewer A: 0 CRITICAL / 0 IMPORTANT (overrides identical across all
4 package.json, drizzle-kit untouched at 0.30.x, standing bug-class sweep clean, hex check clean,
1 MINOR = postcss override written in two semantically-identical styles). Reviewer B: all run-#246
claims VERIFIED (lawyer package 10 files / 8 questions Q1–Q3 critical-path; installed tree multer
2.5.0 / body-parser 1.20.9 nested / qs 6.17.1 / lodash 4.18.1 / drizzle-orm 0.45.4; nested
next/postcss ABSENT; health ok). New findings: P1 dispute-upload limit not surfaced pre-pick
(boarded P2-431); P2 wallet 'Withdrawal' ledger label unreachable (notes row); P2 lawyer Q2 +
processors placeholders (already owner-queued via lawyer booking).

**Hex lane:** DRIFT api_exc_total 355→369 (+14) ATTRIBUTED = run #244 P1-78 dispute-evidence
(matches.service +6 / media.service +8 / media.controller +4 — party-scoping 404s, validation
400s, row-lock 409s; DECISIONS.md 2026-11-30 entry). Same ALLOWED class as P2-271 precedent.
Baseline folded to 369 with ledger note → audit now clean 11/11.

**Area to touch (this cycle):** support-contact constant + legal message files; db-offsite-push.sh
prereq block; UI-standards skill wording. Recent commits in these areas: 22b4f469 (contact page
introduced the local SUPPORT_EMAIL constant, run #233), 2bcd825a-era PR #321 (offsite push
binary-safety + recovery). Tech debt observed: the address is duplicated 14× (7 file sites ×
EN/AR) — exactly what the worker flagged; fix ratio healthy (no fix-churn in window).

**F-items:** none buildable — all remaining production-plan items owner-gated (plan §2: F7-rest
awaits O1 A2–A5 session, F8 awaits A4/O0, F10 awaits A6). Step-0 worker requests outrank polish.

## Gates 1–3 (compact — single doc, 01-program-design.md)
