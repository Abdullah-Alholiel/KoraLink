# Run #290 / P2-436 — Gate 0 Retrospective (compact)

**Area touched:** `apps/admin` lib boundary (hex lane metric `admin_raw_fetch`).

**History:** P2-436 opened run #250 (Reviewer A MINOR + hex metric 0→1) against `use-turnstile-enabled.ts`;
the site RELOCATED in run #251 (PR #343 deleted that file; the raw `/health` fetch moved to
`use-health-signals.ts:93`) and was re-verified deliberate (no auth header, no 401 self-heal, no Sentry).
The row stayed TODO (P3, "next admin console touch") since — this run is that touch.

**Tech-debt audit of the exact area (this run):**
- `grep -rn "fetch(" apps/admin/src` pre-change: exactly ONE raw fetch outside `lib/api.ts`
  (`use-health-signals.ts:93`) + the deliberate raw `serverLogout` inside `lib/api.ts` itself. Boundary
  debt = 1 site, well-understood, zero scope creep.
- Hex audit pre-change: ALL 10 metrics flat vs baseline (`admin_raw_fetch` 1). Drift = none; this item
  IMPROVES a tracked metric instead of just holding the line.
- Recent `apps/admin` commits (86665e8e, 0f7e9807, ba3d8e32, 6ad8fd29, 678099da): release-guard +
  offline-guard hardening — no overlapping in-flight work (tree was CLEAN at the Phase 3.5 step-0 check).
- fix:feat ratio in the touched area: 5 recent commits, all fix/guard class — consistent with the
  pre-launch posture; no reactive loop detected.

**Admin state check (step-0, 2026-12-23 01:2xZ):** `git status --short apps/admin apps/api/src/modules/partner`
= clean; `koralink-admin.service` active; last admin commits list verified. No ADMIN HOLD.

**Decision:** build P2-436 as a pure refactor with behavior-preserving contract (4 documented
properties), tests-first tripwire re-pin, zero backend/PWA surface. Lane = zeroshot (Claude Opus 5.5).
