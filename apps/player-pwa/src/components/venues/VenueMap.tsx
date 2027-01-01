'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { LocateFixed, MapPin } from 'lucide-react';
import type { Map as LeafletMap, CircleMarker } from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface VenueMapPin {
    id: string;
    name: string;
    lat: number;
    lng: number;
}

/** Geolocation status — mirrors `GeoStatus` in hooks/useGeolocation. */
export type VenueMapLocationStatus =
    | 'idle'
    | 'prompting'
    | 'granted'
    | 'denied'
    | 'unsupported'
    | 'error';

interface VenueMapProps {
    venues: VenueMapPin[];
    onOpenVenue: (id: string) => void;
    /** Latest known user position (null when unknown / not granted). */
    coords?: { lat: number; lng: number } | null;
    /** Ask the shared provider to request a location fix (never prompts here). */
    onRequestLocation?: () => void;
    /** Geolocation status, for truthful hint copy. */
    locationStatus?: VenueMapLocationStatus;
}

/**
 * P2-445 (run #256): venue-map browse — the Clubs screen "Map" view.
 *
 * Imperative Leaflet (no react-leaflet): one canvas, one effect, no reconciler
 * layer. The page dynamic-imports this component with `ssr: false`, so
 * `window` is guaranteed at mount. Design-lens notes:
 * - OSM raster tiles + the mandatory attribution (OSM license requirement;
 *   CSP img-src pins the exact tile host — see next.config.mjs / tripwire).
 * - Brand-green circle markers (no custom icon assets to ship); tooltip
 *   carries the venue name (RTL-safe — Leaflet tooltips are direction-aware
 *   via CSS, and our labels are plain text).
 * - Marker tap navigates to the venue page — the SAME destination contract as
 *   the list cards (onOpenVenue comes from the page so locale handling stays
 *   in one place).
 * - fitBounds frames the whole result set (Riyadh cluster + a Jeddah outlier
 *   both land in frame); empty pin list falls back to Riyadh city view.
 * - Tile/init failure renders an inline notice (what happened + what to do
 *   next) and deliberately does NOT fire Sentry — the map is an enhancement
 *   over the list, not the critical path (documented in 00-retro-gates.md).
 */
export default function VenueMap({
    venues,
    onOpenVenue,
    coords = null,
    onRequestLocation,
    locationStatus = 'idle',
}: VenueMapProps) {
    const t = useTranslations('clubs');
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<LeafletMap | null>(null);
    // Callback identity changes every parent render — keep it in a ref so the
    // map-creating effect stays dependent on the pin DATA only.
    const onOpenVenueRef = useRef(onOpenVenue);
    onOpenVenueRef.current = onOpenVenue;
    // P2-516 residue (run #308): the user's position and the request callback
    // live in REFS — the creating effect must NOT re-init the map when a fix
    // arrives (the map lifecycle is keyed on pin CONTENT only; a re-init would
    // tear down the canvas and reset the user's zoom/pan for nothing).
    const coordsRef = useRef(coords);
    coordsRef.current = coords;
    const onRequestLocationRef = useRef(onRequestLocation);
    onRequestLocationRef.current = onRequestLocation;
    // PR-Agent r2 MINOR (PR #436): the status decides whether a request is
    // even meaningful (unsupported / error = no fix possible) — read it from
    // a ref so the locate handler stays stable.
    const locationStatusRef = useRef(locationStatus);
    locationStatusRef.current = locationStatus;
    const userMarkerRef = useRef<CircleMarker | null>(null);
    // PR-Agent r1 IMPORTANT (PR #352): the parent memoizes the pins array on
    // its filter inputs, but a background refetch can still hand us a NEW
    // array with IDENTICAL content — an identity-keyed effect would tear the
    // map down and reset zoom/pan for nothing. Key the lifecycle on the pin
    // CONTENT (ids+coords) instead; the effect reads the latest array via ref.
    const venuesRef = useRef(venues);
    venuesRef.current = venues;
    const venueKey = venues.map((v) => `${v.id}:${v.lat},${v.lng}`).join('|');
    const [failed, setFailed] = useState(false);
    // P2-516 residue (run #308): whether the user-position marker is on the map.
    const [showUserMarker, setShowUserMarker] = useState(false);
    // PR-Agent r1 IMPORTANT (PR #436): the map is torn down + re-created on every
    // `venueKey` change (a filter/search change). The marker reference is nulled
    // by that cleanup, but `showUserMarker` stays true — so `aria-pressed` claimed
    // a marker that no longer existed, and a second tap could not restore it
    // (`setState` to the SAME value never re-runs the marker effect).
    // Fix: a `mapEpoch` counter increments on every map creation; the marker
    // effect depends on it, so the marker is re-added on the NEW instance while
    // the pressed state stays truthful.
    const [mapEpoch, setMapEpoch] = useState(0);
    // PR-Agent r1 MINOR (PR #436): the marker effect was keyed ONLY on
    // `showUserMarker`, so a REFINED fix arriving after the marker was placed
    // never moved it (the `setLatLng` path was unreachable). Key the effect on
    // the coordinates too — the marker then tracks the latest fix.
    const coordsKey = coords ? `${coords.lat},${coords.lng}` : '';

    /**
     * P2-516 residue (run #308): centre the map on the user and drop a
     * distinct user-position marker.
     *
     * Contract:
     * - a known fix → centre + zoom (16 = street level, close enough to see
     *   the pitch you are standing next to) and mark the position;
     * - no fix yet → delegate to the shared provider (`onRequestLocation`),
     *   which owns the permission prompt. The map NEVER prompts on its own;
     * - an unsupported browser (plain-HTTP funnel) → no silent no-op: the
     *   hint explains why nothing happened.
     */
    const handleLocate = useCallback(() => {
        const current = coordsRef.current;
        if (!current) {
            // PR-Agent r2 MINOR (PR #436): the Gate 3 contract says a no-op for
            // `unsupported` / `error` — the provider cannot produce a fix in
            // those states, so asking it again is a lie. The hint text (derived
            // from the status) already explains the blocker.
            const st = locationStatusRef.current;
            if (st === 'unsupported' || st === 'error') return;
            onRequestLocationRef.current?.();
            return;
        }
        const map = mapRef.current;
        if (!map) return;
        map.setView([current.lat, current.lng], 16);
        // PR-Agent r1 IMPORTANT (PR #436): `setShowUserMarker(true)` on an
        // ALREADY-true state never re-runs the marker effect, so a re-tap could
        // not restore a marker that was lost with a torn-down map. Bumping the
        // epoch forces the effect to re-run and re-place the marker.
        setShowUserMarker(true);
        setMapEpoch((n) => n + 1);
    }, []);

    useEffect(() => {
        let cancelled = false;
        const pins = venuesRef.current;
        // PR-Agent r2 (PR #352): reset each run — a transient failure must not
        // wedge the map forever; the container below stays MOUNTED (the notice
        // overlays it), so a later pin-set change can retry the init.
        setFailed(false);
        // PR-Agent r4 (PR #352): tileerror fires PER TILE — a single transient
        // 404 must not mask a healthy map. Only a cluster (≥3 failed tile
        // requests = the layer is effectively down at this viewport) shows
        // the hint overlay.
        let tileErrors = 0;

        (async () => {
            try {
                const L = (await import('leaflet')).default;
                if (cancelled || !containerRef.current || mapRef.current) return;

                const map = L.map(containerRef.current, {
                    attributionControl: true,
                    zoomControl: true,
                });
                mapRef.current = map;
                // PR-Agent r1 IMPORTANT (PR #436): a NEW map instance = a new
                // epoch. The marker effect re-runs on the epoch change, so a
                // marker that existed on the previous instance is re-added to
                // THIS one (the old instance was removed with its marker).
                setMapEpoch((n) => n + 1);

                L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
                    // OSM license: visible attribution is REQUIRED — never drop.
                    attribution:
                        '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
                    maxZoom: 19,
                })
                    // PR-Agent r3 (PR #352): offline / blocked tiles must never
                    // leave a silent blank canvas — the first tile failure
                    // surfaces the same hint overlay (offline = "what
                    // happened + what to do next").
                    .on('tileerror', () => {
                        if (cancelled) return;
                        tileErrors += 1;
                        if (tileErrors >= 3) setFailed(true);
                    })
                    .addTo(map);

                const markers: CircleMarker[] = [];
                for (const venue of pins) {
                    const marker = L.circleMarker([venue.lat, venue.lng], {
                        radius: 9,
                        color: '#254132', // brand-green
                        weight: 2,
                        fillColor: '#2d5c3e', // brand-green-light
                        fillOpacity: 0.9,
                        // PR-Agent r3 (PR #352) keyboard-operability note:
                        // Leaflet Paths DEFAULT to keyboard:true — pins are
                        // tabbable and Enter/Space fires click (Leaflet
                        // Keyboard handler), so no explicit option is needed
                        // (CircleMarkerOptions has no `keyboard` key in
                        // @types/leaflet; the default IS the behavior).
                    });
                    // PR-Agent r6 (PR #352): bindTooltip renders STRING
                    // content via innerHTML — pass an HTMLElement whose
                    // textContent carries the name (textContent assignment
                    // NEVER parses markup, so a venue name can't smuggle
                    // HTML into the tooltip; defense-in-depth — names are
                    // admin-managed today).
                    const tip = document.createElement('span');
                    tip.textContent = venue.name;
                    marker.bindTooltip(tip, { direction: 'top', offset: [0, -10] });
                    marker.on('click', () => onOpenVenueRef.current(venue.id));
                    marker.addTo(map);
                    markers.push(marker);
                }

                if (markers.length > 0) {
                    map.fitBounds(
                        L.latLngBounds(markers.map((m) => m.getLatLng())),
                        { padding: [32, 32], maxZoom: 14 },
                    );
                } else {
                    // No pins in this result set: frame Riyadh (the seeded
                    // cluster) so the user sees a usable canvas either way.
                    map.setView([24.7136, 46.6753], 11);
                }
            } catch {
                if (!cancelled) setFailed(true);
            }
        })();

        return () => {
            cancelled = true;
            mapRef.current?.remove();
            mapRef.current = null;
            userMarkerRef.current = null;
        };
    }, [venueKey]);

    /**
     * P2-516 residue (run #308): the user-position marker.
     *
     * A SEPARATE effect from the map-creating one: it must not re-create the
     * map when a fix arrives, only add/refresh ONE marker on the existing
     * instance. The marker is distinct from the venue pins (blue, smaller,
     * white stroke) so the user can never mistake themselves for a pitch.
     */
    useEffect(() => {
        if (!showUserMarker) return;
        const current = coordsRef.current;
        const map = mapRef.current;
        if (!current || !map) return;
        let cancelled = false;
        (async () => {
            try {
                const L = (await import('leaflet')).default;
                if (cancelled || !mapRef.current) return;
                const existing = userMarkerRef.current;
                if (existing) {
                    existing.setLatLng([current.lat, current.lng]);
                    return;
                }
                const marker = L.circleMarker([current.lat, current.lng], {
                    radius: 7,
                    color: '#ffffff',
                    weight: 3,
                    fillColor: '#2563eb',
                    fillOpacity: 1,
                });
                marker.addTo(map);
                userMarkerRef.current = marker;
            } catch {
                // A marker failure must never break the map (enhancement, not
                // the critical path — same stance as the tile-error notice).
            }
        })();
        return () => {
            cancelled = true;
        };
        // PR-Agent r1 (PR #436): `mapEpoch` re-adds the marker on a NEW map
        // instance; `coordsKey` moves it when a refined fix arrives (the
        // `setLatLng` path). Both keep the pressed state truthful.
    }, [showUserMarker, mapEpoch, coordsKey]);

    // The container NEVER unmounts (PR-Agent r2, PR #352): the failure notice
    // overlays it, so a later venueKey change can re-run init against a
    // full-size container (Leaflet must never init into a display:none box).
    // P2-516 residue (run #308): the hint copy is derived from the geolocation
    // status — every branch states WHAT happened + WHY + WHAT TO DO NEXT
    // (error-message standard). No silent no-op: a tap always either centres
    // the map, delegates the permission request, or explains the blocker.
    const locateHint =
        locationStatus === 'denied'
            ? t('mapLocationDenied')
            : locationStatus === 'unsupported'
              ? t('mapLocationUnsupported')
              : locationStatus === 'error'
                ? t('mapLocationError')
                : locationStatus === 'prompting'
                  ? t('mapLocating')
                  : null;

    return (
        <div className="relative mx-5 mb-6">
            {failed && (
                <div
                    role="status"
                    className="absolute inset-0 z-[10] rounded-2xl bg-gray-50 border border-gray-200 px-4 py-6 flex flex-col items-center justify-center gap-2"
                >
                    <MapPin className="w-6 h-6 text-gray-400" strokeWidth={1.5} />
                    <p className="text-sm text-gray-500 text-center max-w-[240px]">
                        {t('mapUnavailable')}
                    </p>
                </div>
            )}
            <div
                ref={containerRef}
                data-testid="venue-map"
                className="h-[420px] rounded-2xl overflow-hidden border border-gray-200 bg-gray-100 z-0"
                aria-label={t('mapView')}
            />
            {/* P2-516 residue (run #308): the "locate me" control. It sits
                ABOVE the canvas (z-[20] — the failure notice owns z-[10]) and
                never covers the Leaflet zoom control (top-left of the canvas
                is Leaflet's own control stack). */}
            <button
                type="button"
                onClick={handleLocate}
                aria-label={t('mapLocationA11y')}
                title={t('mapLocate')}
                aria-pressed={showUserMarker}
                // PR-Agent r2 MINOR (PR #436): with a broken map the control was
                // still live and its tap silently did nothing (`if (!map)
                // return;`) — violating the component's own no-silent-no-op
                // contract. It is disabled while the map failed, and the
                // failure notice explains why.
                disabled={locationStatus === 'prompting' || failed}
                data-testid="venue-map-locate"
                className="absolute bottom-4 end-4 z-[20] w-11 h-11 min-h-hit min-w-hit rounded-full bg-white border border-gray-200 shadow-[0_2px_8px_rgba(0,0,0,0.15)] flex items-center justify-center active:scale-95 transition-transform disabled:opacity-60"
            >
                <LocateFixed
                    className={`w-5 h-5 ${showUserMarker ? 'text-blue-600' : 'text-brand-green'}`}
                    strokeWidth={2}
                />
            </button>
            {locateHint && (
                <p
                    role="status"
                    aria-live="polite"
                    data-testid="venue-map-locate-hint"
                    className="mt-2 text-xs text-gray-500 text-center"
                >
                    {locateHint}
                </p>
            )}
        </div>
    );
}
