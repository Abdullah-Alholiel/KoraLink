# Gates 1–3 — Program Design (run #272, P2-471)

## Problem (Gate 1)
One bad component in any admin dashboard page blanks the entire console to the
global fallback. The operator sees a generic full-screen error with no route
context and no in-place recovery.

**User story:** as a KoraLink operator, when a dashboard page crashes, I see a
styled in-place error panel for THAT route with a Try-again control, and the
rest of my session (nav, other pages) is unaffected.

**Scope:** IN — apps/admin/src/app/(dashboard)/error.tsx + console i18n keys.
OUT — global-error.tsx changes, per-page fetch-error handling (already exists),
PWA boundaries, Sentry client wiring (add only if already present in admin).

**Success criteria:** route boundary catches render errors in all (dashboard)
pages; reset re-renders; copy localized EN+AR; tsc 0; build green.

## Architecture (Gate 2)
Files changed: apps/admin/src/app/(dashboard)/error.tsx (NEW, 'use client'),
admin i18n locale file(s) (+2–3 keys EN+AR if the console's mechanism needs
explicit keys). Data flow: Next AppRouter renders error.tsx inside the
(dashboard) layout on uncaught render error; reset() re-attempts the route
segment. No API, DB, or schema change.

## Contracts (Gate 3)
- Component props: `{ error: Error & { digest?: string }, reset: () => void }`
  (Next 15 AppRouter contract), 'use client' first line.
- i18n keys (exact): adminErrors.title / adminErrors.body / adminErrors.retry —
  EN: "Something went wrong" / "This page failed to load. Your work elsewhere is
  safe." / "Try again" — AR: "حدث خطأ ما" / "تعذّر تحميل هذه الصفحة. عملك في
  الأقسام الأخرى آمن." / "أعد المحاولة". Follow the console's ACTUAL i18n
  mechanism (inspect first; adapt key naming to its convention).
- Visual contract: reuse the console's existing load-error styling (the
  decisionError/LoadError render blocks in broadcasts/venues pages or their
  shared component) — same classes/tone, not a new design.
- Contract checklist: [x] mutation-return rule N/A (no API change); [x] no
  adapter change; [x] i18n both locales; [x] no field can be silently undefined
  (digest optional-rendered only when present).
