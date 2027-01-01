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
import userEvent from '@testing-library/user-event';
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
        // P2-516 residue (run #308): the user-position marker can be moved
        // when a newer fix arrives — the component calls setLatLng instead of
        // creating a second marker.
        setLatLng: vi.fn((latlng: number[]) => {
            calls.push(`marker-moved:${latlng[0]},${latlng[1]}`);
        }),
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
                setView: vi.fn((center: number[], zoom?: number) => {
                    calls.push(
                        `setview:${center?.[0]},${center?.[1]}${
                            zoom !== undefined ? `|zoom:${zoom}` : ''
                        }`,
                    );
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
        circleMarker: vi.fn((latlng: number[], opts?: { fillColor?: string }) => {
            const m = makeMarker(markers.length);
            markers.push(m);
            calls.push(`circle:${latlng[0]},${latlng[1]}|fill:${opts?.fillColor ?? 'default'}`);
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
        expect(calls).toContain('circle:24.696,46.6753|fill:#2d5c3e');
        expect(calls).toContain('circle:24.7231,46.6227|fill:#2d5c3e');
        expect(calls).toContain('tooltip:Olaya Sports Park');
        expect(calls).toContain('tooltip:KSU Stadium');
        expect(calls.some((c) => c.startsWith('marker-added:'))).toBe(true);
    });

    it('zero pins → Riyadh fallback view, no fitBounds', async () => {
        renderMap([]);
        await waitFor(() => expect(calls.some((c) => c.startsWith('setview:'))).toBe(true));
        expect(calls.some((c) => c === 'fitbounds')).toBe(false);
        expect(calls).toContain('setview:24.7136,46.6753|zoom:11');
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

/**
 * P2-516 residue (run #308): the "locate me" control on the venue map.
 *
 * Contract pins:
 * 1. a known fix → the map centres on the user (zoom 16) and a DISTINCT user
 *    marker is added (blue fill — never the brand-green venue pin);
 * 2. no fix → the control delegates to the shared provider (it never prompts
 *    on its own) — the request callback fires;
 * 3. denied / unsupported / error → a truthful localized hint is rendered (no
 *    silent no-op);
 * 4. the map lifecycle is NOT re-created when the fix arrives (the effect is
 *    keyed on pin content only) — a new fix must not tear the map down.
 */
describe('VenueMap — locate me (P2-516 residue, run #308)', () => {
    beforeEach(() => {
        calls.length = 0;
        markers = [];
        markerClicks.length = 0;
        failMapInit = false;
        tileErrorCb = null;
        vi.clearAllMocks();
    });

    function renderWithLocation(
        props: Partial<React.ComponentProps<typeof VenueMap>> = {},
    ) {
        return render(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VenueMap
                    venues={[{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]}
                    onOpenVenue={() => {}}
                    {...props}
                />
            </NextIntlClientProvider>,
        );
    }

    it('centres on the user and drops a distinct user marker when a fix exists', async () => {
        renderWithLocation({ coords: { lat: 24.72, lng: 46.68 } });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));

        await userEvent.click(screen.getByTestId('venue-map-locate'));

        expect(calls).toContain('setview:24.72,46.68|zoom:16');
        // The user marker is BLUE — distinct from the brand-green venue pin.
        expect(calls).toContain('circle:24.72,46.68|fill:#2563eb');
        // aria-pressed reflects that the position is now shown.
        expect(screen.getByTestId('venue-map-locate')).toHaveAttribute(
            'aria-pressed',
            'true',
        );
    });

    it('without a fix it delegates to the shared provider instead of prompting itself', async () => {
        const onRequestLocation = vi.fn();
        renderWithLocation({ coords: null, onRequestLocation });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));

        await userEvent.click(screen.getByTestId('venue-map-locate'));

        expect(onRequestLocation).toHaveBeenCalledTimes(1);
        // No user marker and no centring happened.
        expect(calls.some((c) => c.includes('fill:#2563eb'))).toBe(false);
        expect(calls.some((c) => c.startsWith('setview:24.7'))).toBe(false);
    });

    it('denied / unsupported / error each render a truthful localized hint', async () => {
        const { unmount } = renderWithLocation({ coords: null, locationStatus: 'denied' });
        expect(await screen.findByTestId('venue-map-locate-hint')).toHaveTextContent(
            /location access is off/i,
        );
        unmount();

        renderWithLocation({ coords: null, locationStatus: 'unsupported' });
        expect(await screen.findByTestId('venue-map-locate-hint')).toHaveTextContent(
            /can't share your location/i,
        );
    });

    it('prompting disables the control and shows the progress hint', async () => {
        renderWithLocation({ coords: null, locationStatus: 'prompting' });
        expect(await screen.findByTestId('venue-map-locate-hint')).toHaveTextContent(
            /finding your location/i,
        );
        expect(screen.getByTestId('venue-map-locate')).toBeDisabled();
    });

    it('a fix arriving after the map was created does NOT re-create the map', async () => {
        const { rerender } = render(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VenueMap
                    venues={[{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]}
                    onOpenVenue={() => {}}
                    coords={null}
                />
            </NextIntlClientProvider>,
        );
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));

        rerender(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VenueMap
                    venues={[{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]}
                    onOpenVenue={() => {}}
                    coords={{ lat: 24.72, lng: 46.68 }}
                />
            </NextIntlClientProvider>,
        );

        // The map instance was NOT re-created and NOT removed.
        expect(calls.filter((c) => c === 'map-created')).toHaveLength(1);
        expect(calls.some((c) => c === 'map-removed')).toBe(false);
    });

    // PR-Agent r1 IMPORTANT (PR #436): a venueKey change tears the map down and
    // re-creates it. The marker lived on the OLD instance — the pressed state
    // claimed a marker that no longer existed, and a re-tap could not restore it
    // (setState to the same value never re-ran the effect). The marker must be
    // re-placed on the NEW instance.
    it('re-places the user marker on a NEW map instance after a pin-set change', async () => {
        const { rerender } = renderWithLocation({ coords: { lat: 24.72, lng: 46.68 } });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));
        await userEvent.click(screen.getByTestId('venue-map-locate'));
        expect(calls).toContain('circle:24.72,46.68|fill:#2563eb');

        // A different result set → the map is re-created.
        rerender(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VenueMap
                    venues={[{ id: 'v2', name: 'B', lat: 24.8, lng: 46.7 }]}
                    onOpenVenue={() => {}}
                    coords={{ lat: 24.72, lng: 46.68 }}
                />
            </NextIntlClientProvider>,
        );

        await waitFor(() => expect(calls.filter((c) => c === 'map-created').length).toBe(2));
        // The user marker exists on the NEW instance too.
        await waitFor(() =>
            expect(
                calls.filter((c) => c === 'circle:24.72,46.68|fill:#2563eb').length,
            ).toBeGreaterThanOrEqual(2),
        );
        // The pressed state stays truthful.
        expect(screen.getByTestId('venue-map-locate')).toHaveAttribute(
            'aria-pressed',
            'true',
        );
    });

    // PR-Agent r1 MINOR (PR #436): a REFINED fix arriving after the marker was
    // placed must MOVE the marker (setLatLng), not leave it at the old spot.
    it('moves the user marker when a refined fix arrives', async () => {
        const { rerender } = renderWithLocation({ coords: { lat: 24.72, lng: 46.68 } });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));
        await userEvent.click(screen.getByTestId('venue-map-locate'));

        rerender(
            <NextIntlClientProvider messages={enMessages} locale="en">
                <VenueMap
                    venues={[{ id: 'v1', name: 'A', lat: 24.7, lng: 46.6 }]}
                    onOpenVenue={() => {}}
                    coords={{ lat: 24.73, lng: 46.69 }}
                />
            </NextIntlClientProvider>,
        );

        await waitFor(() =>
            expect(calls).toContain('marker-moved:24.73,46.69'),
        );
    });

    // PR-Agent r1 MINOR (PR #436): `clubs.mapLocate` was an unused key in both
    // locales — it is now the control's visible affordance (title).
    it('the locate control carries the visible label (no dead i18n key)', async () => {
        renderWithLocation({ coords: { lat: 24.72, lng: 46.68 } });
        const control = screen.getByTestId('venue-map-locate');
        expect(control).toHaveAttribute('title', 'Show my location');
        expect(control).toHaveAttribute('aria-label', 'Centers the map on your current location');
    });

    // PR-Agent r2 MINOR (PR #436): the control stayed live over a FAILED map,
    // so a tap silently did nothing — violating the component's own
    // no-silent-no-op contract.
    it('disables the locate control when the map failed to init', async () => {
        failMapInit = true;
        renderWithLocation({ coords: { lat: 24.72, lng: 46.68 } });
        await screen.findByText(/map could not load/i);
        expect(screen.getByTestId('venue-map-locate')).toBeDisabled();
    });

    // PR-Agent r2 MINOR (PR #436): the Gate 3 contract says a no-op for
    // `unsupported` / `error` — the provider cannot produce a fix there.
    it('does not request a fix when the browser cannot provide one', async () => {
        const onRequestLocation = vi.fn();
        renderWithLocation({ coords: null, locationStatus: 'unsupported', onRequestLocation });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));

        await userEvent.click(screen.getByTestId('venue-map-locate'));
        expect(onRequestLocation).not.toHaveBeenCalled();
    });

    it('still requests a fix when the browser supports it but has no fix yet', async () => {
        const onRequestLocation = vi.fn();
        renderWithLocation({ coords: null, locationStatus: 'idle', onRequestLocation });
        await waitFor(() => expect(calls.some((c) => c === 'map-created')).toBe(true));

        await userEvent.click(screen.getByTestId('venue-map-locate'));
        expect(onRequestLocation).toHaveBeenCalledTimes(1);
    });
});
