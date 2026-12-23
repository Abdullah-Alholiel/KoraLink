# Run #290 / P2-436 — Program Design (Gates 1–3, compact)

## Problem (Gate 1)
`apps/admin` has a hexagonal boundary rule: every network call goes through `src/lib/api.ts`. Since
run #250 the console carried ONE sanctioned violation (the login health probe), tracked as P2-436.
The probe's three deliberate properties (no auth header / no 401 self-heal / no Sentry) made a naive
`api()` swap WRONG — the fix needed a dedicated documented helper, not a wrapper reuse.

**User story:** as a maintainer, I read `apps/admin/src` and see every fetch inside the api client
module, with the health probe's exceptions documented in ONE place.

**Success criteria:**
1. Raw `fetch(` grep in `apps/admin/src` hits ONLY `src/lib/api.ts`.
2. Hex metric `admin_raw_fetch` 1→0 (baseline fold this run).
3. Hook contract byte-stable: same `HealthSignals` shape, same timeout, same supersession/catch paths.
4. Existing `use-health-signals.test.tsx` passes UNCHANGED (global-fetch stub compatibility).
5. All gates green: turbo 3/3, admin vitest, admin tsc.

**Out of scope:** PWA hook (its raw fetch is the documented exception CLASS owner), serverLogout
(already inside api.ts), any CSP/env/i18n surface.

## Architecture (Gate 2)
- `api.ts` += `fetchHealthSignals(signal?)` — unauthenticated GET /health, call-time env base
  resolution, `null` on non-2xx, network errors rethrow. Docblock carries the 4 bypass properties.
- `use-health-signals.ts` -= inline fetch block; += `fetchHealthSignals(controller.signal)`; comment
  updated to point at the docblock. Everything else untouched.

**Files changed:** `apps/admin/src/lib/api.ts` (+37), `apps/admin/src/lib/use-health-signals.ts`
(net -11), `apps/admin/test/api-health-signals.test.ts` (NEW, 74), `apps/admin/test/p2424-bearer-allowlist.test.ts`
(tripwire re-pin, +22/-14).

## Contracts (Gate 3)
- TS: `fetchHealthSignals(signal?: AbortSignal): Promise<HealthSignalsBody | null>` where
  `HealthSignalsBody = { turnstile?: { enabled: boolean; siteKey: string | null }; sms?: { enabled?: boolean } }`.
- Hook consume contract: `null` → early-return (unknown-signal settle via existing path); throw →
  existing catch (timeout/abort/offline identical because the SAME AbortController signal is passed).
- i18n: NONE (no user-facing strings — admin login UI copy untouched).

## Contract verification checklist
- [x] No mutation endpoint involved (read-only refactor) — mutation contract N/A.
- [x] Frontend type (`HealthSignalsBody`) accepts exactly the JSON the API's /health returns
      (turnstile/sms shapes read from the API health controller; hook previously asserted the same).
- [x] Adapter surface unchanged — hook return type `HealthSignals` byte-identical.
- [x] No field silently undefined that the hook consumed before (`data?.turnstile ?? null` and the
      `typeof sms.enabled === 'boolean'` guards remain in the hook).
- [x] i18n keys: zero new user-facing strings (verified — no messages file touched).
