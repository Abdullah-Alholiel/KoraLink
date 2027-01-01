# Gate 1–3 — Program Design (run #308, P2-516 residue: venue-map "locate me")

## Gate 1 — Product spec

**Problem.** The Clubs screen has a Map view (P2-445) that frames venue pins, but it never shows
the USER. The list view sorts by distance (already shipped) and renders "x km" (already shipped),
yet the map surface cannot answer "where am I relative to these pitches?" — the core
"closest pitch" intent is only half-served.

**User story (P1).** As a signed-in player in Riyadh browsing pitches on the map, I want one
control that centres the map on my location and shows my position, so I can judge which pin is
nearest without leaving the map.

**Scope.**
- IN: a "locate me" control on `VenueMap`; a distinct user-position marker; graceful, truthful
  states when location is unavailable/denied/unsupported; EN+AR copy; unit tests.
- OUT: re-sorting pins by distance (the server + list already do this — see Gate 0); a radius
  slider (P3, board row stays open); a new tile provider (P2-449, owner-shaped); any API change
  (the API already computes `distance_m` and supports `lat`/`lng`).

**Success criteria.**
1. With coords available: tapping the control centres the map on the user and shows a user marker
   distinct from venue pins.
2. Without coords: the control asks for location via the shared provider (`request()`) — it never
   silently no-ops.
3. Denied / unsupported / error: an inline, localized hint explains what happened and what to do
   next (error-message standard: what happened + why + what next).
4. The map's existing lifecycle invariants hold (pin-content effect key, container never unmounts).
5. EN+AR leaf-key parity holds; all gates green (`turbo run build --concurrency=1`, PWA vitest).

## Gate 2 — Architecture

**Component changes**

| File | Change |
|---|---|
| `apps/player-pwa/src/components/venues/VenueMap.tsx` | NEW props `coords?: {lat,lng} | null` + `onRequestLocation?: () => void`; NEW control button + user marker + inline hint; the map effect reads the LATEST coords from a ref (never re-created on coord change) |
| `apps/player-pwa/src/components/venues/VenueMap.test.tsx` | extend the Leaflet fake with `panTo`/`setView(center,zoom)`; add pins for the new contract |
| `apps/player-pwa/src/app/[locale]/(main)/clubs/page.tsx` | pass `coords` + the provider's `request` down to the map (it already reads `useLocation()` at :101) |
| `apps/player-pwa/src/messages/{en,ar}.json` | `clubs.mapLocate`, `clubs.mapLocating`, `clubs.mapLocationDenied`, `clubs.mapLocationUnsupported`, `clubs.mapLocationError`, `clubs.mapLocationA11y` |
| `apps/player-pwa/src/components/venues/VenueMapBoundary.tsx` | NO change (error boundary stays as-is) |

**Data flow**

```
LocationProvider (app-wide, owns permission UX)
   └─ useLocation() → { coords, status, request }
        └─ clubs/page.tsx (already consumes it at :101)
             └─ <VenueMap coords={coords} onRequestLocation={request} />
                  ├─ control tap:
                  │    coords? → map.setView([lat,lng], 15) + user marker
                  │    no coords → onRequestLocation()  (provider prompts; hint if denied)
                  └─ user marker: a distinct blue circleMarker (venue pins stay brand-green)
```

**Risks & mitigations**
- *Map teardown on coord change* → the coords live in a REF; the creating effect's dependency
  array stays `[venueKey]` only. A coordinate change must never re-init the map.
- *jsdom-hostile Leaflet* → extend the existing call-recording fake (the map() result needs
  `panTo`/`setView` with a zoom argument).
- *Permission UX duplication* → the map NEVER renders its own permission card; it delegates to
  the provider (`request()`), and shows only a short inline hint on failure.
- *RTL* → the control is an icon button; the hint text uses the shared copy pattern (no manual
  mirroring).

**Descoped (with reason)**: radius slider (P3 row), tile-provider swap (P2-449 owner-shaped),
server-side "near me" ranking (already shipped).

## Gate 3 — Program Design (contract)

**Exact UI contract (props)**

```ts
export interface VenueMapPin { id: string; name: string; lat: number; lng: number; }
export interface VenueMapProps {
    venues: VenueMapPin[];
    onOpenVenue: (id: string) => void;
    /** Latest known user position (null when unknown/denied). */
    coords?: { lat: number; lng: number } | null;
    /** Ask the shared provider to request a location fix. */
    onRequestLocation?: () => void;
    /** Geolocation status, for truthful hint copy. */
    locationStatus?: 'idle' | 'prompting' | 'granted' | 'denied' | 'unsupported' | 'error';
}
```

**Behaviour contract**

| Condition | Control behaviour | Marker | Hint |
|---|---|---|---|
| `coords` present | centre + zoom 15 | user marker at coords | none |
| `coords` absent, `locationStatus='idle'` | call `onRequestLocation()` | none | `clubs.mapLocating` |
| `coords` absent, `status='denied'` | call `onRequestLocation()` (re-prompt path) | none | `clubs.mapLocationDenied` |
| `coords` absent, `status='unsupported'` | no-op | none | `clubs.mapLocationUnsupported` |
| `coords` absent, `status='error'` | no-op | none | `clubs.mapLocationError` |
| `coords` absent, `status='prompting'` | disabled control | none | `clubs.mapLocating` |

**i18n contract** (`clubs` namespace, EN + AR — both locales carry identical leaf keys)

| Key | EN | AR |
|---|---|---|
| `mapLocate` | "Show my location" | "عرض موقعي" |
| `mapLocating` | "Finding your location…" | "جارٍ تحديد موقعك…" |
| `mapLocationDenied` | "Location access is off. Turn it on in your browser settings to see nearby pitches." | "الوصول إلى الموقع معطّل. فعّله من إعدادات المتصفح لعرض الملاعب القريبة منك." |
| `mapLocationUnsupported` | "Your browser can't share your location on this connection." | "لا يمكن لمتصفحك مشاركة موقعك على هذا الاتصال." |
| `mapLocationError` | "We couldn't get your location. Try again in a moment." | "تعذّر تحديد موقعك. حاول مرة أخرى بعد قليل." |
| `mapLocationA11y` | "Centers the map on your current location" | "يوسيط الخريطة على موقعك الحالي" |

**Contract verification checklist (Gate 3 → Gate 4)**

- [x] No API/DTO change → no backend contract to break (the API already accepts `lat`/`lng` and
      returns `distance_m`).
- [x] Frontend types accept the exact shapes the provider produces (`GeoCoords = {lat,lng}`).
- [x] No new adapter function needed (props are plain).
- [x] No field silently `undefined`: `coords` is explicitly `| null` and defaults to `null`.
- [x] i18n keys exist for every user-facing string in BOTH languages (6 keys × 2 locales).
- [x] The map lifecycle invariants are explicitly preserved in the design (ref + `[venueKey]`).
