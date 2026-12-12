# run257-venue-coords — Program Design (Gates 1-3 compact)

## Problem (Gate 1)
Admin console cannot see or edit venue coordinates. `venues.location` (PostGIS geography,
schema.ts:354) drives ALL geo queries (findNearby ST_DWithin) and the run-#256 PWA map pins.
Seed-path venues carry coords; any venue created/moved via admin or partner keeps NULL with
no error anywhere → silently invisible to geo search and map browse.

User story: "As a venue-ops admin, I can set/adjust a venue's map pin (lat/lng) from the
admin console, see the stored pin on the venue detail page, and list venues that are missing
coordinates, so provisioning never silently drops a venue from geo surfaces."

Scope IN: admin PATCH lat/lng + clear; admin list carries lat/lng + `coords=missing` filter;
venue detail shows coords row; shared VenueFormDrawer lat/lng fields (admin edit mode);
admin i18n EN+AR; API spec pins. Scope OUT: partner create/update coords (owner-gated
surface decision — recorded, not defaulted), geocode-on-create, admin map preview (P2),
broadcast deliveries (P2-433), consent record (D-20261206-01, next).

## Architecture delta (Gate 2)
- `UpdateVenueAdminDto` += `lat?: number` / `lng?: number` (IsOptional, IsLatitude/IsLongitude
  — class-validator 1.x exposes these as decorators... VERIFIED during build; fallback =
  @IsNumber with min/max bounds). Sentinel contract: `lat: null` + `lng: null` TOGETHER =
  clear the pin (400 if only one is null).
- `AdminVenuesService.update()`: coords branch — both-or-neither validation (400), build
  WKT `point(${lng} ${lat})` and set `location` (drizzle accepts WKT string for geography),
  or `location: null` to clear. Riding fix: `venues.service.ts listFavoriteVenues` SELECT +=
  rating_avg/rating_count/lat/lng + comment truth (Reviewer A #257 IMPORTANT).
- `AdminVenuesService.list()`: SELECT += `ST_Y/ST_X`; `ListVenuesDto` += `coords?: 'all' |
  'missing'`; buildWhere += `AND v.location IS NULL` when 'missing' (additive AND — never
  short-circuits the status/time predicates).
- `apps/admin` list page: Coordinates column (— when NULL); status-filter select += "Missing
  coordinates" option wired to `coords=missing`.
- Venue detail `[id]/page.tsx`: Coordinates row in the dl (lat, lng or "—"), plus a warning
  badge when missing ("Not on the map").
- `VenueFormDrawer`: lat/lng numeric inputs (edit mode only, admin base only — partner keeps
  its current fields; create-mode unchanged), Arabic-Indic-friendly `dir="ltr"` numerics,
  validation error line; submits `lat`/`lng` (or nulls when both emptied = clear).
- Types: `PartnerVenueRow` += `lat?/lng?`; `AdminVenueDetail` += lat/lng passthrough.
- i18n: admin `en.json`/`ar.json` venueForm + venues ns — EN+AR parity enforced by test pin.

## Gate 3 — exact contracts
### PATCH /admin/venues/:id (AdminAuthGuard) — request additions
```json
{ "lat": 24.7136, "lng": 46.6753 }            // set
{ "lat": null, "lng": null }                  // clear (both required)
```
400s: `Provide both lat and lng (or clear both).` · `lat must be between -90 and 90.` ·
`lng must be between -180 and 180.`
### PATCH response — unchanged shape (findOne with relations) + location-derived fields
```json
{ "id": "…", "name": "…", "lat": 24.7136, "lng": 46.6753, "…": "existing fields" }
```
### GET /admin/venues?coords=missing — row additions
```json
{ "venues": [ { "id": "…", "lat": null, "lng": null, "…": "…" } ], "total": 0, "page": 1, "perPage": 20 }
```
### TS signatures
```ts
// admin/venues.service.ts
async update(id: string, dto: UpdateVenueAdminDto, adminId: string, ip?: string): Promise<Awaited<ReturnType<AdminVenuesService['findOne']>>>;
// venues.service.ts (player module)
async listFavoriteVenues(userId: string): Promise<Array<Record<string, unknown>>>;
```
### Adapter/hook contracts (admin console)
- `PartnerVenueRow.lat?: number | null; lng?: number | null` — list page renders `—` on null.
- Drawer submit: coords sent ONLY when admin-editing (`endpointBase === '/admin' && venue`).

## Gate 3 checklist (verified BEFORE build)
- [x] Mutation endpoint returns fully populated object (update() → findOne outside write).
- [x] Admin types accept the exact JSON (lat/lng optional keys, null = cleared).
- [x] Adapter mapping: admin renders raw row fields; no transform needed (null → "—").
- [x] No silently-undefined field: DTO whitelist forbids undeclared; Service maps dto→updates.
- [x] i18n keys exist in BOTH en.json + ar.json before UI renders them (pin test).
