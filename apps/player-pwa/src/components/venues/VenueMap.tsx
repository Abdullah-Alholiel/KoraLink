'use client';

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { MapPin } from 'lucide-react';
import type { Map as LeafletMap, CircleMarker } from 'leaflet';
import 'leaflet/dist/leaflet.css';

export interface VenueMapPin {
    id: string;
    name: string;
    lat: number;
    lng: number;
}

interface VenueMapProps {
    venues: VenueMapPin[];
    onOpenVenue: (id: string) => void;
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
export default function VenueMap({ venues, onOpenVenue }: VenueMapProps) {
    const t = useTranslations('clubs');
    const containerRef = useRef<HTMLDivElement | null>(null);
    const mapRef = useRef<LeafletMap | null>(null);
    // Callback identity changes every parent render — keep it in a ref so the
    // map-creating effect stays dependent on the pin DATA only.
    const onOpenVenueRef = useRef(onOpenVenue);
    onOpenVenueRef.current = onOpenVenue;
    // PR-Agent r1 IMPORTANT (PR #352): the parent memoizes the pins array on
    // its filter inputs, but a background refetch can still hand us a NEW
    // array with IDENTICAL content — an identity-keyed effect would tear the
    // map down and reset zoom/pan for nothing. Key the lifecycle on the pin
    // CONTENT (ids+coords) instead; the effect reads the latest array via ref.
    const venuesRef = useRef(venues);
    venuesRef.current = venues;
    const venueKey = venues.map((v) => `${v.id}:${v.lat},${v.lng}`).join('|');
    const [failed, setFailed] = useState(false);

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
        };
    }, [venueKey]);

    // The container NEVER unmounts (PR-Agent r2, PR #352): the failure notice
    // overlays it, so a later venueKey change can re-run init against a
    // full-size container (Leaflet must never init into a display:none box).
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
        </div>
    );
}
