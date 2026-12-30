# Run #292 — Gates 1-3 compact: P2-509 + P2-510 (one program design, two vertical slices)

## Problem
1. **P2-509** — the wallet Export sheet renders two BARE native `<input type="date">`
   fields (wallet/page.tsx:528, :539). Every other date field in the app uses the
   DateTimeOverlayInput overlay pattern (styled card + locale-aware display row +
   invisible-but-full-size native input). On iOS Safari with an Arabic locale, the bare
   inputs render an English-formatted Gregorian picker UI inside an Arabic money
   surface; desktop shows an unstyled field with no value hint.
2. **P2-510** — my-games stats card: `!statsError && stats ? <StatsCard> : null`
   (my-games/page.tsx:157-173) — on stats fetch failure the card silently vanishes while
   the matches list in the same page uses ErrorState with retry. 5-UX-state violation.

## User story
As an Arabic-first player, on the wallet Export sheet I see localized, branded date
fields that match the rest of the app (P2-509); on My Games I never lose the stats
section silently — I get the same error card + retry as the matches list (P2-510).

## Scope
IN: DateTimeOverlayInput gains an optional `max` prop (additive; export-to needs it);
wallet export sheet swaps both bare inputs for the overlay pattern with a locale-aware
display (formatShortDate via resolveDateLocale — the format.ts helpers force Gregorian
for Arabic); my-games stats branch renders ErrorState (localized via the existing
errorKey(classifyError(error)) idiom used 8 lines above for the list) with retry wired
to the stats query's refetch.
OUT: getDateGroup future-date semantics (dispositioned); complete-profile skip surface
(P3, owner-shape); wallet balance-note salience (dispositioned).

## Architecture delta
- `src/components/host/DateTimeOverlayInput.tsx` — +optional `max?: string` prop
  (mirrors existing `min`); component lives in components/host but is a generic ui
  primitive by contract; NO move in this slice (import from a second surface is
  allowed; a relocate would churn imports/tests without user value).
- `src/app/[locale]/(main)/wallet/page.tsx` — replace the two bare inputs with
  DateTimeOverlayInput; display row = calendar icon + formatted value or placeholder.
  NEW i18n keys `wallet.exportFromDate` / `wallet.exportToDate` (labels already exist
  as exportFrom/exportTo — reuse those for `label`; placeholder = `wallet.exportPickDate`
  NEW, EN+AR).
- `src/app/[locale]/(main)/my-games/page.tsx` — stats ternary `: null` →
  `: <ErrorState … onRetry={() => statsRefetch()}>`; pull `refetch` from useUserStats.

## Exact contracts (Gate 3)
- DateTimeOverlayInput: `max?: string` → rendered as `max={max}` on the native input,
  never forwarded elsewhere. Display stays caller-owned (ReactNode).
- Wallet: `label={t('wallet.exportFrom')}` / `label={t('wallet.exportTo')}`;
  display value = `formatShortDate(riyadhDateFromYMD(value), locale)` when value, else
  placeholder `t('wallet.exportPickDate')`; onChange/setters/min-max logic unchanged.
- my-games: `const { data: stats, isLoading: statsLoading, error: statsError, refetch: statsRefetch } = useUserStats();`
  ErrorState `title={t(errorKey(classifyError(statsError)))} retryLabel={t('common.retry')}`.
- i18n: +1 key `wallet.exportPickDate` EN+AR (parity 1423=1423 after). No other keys.

## Success criteria
- No bare `<input type="date">` outside DateTimeOverlayInput in src (grep = only
  MatchDetailsForm + wallet via the component).
- Stats card shows localized error + retry on stats failure; loading skeleton unchanged;
  success render byte-identical.
- turbo build 3/3, pwa vitest green, tsc 0, i18n parity enforced by existing suites.

## Risks
- Overlay input inside a 2-col grid: MatchDetailsForm precedent uses `flex-1` — the
  card accepts className, grid cell works the same (both are flex/grid children).
- `showPicker()` throws without activation — already guarded inside the component.
