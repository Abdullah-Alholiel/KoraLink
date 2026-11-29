# Run #243 — CSV export on the remaining admin list pages (Gate 0–3)

## Gate 0 — Retrospective (context audit)

- Board carry-over: CSV export batch deferred from runs #241/#242 (sized ~2h). Closes the P1
  mirror card `t_b463a01e` (admin CSV coverage) fully.
- Reviewers A+B (run #243, glm-5.3-flash, 92s/69s): zero CRITICAL, zero new IMPORTANT on the
  pattern; A confirms the 7-page pipeline is "a straight copy"; B confirms the gap set
  (venues, pitches, reviews, partner home, partner venues, partner pitches, partner matches).
- **Claims≠facts corrections made this run:**
  1. Reviewer B's "no player dispute filing screen" — REFUTED by code read
     (AppealSheet.tsx POSTs `POST /matches/:id/dispute`; `useDisputes.ts` hook + reports page
     exist). Not boarded.
  2. Reviewer B's "disputes page missing offline handling" — REFUTED: disputes offline-gating
     landed in PR #307 (P2-412) via the apiFetch choke-point.
  3. **Scope correction: partner home (`partner/page.tsx`) is a dashboard aggregate** (metrics +
     today's schedule + deposits), not a filtered paginated list — a full-set CSV export has no
     row-set to walk. DROPPED from this batch (documented decision); the 6 real list pages are
     the correct completion set. Full-set export semantics (same filters/sort, perPage=100 walk,
     10k cap) have no meaning on an aggregate dashboard.
- Migration/journal untouched; no schema change; zero `::uuid` risk (no SQL).
- Tech debt noted (not fixed, recorded): settlements.service.ts:256-281 serial per-settlement
  audit writes after generate (N+1, batchable later); admin z-ladder (80=drawer, 90=modal) could
  be named in koralink-ui-standards when the next overlay lands.

## Gate 1 — Product spec (compact)

- **Problem:** HQ/partner admins can export CSV from 7 list pages (transactions, settlements,
  users, matches, audit, disputes, reports) but not from venues, pitches, reviews, partner
  venues, partner pitches, partner matches. An admin analysing venue/pitch inventory or reviews
  must copy rows manually — inconsistent ops surface.
- **User story:** As an admin, on any admin list page, I can click "Export CSV" to download the
  FULL filtered set (same filters/sort as my current view) as a spreadsheet file.
- **In scope:** Export button + full-set export on venues, pitches, reviews (HQ) and partner
  venues, partner pitches, partner matches (partner portal). EN+AR i18n parity.
- **Out of scope (decided):** partner home dashboard export (aggregate, not a list — no row-set
  semantics); any new API endpoint (all endpoints exist); pagination changes.
- **Success criteria:** button renders per page with per-page localized label; click exports
  every filtered row; error/loading/empty states disable the button; ExportFeedbackNote shows
  success (row count) / failure; vitest census pins all 6 pages; EN+AR parity holds; turbo build
  green.

## Gate 2 — Architecture (compact)

- Pure frontend (apps/admin). Zero API/schema/migration changes.
- Reuses verbatim: `useExportFeedback` + `runFullExport` (envelope endpoints), `fetchAllForExport`
  (perPage=100 walk, 10k cap), `csv-export.ts` helpers (`csvDate`/`csvAmount`),
  `ExportFeedbackNote`, `common.exportCsv` aria-label, `trackEvent('admin_csv_export')`.
- Precedents: 3 envelope pages copy the transactions pattern (venues/pitches/reviews); partner
  matches = offset-walk variant; partner venues/pitches = bare-array pages copy the
  partner/earnings `runPrebuilt` precedent (whole-set endpoints, no server paging).
- i18n: 7 new per-page export-button labels (4 × `hq`, 1 × `reviews`, 2 × `partner.*`), EN+AR.
- Files changed: 6 pages + `src/lib/fetch-all-for-export.ts` (+offset support) + 2 message files.

## Gate 3 — Program design (contract, compact)

### New export primitives

```ts
// fetch-all-for-export.ts (additive)
export async function fetchAllForExportOffset<TPage, TRow>(opts: {
  url: string;            // carries limit/offset + all filters; limit is replaced per walk
  limitParam?: string;    // default 'limit'
  offsetParam?: string;   // default 'offset'
  signal?: AbortSignal;
}): Promise<FetchAllForExportResult<TRow>>
```
Walk: set limit=100, offset=0,100,200…; stop on cap / collected≥total / empty batch / short
page (short-page break is NOT used when an envelope total was seen — mirrors the page/offset
variant's concurrent-delete safety); same truncation semantics; shares MAX_ITERATIONS=200.

```ts
// use-export-feedback.tsx (additive)
exportFeedback.runFullExportOffset<TPage, TRow>({ url, rowKey, build })
  → Promise<number | null>   // identical envelope/notes/Sentry/trackEvent contract
```

### Per-page contracts (export columns = the page's table columns)

| Page | Endpoint (+existing filters) | rowKey | Columns (headers = existing i18n keys) |
|---|---|---|---|
| venues | `GET /admin/venues?page&perPage&search&status` | `venues` | name, address, city, owner_name, pitch_count, verification_status, is_approved→Yes/No, id |
| pitches | `GET /admin/pitches?page&perPage&search` | `pitches` | name, venue_name, venue_city, size, surface_type, environment, hourly_rate (csvAmount), is_active→Yes/No, id |
| reviews | `GET /admin/venue-reviews?page&perPage&venueId&hidden&rating&sortBy&dir` | `reviews` | venue_name, author_name, rating, comment, status (Active/Hidden via i18n), created_at (csvDate), id |
| partner venues | `GET /partner/venues` (array) | — | name, city, address, pitch_count, open/close hours (24=midnight), is_approved→Yes/No, id |
| partner pitches | `GET /partner/pitches` (array) | — | name, venue_name, size, surface_type, environment, hourly_rate, is_active→Yes/No, id |
| partner matches | `GET /partner/matches?scope&status&venueId&pitchId&sortBy&dir&limit&offset` | `matches` | title, pitch_name, venue_name, host_name, status, scheduled_at (csvDate), spots_filled, max_players, no_show_count, id |

- Every mutation-free read; no authz change (same admin/partner-guarded GETs as the tables;
  P2-417 export-can() design precedent stands).
- Booleans localize via new `hq.exportYes`/`hq.exportNo` (EN "Yes"/"No", AR "نعم"/"لا") —
  visible headers stay the existing per-page table keys, so EN+AR parity is preserved by
  construction.
- No field is silently undefined: every column cites a typed field; nullable fields carry
  `?? ''` / `?? '—'` fallbacks like the tables do.

### i18n additions (both files, flat counts equal)

`hq.exportVenues` / `hq.exportPitches` / `hq.exportReviews` · `reviews.exportCsvButton` ·
`partner.venues.exportCsvButton` · `partner.pitches.exportCsvButton` ·
`partner.matches.exportCsvButton` · `hq.exportYes` / `hq.exportNo`.

### Gate 3 contract-verification checklist

- [x] No mutation endpoint touched → mutation-return rule not applicable; no `.returning()` added.
- [x] Frontend types: every exported field exists on AdminVenue/AdminPitchRow/VenueReview/
  PartnerVenueRow/PartnerPitch/PartnerMatchRow (verified in src/lib/types.ts this run).
- [x] Adapters: none needed (export columns read the row types directly, like all 7 existing pages).
- [x] No field silently undefined (fallbacks mirror the table renderers).
- [x] i18n keys exist in BOTH en.json and ar.json (parity test pins it).
- [x] New backend tables/columns: none → no migration, no journal entry.
- [x] Observability: trackEvent on every success/failure path (existing pipeline), Sentry via
  useExportFeedback — nothing new to wire; AGENTS.md §4 satisfied by reuse.

## Status

| Gate | Name | Status |
|------|------|--------|
| 0 | Retrospective | ✅ (this doc) |
| 1 | Product spec | ✅ (compact, above) |
| 2 | Architecture | ✅ (compact, above) |
| 3 | Program design | ✅ (compact, above; checklist explicit) |
| 4 | Vertical slices | Slice 1 = primitives + venues page + i18n; Slice 2 = pitches + reviews; Slice 3 = partner trio + tests; each slice → turbo build green → commit. |
