# Run #301 — Cycle Status (P2-523 admin error-boundary copy)

| Gate | Name | Status | Approved | Artifact |
|------|------|--------|----------|----------|
| 0 | Retrospective | ✅ DONE (autonomous) | — | run #300 claims verified; reviewers A/B clean (0C/0I); API lane hex clean; B11 premise-stale closed |
| 1 | Product Spec | ✅ DONE (autonomous) | — | below |
| 2 | Architecture | ✅ DONE (autonomous) | — | below |
| 3 | Program Design | ✅ DONE (autonomous) | — | below |
| 4 | Vertical Slices | ✅ DONE | — | lane/run301-pr528 → PR #528 |

## Gate 0 — Retro
- Run #300 verification: all claims independently confirmed (Reviewer B: PR #427 `f2b2736d` ancestor; release dirs ×3; served play chunk announce wiring; /en+/ar 200; parity 1434=1434; journal err clean ×3). KC-46 closed.
- Sentry 24h: only the two documented wallet-intent warning classes fresh (12-28) — P2-493 noise-by-design; zero new signatures.
- B11 (legal pages behind login): premise-stale — card t_8040555a already done 12-17 (PR #392 `e666e986`); prod `app.145.241.109.213.sslip.io` serves /en/terms 200 (116KB full content) + /ar/terms + /privacy signed-out on release/v4 `f04392b3`. Plan §0a row needs the close-out, no build.
- Reviewers A+B: 0 CRITICAL / 0 IMPORTANT across the API lane. Reviewer A MINORs = verified-acceptable (no updated_at columns on the touched tables).

## Gates 1-3 — P2-523 (compact)

**Problem:** the (dashboard) route error boundary renders raw `error.message (digest)` inside a localized `role=alert` — unlocalized, potentially user-hostile English text in an Arabic-first console; violates the error-copy standard (what happened + why + what next).

**User story:** as an admin/partner using the console in Arabic, a crashed page shows a fully localized error card; the opaque error string is not shown to me — only a short technical reference code I can quote to support.

**Scope:** IN — error.tsx copy restructure + `common.pageErrorRef` EN+AR + test updates. OUT — global-error.tsx (root shell), LoadError.tsx (data-fetch surface, separate class), any logging change (Sentry capture unchanged).

**Contract (Gate 3):**
- Render: `common.pageErrorTitle` (unchanged) → when `error.digest` exists: localized `common.pageErrorRef` = EN `"Technical reference: {digest}"` / AR `"المرجع التقني: {digest}"`, rendered `dir="ltr"` (digest is opaque ASCII) → `common.pageErrorHint` (unchanged) → retry button (unchanged).
- `error.message` NEVER reaches the DOM; full message remains available to engineers via the unchanged Sentry `captureException(error, …)`.
- i18n: +1 key per locale (`common.pageErrorRef`), ICU `{digest}` placeholder; parity preserved.
- No-digest errors: reference line absent (no fabricated code).

**Test contract:** existing 4 pins updated + 1 new: digest case renders localized ref (not raw message), dir=ltr kept; no-digest case renders no reference line; raw `error.message` absent from the document in both.
