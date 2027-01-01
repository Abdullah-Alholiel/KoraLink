# Gate 0 — Retrospective (run #308, P2-516 residue)

**Cycle:** 2027-01-01 01:15Z · factory run #308 · rotation 308%4=0 (PWA screens lane, DESIGN LENS mandatory)

## What this cycle touches
`apps/player-pwa/src/components/venues/VenueMap.tsx` (+ its colocated test), the `clubs` i18n
namespace (EN+AR), and the PWA `LocationProvider`/`useGeolocation` contract (READ ONLY).

## Audit of the exact area

### Premise check on P2-516 (claims ≠ facts) — the board row is PARTLY STALE
P2-516 ("No distance sort / 'near me' in venue discovery") was filed by Reviewer B run #295.
Parent verification against the live tip (`bdee04f1`) shows **the sort half already shipped**:

| Board claim | Live code | Verdict |
|---|---|---|
| "no geolocation" | `play/page.tsx:78-79` passes `coords?.lat/lng` to `useMatches`; `clubs/page.tsx:101,114` does the same for `useVenues`; `LocationProvider` mounts app-wide and prompts signed-in users | REFUTED |
| "no distance ranking" | `venues.service.ts findNearby` builds `ST_Distance` + default `distance_m ASC` ordering; `clubs/page.tsx:185-188` also applies a stable client-side distance sort with null-distance LAST | REFUTED |
| "even though every venue row carries coords" | confirmed — `lat`/`lng` are additive keys since P2-445 (run #256) | true |
| user-facing distance | `clubs/page.tsx:557-559` renders `formatDistance(venue.distance_m, …)`; `MatchCard.tsx:181-186` does the same for matches | REFUTED (already shipped) |

**What actually remains** (and is exactly what Reviewer B #308 filed as IMPORTANT):
`VenueMap.tsx` (175 LOC) has **no user-location affordance at all** — the map frames venue pins
only. The user sees a map of pitches with no "where am I" anchor, so the core "closest pitch"
intent cannot be served FROM the map surface (the list sorts by distance, the map does not
orient the user). Reviewer B's file:line: `apps/player-pwa/src/components/venues/VenueMap.tsx`
(whole component — no `coords`, no `useLocation`, no user marker).

**Decision:** re-scope P2-516 rather than build it twice. The row's remaining actionable
residue = the map's missing "locate me" control. Distance sort/display are closed as DONE-by-
supersession with evidence (their own board row P2-516 split into two parts; the sort part is
closed, the map-part becomes this cycle's item).

### Tech debt / standing classes in the touched area
- `VenueMap.tsx` was hardened across PR #352's 9 PR-Agent rounds; its lifecycle effect is keyed
  on pin CONTENT (`venueKey`), and the container NEVER unmounts (the failure notice overlays it).
  Any change MUST preserve both invariants — the new control must not tear the map down.
- The Leaflet module is mocked in the colocated test with a call-recording fake; the fake's
  `map()` returns only `{remove, fitBounds, setView}`. A new map API (e.g. `setView` with zoom,
  `panTo`) must extend the fake or the suite silently no-ops.
- `LocationProvider` owns permission UX app-wide (prompt/denied cards, `--top-banner-h` band).
  The map must NOT duplicate that UX — it must consume the shared state.

## Classification
- P2-516 residue → **IMPORTANT** (product gap, rotation-0 lane, user-visible).
- No CRITICAL findings in the touched area.

## Recommendation
Proceed to Gate 1 with the re-scoped item: a "locate me" control on the venue map.
