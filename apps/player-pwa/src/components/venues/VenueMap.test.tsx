/**
 * VenueMap component tests (P2-445, run #256).
 *
 * Real Leaflet is jsdom-hostile (raster tiles, layout, rAF), so the leaflet
 * module itself is mocked with a call-recording fake. The suite pins the
 * component CONTRACT: client init order (map → tiles with the OSM attribution
 * → one circleMarker per pin with a name tooltip → fitBounds), the Riyadh
 * fallback when there are no pins, marker-tap → onOpenVenue, cleanup on
 * unmount, and the mapUnavailable notice when Leaflet init throws.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import enMessages from '@/messages/en.json';
import VenueMap from '@/components/venues/VenueMap';

// ── Call-recording Leaflet fake ──
const calls: string[] = [];
const markerClicks: Array<() => void> = [];
let markers: Array<ReturnType<typeof makeMarker>> = [];
let failMapInit = false;
// r3 pin: capture the tile layer's 'tileerror' handler so tests can fire it.
let tileErrorCb: (() => void) | null = null;

function makeMarker(index: number) {
    return {
        bindTooltip: vi.fn((content: string | { textContent?: string }) => {
            const name = typeof content === 'string' ? content : (content.textContent ?? '');
            calls.push(`tooltip:${name}`);
        }),
        on: vi.fn((ev: string, cb: () => void) => {
            if (ev === 'click') markerClicks[index] = cb;
        }),
        addTo: vi.fn(() => {
            calls.push(`marker-added:${index}`);
        }),
        getLatLng: vi.fn(() => ({ lat: 24 + index * 0.1, lng: 46 + index * 0.1 })),
    };
}

vi.mock('leaflet', () => ({
    default: {
        map: vi.fn(() => {
            if (failMapInit) throw new Error('leaflet init boom');
            calls.push('map-created');
            return {
                remove: vi.fn(() => {
                    calls.push('map-removed');
                }),
                fitBounds: vi.fn(() => {
                    calls.push('fitbounds');
                }),
                setView: vi.fn(() => {
                    calls.push('setview');
                }),
            };
        }),
        tileLayer: vi.fn((url: string, opts: { attribution?: string }) => {
            calls.push(`tiles:${url}|attribution-osm:${String(opts?.attribution ?? '').includes('OpenStreetMap')}`);
            return {
                on: vi.fn((ev: string, cb: () => void) => {
                    if (ev === 'tileerror') tileErrorCb = cb;
                    return { addTo: vi.fn() };
                }),
                addTo: vi.fn(),
            };
        }),
        circleMarker: vi.fn((latlng: number[]) => {
            const m = makeMarker(markers.length);
            markers.push(m);
            calls.push(`circle:${latlng[0]},${latlng[1]}`);
            return m;
        }),
        latLngBounds: vi.fn((xs: unknown[]) => xs),
    },
}));

function renderMap(
    venues: Array<{ id: string; name: string; lat: number; lng: number }>,
    onOpenVenue: (id: string) => void = () => {},
) {
    return render(
        <NextIntlClientProvider messages={enMessages} locale="en">
            <VenueMap venues={venues} onOpenVenue={onOpenVenue} />
        </NextIntlClientProvider>,
    );
}

describe('VenueMap (P2-445)', () => {
    beforeEach(() => {
        calls.length = 0;
        markers = [];
        markerClicks.length = 0;
        failMapInit = false;
        tileErrorCb = null;
        vi.clearAllMocks();
    });

    it('inits map + OSM tiles + one tooltip-ed marker per pin, then fitBounds', async () => {
        renderMap([
            { id: 'v1', name: 'Olaya Sports Park', lat: 24.696, lng: 46.6753 },
            { id: 'v2', name: 'KSU Stadium', lat: 24.7231, lng: 46.6227 },
        ]);

        await waitFor(() => expect(calls.some((c) => c === 'fitbounds')).toBe(true));

        expect(calls.some((c) => c === 'map-created')).toBe(true);
        expect(
            calls.some(
                (c) =>
                    c.startsWith('tiles:https://tile.openstreetmap.org/') &&
                    c.endsWith('attribution-osm:true'),
            ),
        ).toBe(true);
        expect(calls).toContain('circle:24.696,46.6753');
        expect(calls).toContain('circle:24.7231,46.6227');
        expect(calls).toContain('tooltip:Olaya Sports Park');
        expect(calls).toContain('tooltip:KSU Stadium');
        expect(calls.some((c) => c.startsWith('marker-added:'))).toBe(true);
    });

    it('zero pins → Riyadh fallback view, no fitBounds', async () => {
        renderMap([]);
        await waitFor(() => expect(calls.some((c) => c === 'setview')).toBe(true));
        expect(calls.some((c) => c === 'fitbounds')).toBe(false);
    });

    it('marker tap fires onOpenVenue with the venue id', async () => {
        const onOpenVenue = vi.fn();
        renderMap([{ id: 'v-open', name: 'Tap Club', lat: 24.7, lng: 46.6 }], onOpenVenue);

        await waitFor(() => expect(markerClicks[0]).toBeTruthy());
        markerClicks[0]!();
        expect(onOpenVenue).toHaveBeenCalledWith('v-open');
    });

    it('unmount removes the Leaflet map (no leaked canvases on view switches)', async () => {
        const { unmount } = renderMap([{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]);
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));
        unmount();
        expect(calls.some((c) => c === 'map-removed')).toBe(true);
    });

    it('Leaflet init failure renders the mapUnavailable notice (what happened + what next)', async () => {
        failMapInit = true;
        renderMap([{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]);
        await waitFor(() =>
            expect(screen.getByText(/map could not load/i)).toBeInTheDocument(),
        );
    });

    it('tile failure (offline/blocked OSM) surfaces the hint after a tile CLUSTER, not one blip', async () => {
        renderMap([{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]);
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));
        expect(tileErrorCb).toBeTruthy();
        // r4: one or two transient tile 404s must NOT mask a working map.
        tileErrorCb!();
        tileErrorCb!();
        expect(screen.queryByText(/map could not load/i)).not.toBeInTheDocument();
        // Three failures = the layer is effectively down → hint appears.
        tileErrorCb!();
        expect(await screen.findByText(/map could not load/i)).toBeInTheDocument();
    });
});
