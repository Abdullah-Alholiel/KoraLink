# Run #256 — P2-445 Venue Map Browse (Life OS WORKER D-20261123-07 pick)

**Cycle:** run #256 (Dec 6, 01:15Z) · Lane: `lane/run256-venue-map` (worktree) · Board item: P2-445

## Gate 0 — Retrospective

**Launch-lane (D-20261123-07):** plan §2 shows all remaining F-items owner-gated (v4 promote waits
on prod Redis + `go v4`; A8 retirement owner-gated); **none buildable** — worker requests
D-20261123-07 (launch-lane pick rule) governs the pick instead → highest user-visible PWA-lane row:
**P2-445 venue map browse** (rotation 256%4=0 = PWA screens lane, design lens mandatory).

**Area audit (venues/clubs, recent commits):** last 5 commits touched pricing (#350/#349/#351) — no
recent drift in the venues/clubs surface. Reviewer A run #256 sweep: zero standing bug-class
regressions, i18n parity exact (1376=1376), no new hex violations.

**Admin state check (mandatory for admin items — P2-445 is PWA+API; admin NOT touched):** the
container-query / apiFetch conventions unaffected; `apps/admin` has no in-flight dirty edits
(tree holds only sibling kanban backups + t741 artifacts). **ADMIN HOLD respected: zero writes to
apps/admin or apps/api/src/modules/partner.**

**Claims≠facts dispositions (Reviewer B run #256):**
- P1 admin-venue-coords claim — **VERIFIED** (zero lat/lng refs in admin venue pages; admin
  create/edit does not set venues.location) → boarded as **P2-448** (no admin build this run:
  admin is Abdullah's active surface — Phase 3.5 step-0 rule).
- P1 no-radius-UI claim — **VERIFIED** (API default 50km, clubs page has no radius control) →
  **folded into this slice's design**: the map toggle solves the same pain (see vs list) without
  widening default radius; radius UI stays a P2-445 residual.
- UsePublicSettings placement nit — acknowledged, not moved (pure-churn move mid-lane).

## Gate 1 — Product Spec (compact)

**Problem:** venue discovery is list-only; a padel player's "find a court near me on a map" flow
has no map surface (LocationMap.tsx is a Google-Maps deep-link card, not a map).

**User story:** as a player on the Clubs screen I tap "Map" to see pins for all approved venues,
zoom to my city, and tap a pin/label to open the venue page; "List" returns to the familiar feed.

**Scope:**
- IN: map/list toggle on clubs page; react-leaflet@1.9.x + leaflet 1.9.4 (pre-0.8 pin), OSM tiles
  (tile.openstreetmap.org) + CSP additions; venue coords in the venues SELECT (additive);
  VenueApi lat/lng optional keys; VenueMap component (client-only, dynamic import);
  pins + Arabic-labeled circular tooltips; EN+AR i18n keys; 5 UX states (loading error empty
  offline success); findNearby geo path unchanged; no-admin, no-migration.
- OUT: radius UI control (residual), venue detail map, admin coordinate editing (P2-448, owner
  surface), attribution always visible (OSM license requirement), per-venue pin colors, clustering.

**Success criteria:** toggle renders VenueMap with real pins from live data (4 venues: 3 Riyadh,
1 Jeddah); List/Map state preserved across filter changes; List is default view (no regression);
CSP allows tiles; EN+AR parity exact; turbo + vitest + tsc green; PR green incl. PR-Agent.

## Gate 2 — Architecture (compact)

**Data flow:** clubs page toggle state → dynamic import VenueMap (client-only) → props
`venues: {id,name,lat,lng}[]` (pre-filtered approved) → L.map + OSM tile layer + L.circleMarker
pins + L.tooltip(venueName, {direction:'top'}) + fitBounds to pins + maxZoom floor → tap pin/
tooltip → router.push(`/${locale}/clubs/${id}`).

**Files changed:**
| File | Change |
|---|---|
| apps/api venues.service.ts | SELECT += `ST_Y(v.location::geometry) AS lat, ST_X(v.location::geometry) AS lng` (COALESCE not needed — NULL rides in the row) |
| apps/api venues.service.ts | NearbyVenueRow += `lat/lng: number | null` |
| apps/player-pwa hooks/useVenues.ts | VenueApi += `lat?: number; lng?: number;` (optional keeps stub objects valid) |
| apps/player-pwa components/venues/VenueMap.tsx | NEW client-only map |
| apps/player-pwa app/[locale]/(main)/clubs/page.tsx | Map/List toggle + dynamic import + pass pre-filtered pins |
| apps/player-pwa messages en/ar.json | clubs.map / clubs.list keys |
| apps/player-pwa next.config.mjs | CSP img-src += https: (OSM tiles), script-src stays strict |

**Risks & mitigations:** SSR-leaflet crash → dynamic ssr:false client-only; window access at
module scope → guarded; tiles at runtime → CSP https: img-src + attribution prefix; perf at 4
pins → trivial; i18n → parity pins. React 19/Leaflet interop: no hooks into React lifecycle —
imperative API inside useEffect with cleanup; typed via @types/leaflet devDep.

## Gate 3 — Program Design (contracts)

**API:** `GET /api/v1/venues?lat&lng&radius_km&city&search&sort` — response rows ADD two optional
keys: `lat: number | null` (ST_Y), `lng: number | null` (ST_X). Additive; existing consumers
untouched. Live data: all 4 approved venues carry coords (probed 01:20Z).

**TS:** `VenueApi.lat?/lng?: number` (optional). VenueMap props: `{ venues: Array<{id: string;
name: string; lat: number; lng: number}> }` — parent filters to coordinate-complete venues;
coordinate-complete is a parent-side filter (map pins need both).

**i18n:** `clubs.map` = "Map" / "الخريطة" · `clubs.list` = "List" / "قائمة" — EN+AR parity pins in
the clubs page test.

**Contract checklist:**
- [x] Mutation contract N/A (read-only slice; no mutation endpoints touched)
- [x] Frontend types accept the exact JSON (optional keys, parent filters null)
- [x] Adapter unchanged (adaptVenueRow passes raw lat/lng through)
- [x] No field silently undefined (optional keys declared optional; map parent filters)
- [x] i18n keys in both locales (+ test pins)

## Gate 4 — Slices

1. **Tracer:** API SELECT keys + VenueApi optional keys + VenueMap rendered from live pins
   (EN locale), toggle List↔Map.
2. **RTL + i18n parity + UX states:** ar labels, offline banner respects the map branch,
   offline fallback card (inline list hint) inside the map branch, attribution pinned.
   Slice 3 = observability: no error surfaces beyond existing page error state (map failures
   fall back to the list hint card, no Sentry-noise events — design choice: map is enhancement,
   not critical path).
