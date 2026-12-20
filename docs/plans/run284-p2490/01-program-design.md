# Run #284 — P2-490 global-error locale-aware crash screen

## Gate 0 — Retro (area audit)

Baseline: origin/staging tip `99e72158` (run #283 docs). Global-error file reviewed
by Reviewer A run #284 (fresh read on this tip): P2-490 confirmed (Arabic-only copy
+ `lang="ar" dir="rtl"` for all locales) plus 4 adjacent defects (h2-no-h1 hierarchy,
reset without `type="button"`/pending affordance, digest captured-but-never-shown,
no `role="alert"`). Layer sweep otherwise clean (hydration/console/z-index/dead-UI/
i18n all conformant). Admin twin (`apps/admin/src/app/global-error.tsx`) is
English-only — admin is a single-locale console; out of scope for this PWA row.

Historic: the app's known hydration traps don't apply to this file (it renders only
after a root error; SSR never painted it). The `global-not-found.ts` route was a
potential second touch-point; deferred (see program-design).

## Gate 1 — Product spec

**Problem:** an English-locale user who hits a ROOT-level crash (error thrown outside
the [locale] layout, where next-intl lives) gets a fully Arabic crash screen with
`lang="ar" dir="rtl"`. Violates the owner's error-message standard (what happened +
why + what next, localized EN+AR) at the worst possible moment — the crash screen.

**User stories:**
- P0: as an /en user, when the app crashes at root level, I see EN copy, LTR, and a
  working retry.
- P1: as a user reporting a crash, I can give support the digest shown on screen so
  the Sentry event can be found.
- P2: as a screen reader user, the crash screen is announced (role=alert) and the
  retry is a real button (type=button, aria-busy).

**Success criteria:** crash copy + lang/dir follow the crash-time locale for BOTH
locales; digest shown; specs pin every surface (locale detection order, parity,
digest round-trip, a11y); turbo build + vitest green; parity count unchanged
(+4 keys ×2 locales).

**Out of scope:** global-not-found.ts (separate residual row P2-502), admin twin
(single-locale), route-level error.tsx files (already localized, Reviewer B run #284).

## Gate 2 — Architecture

Single file change + new lib helper + tests + 4 i18n keys. No API, no schema, no
adapter changes. Data flow: crash → global-error renders (client-only) → helper
reads URL-path → NEXT_LOCALE cookie → localStorage mirror → default 'ar' → copy +
lang/dir resolved statically at render → retry with pending affordance → digest
displayed in a code element (no interaction → no clipboard write).

## Gate 3 — Program design (contract)

**Locale detection order (pinned by spec):**
1. `window.location.pathname` startsWith `/en` → 'en'; startsWith `/ar` → 'ar';
2. else `readPersistedLocale()` (NEXT_LOCALE cookie → localStorage → 'ar' default)
   — imported from `lib/locale-routing` (no duplicated regex).

**i18n keys (messages en.json + ar.json, `errors` namespace):**
- `errors.crashTitle`: EN "Something went wrong" / AR "حدث خطأ ما"
- `errors.crashBody`: EN "An unexpected error occurred. Our team has been notified."
  / AR "حدث خطأ غير متوقع، وقد تم إبلاغ فريقنا."
- `errors.crashWhatNext`: EN "Copy or screenshot this code and send it to
  {email} so we can find your report." / AR "انسخ هذه الرموز أو التقط صورة لها
  وأرسلها إلى {email} حتى نتمكن من الوصول إلى تقريرك."
- `errors.crashRetry`: EN "Try again" / AR "حاول مجدداً"

**Component contract (typed):**
```ts
type CrashCopy = { heading: string; body: string; whatNext: string; retry: string;
                   lang: 'ar' | 'en'; dir: 'rtl' | 'ltr'; email: SUPPORT_EMAIL };
resolveCrashCopy(): CrashCopy  // pure, crash-time-safe, no throws
```
- Render: `<html lang={copy.lang} dir={copy.dir}>`; `<h1>` (hierarchy fix);
  `role="alert"` on the wrapper div; `type="button"` + `aria-busy` on retry.
- Digest: shown when present: `{digest}` in `<code>`; sentence omitted when digest
  undefined (truthful copy — never an empty placeholder).
- Strings: static `Record<AppLocale, …>` map (NOT `t()` — no next-intl in this
  boundary; i18n keys land in messages for parity governance only — the parity
  walk already pins +4/+4).

**Contract checklist:**
- [x] No API mutation touched — mutation-return rule N/A.
- [x] Frontend types accept the shapes produced — single pure helper, unit-pinned.
- [x] No adapter needed — no API shape consumed.
- [x] No field silently undefined — digest branch truthy-guarded.
- [x] i18n keys exist in BOTH locales (+4 keys ×2, parity walk green).

## Gate 4 — Slices

1. Slice 1: helper + component rewrite + specs (locale order, parity, digest,
   a11y) — one commit, full gates.
2. Slice 2: i18n keys en+ar with parity walk — same commit (keys are inert data
   pinned by the parity spec).
3. Post-merge: lane → PR → CI → squash → deploy → live probe.
