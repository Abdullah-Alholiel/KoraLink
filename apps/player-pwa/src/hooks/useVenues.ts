'use client';

import { useQuery } from '@tanstack/react-query';
import { fetcher, FetchError } from '@/lib/fetcher';

// ─── API Response Types ────────────────────────────────

export interface VenueApi {
  id: string;
  name: string;
  city: string;
  address: string;
  amenities: unknown;
  is_approved: boolean;
  is_koralink_partner: boolean;
  distance_m: number | null;
  owner_id: string;
  owner_name: string | null;
  pitch_count: number;
  // P1-25 operating hours (Riyadh-local; derive open/closed via lib/venue-hours).
  // Optional: stub VenueApi objects (e.g. HostMatchForm's from-query placeholder)
  // legitimately carry no hours — treated as always-open by isVenueOpenNow.
  open_hour?: number;
  close_hour?: number;
  closed_day_0?: boolean;
  closed_day_1?: boolean;
  closed_day_2?: boolean;
  closed_day_3?: boolean;
  closed_day_4?: boolean;
  closed_day_5?: boolean;
  closed_day_6?: boolean;
  // P2-173 (run #119): review aggregates from the venues list SELECT
  // (NOT NULL DEFAULT 0 per migration 0048; 0 count = no approved reviews).
  rating_avg?: number;
  rating_count?: number;
  // P2-269 (run #171): managed photo paths (/media/venues/...) — jsonb NOT
  // NULL DEFAULT '[]' (migration 0057); render via lib/media-url helpers
  // with letter-avatar fallback. Optional keeps stub VenueApi objects valid.
  images?: string[];
  // P2-445 (run #256): venue-map browse — real coords from the venues SELECT
  // (ST_Y/ST_X of venues.location; ADDITIVE API keys since run #256). Optional
  // keeps stub VenueApi objects valid; NULL = venue has no stored point
  // (list-only — filtered out of map pins).
  lat?: number | null;
  lng?: number | null;
}

export interface PitchApi {
  id: string;
  name: string;
  size: string;
  surface_type: string;
  hourly_rate: string | number;
  environment?: string;
}

export interface VenueDetailApi extends VenueApi {
  owner?: {
    id: string;
    full_name: string | null;
    handle: string | null;
    avatar_url: string | null;
  };
  pitches?: PitchApi[];
}

// ─── Fetch Nearby Venues ───────────────────────────────

export function useVenues(params?: {
  lat?: number;
  lng?: number;
  city?: string;
  search?: string;
  is_koralink_partner?: boolean;
  // P2-173 (run #119): 'top_rated' orders by rating_avg DESC / count DESC /
  // name server-side (coords-independent); absent = today's default order.
  sort?: 'distance' | 'top_rated';
}) {
  return useQuery<VenueApi[], FetchError>({
    queryKey: ['venues', params],
    queryFn: () => {
      const searchParams: Record<string, string> = {};
      if (params?.lat != null) searchParams.lat = String(params.lat);
      if (params?.lng != null) searchParams.lng = String(params.lng);
      if (params?.city) searchParams.city = params.city;
      if (params?.search) searchParams.search = params.search;
      if (params?.is_koralink_partner != null)
        searchParams.is_koralink_partner = String(params.is_koralink_partner);
      if (params?.sort) searchParams.sort = params.sort;
      return fetcher<VenueApi[]>('/venues', {
        params: Object.keys(searchParams).length > 0 ? searchParams : undefined,
      });
    },
    staleTime: 300_000, // 5 min — venues change rarely
  });
}

// ─── Fetch Single Venue Detail ─────────────────────────

export function useVenue(venueId: string | null) {
  return useQuery<VenueDetailApi, FetchError>({
    queryKey: ['venue', venueId],
    queryFn: () => fetcher<VenueDetailApi>(`/venues/${venueId}`),
    enabled: !!venueId,
  });
}
