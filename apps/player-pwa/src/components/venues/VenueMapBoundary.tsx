'use client';

import { Component, type ReactNode } from 'react';

interface VenueMapBoundaryProps {
    children: ReactNode;
    onChunkFail: () => void;
}

interface VenueMapBoundaryState {
    failed: boolean;
}

/**
 * PR-Agent r5 (PR #352): a rejected dynamic-import of the Leaflet chunk
 * (first Map toggle on a flaky/offline connection) throws during render —
 * without a boundary that crashes the whole clubs route to the default
 * error.tsx. This boundary swallows it, notifies the page (which falls back
 * to the grid via its render condition), and self-resets so a later toggle
 * can retry the chunk load.
 */
export default class VenueMapBoundary extends Component<
    VenueMapBoundaryProps,
    VenueMapBoundaryState
> {
    state: VenueMapBoundaryState = { failed: false };

    static getDerivedStateFromError(): VenueMapBoundaryState {
        return { failed: true };
    }

    componentDidCatch() {
        this.props.onChunkFail();
    }

    render() {
        if (this.state.failed) return null;
        return this.props.children;
    }
}
