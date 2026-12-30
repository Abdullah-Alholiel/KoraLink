'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { classifyError, errorKey } from '@/lib/error-classify';
import { Search, Plus, Trophy, X } from 'lucide-react';
import DatePicker from '@/components/matches/DatePicker';
import AppBar from '@/components/layout/AppBar';
import OfflineBanner from '@/components/layout/OfflineBanner';
import EmptyState from '@/components/ui/EmptyState';
import ErrorState from '@/components/ui/ErrorState';
import MatchDateSections from '@/components/matches/MatchDateSections';
import FilterBar, { type PlayFilters } from '@/components/matches/FilterBar';
import SuggestionChips from '@/components/search/SuggestionChips';
import { useSearchSuggestions } from '@/hooks/useSearchSuggestions';
import { filterSuggestions } from '@/lib/search-suggestions';
import { useMatches } from '@/hooks/useMatches';
import { useOnlineStatus } from '@/hooks/useOnlineStatus';
import { useLocation } from '@/providers/LocationProvider';
import { dateInRiyadh } from '@/lib/api-adapter';
import { selectUser, useAppStore } from '@/store/useAppStore';

export default function PlayPage() {
    const pathname = usePathname();
    const t = useTranslations();
    const isOnline = useOnlineStatus();
    const locale = (pathname ?? '').split('/')[1] || 'en';
    const [selectedDate, setSelectedDate] = useState<string | null>(null);
    const [searchQuery, setSearchQuery] = useState('');
    // Search suggestions (2026-09-18): a tapped city/neighborhood chip pins
    // `suggestedNeighborhood`, which the useMatches fetch sends as the
    // server-side `neighborhood` filter (venue address ILIKE). Free text
    // never fights the pin — typing clears it, X/Esc dismisses the dropdown.
    const [suggestedNeighborhood, setSuggestedNeighborhood] = useState<string | null>(null);
    // P2-525 r1: announce state for the sr-only load-more region. `null` until the
    // user's FIRST fetch settles (no false "loaded" on initial mount), then
    // 'loading' | 'loaded' | 'end' — 'end' announces the final batch (hasMore
    // flipped false), fixing the PR-Agent r1 silence-on-last-page finding.
    const [loadMoreAnnounce, setLoadMoreAnnounce] = useState<null | 'loading' | 'loaded' | 'end' | 'error'>(null);
    // Debounce so a chip tap triggers ONE refetch, not one per render.
    const [debouncedNeighborhood, setDebouncedNeighborhood] = useState<string | null>(null);
    const [filters, setFilters] = useState<PlayFilters>({
        format: null,
        gender: null,
        maxPrice: null,
        time: null,
    });
    const {
        suggestions,
        open,
        listRef,
        handleFocus,
        handleBlur,
        dismiss,
        isLoading: suggestionsLoading,
    } = useSearchSuggestions();
    const { coords } = useLocation();

    useEffect(() => {
        const timer = setTimeout(() => setDebouncedNeighborhood(suggestedNeighborhood), 200);
        return () => clearTimeout(timer);
    }, [suggestedNeighborhood]);

    // ── Data fetching via React Query ──
    const {
        matches,
        isLoading,
        error,
        refetch,
        hasMore,
        fetchNextPage,
        isFetchingNextPage,
        isFetchNextPageError,
    } = useMatches({
        date: selectedDate,
        lat: coords?.lat ?? null,
        lng: coords?.lng ?? null,
        format: filters.format,
        gender: filters.gender,
        maxPrice: filters.maxPrice,
        time: filters.time,
        neighborhood: debouncedNeighborhood,
    });

    const storeUser = useAppStore(selectUser);
    const currentUserId = storeUser?.id;

    // P2-525 r1/r3: settle the announce state when a load-more fetch resolves.
    // Fires only after a user-initiated fetch (state starts null) — the
    // transition true→false of isFetchingNextPage marks "done"; 'end' when the
    // last page was consumed (hasMore flipped false in the same update); a
    // FAILED fetch announces an error (r3 — never a false success callout).
    const fetchingRef = useRef(isFetchingNextPage);
    useEffect(() => {
        if (fetchingRef.current && !isFetchingNextPage) {
            if (isFetchNextPageError) setLoadMoreAnnounce('error');
            else setLoadMoreAnnounce(hasMore ? 'loaded' : 'end');
        }
        fetchingRef.current = isFetchingNextPage;
    }, [isFetchingNextPage, hasMore, isFetchNextPageError]);

    /* ── Fully pinned header (Abdullah, 2026-09-03 r3): the app bar (icon +
       KoraLink + bell) AND the search/pill/calendar/filter group are ONE
       sticky container — no empty gap where the app bar used to scroll away.
       Always pinned (top-0) since the games list is the whole point of the
       screen; safe-area padding lives on the container (black-translucent
       status bar draws over app backgrounds, not white chrome). ── */
    const stickyGroupClass = 'sticky top-0 z-40 bg-white shadow-[0_4px_14px_rgba(0,0,0,0.07)] border-b border-gray-100';

    // ── Client-side search filter ──
    const filteredMatches = searchQuery
        ? matches.filter((m) => {
              const q = searchQuery.toLowerCase();
              return (
                  m.title.toLowerCase().includes(q) ||
                  m.venueName.toLowerCase().includes(q) ||
                  m.location.toLowerCase().includes(q) ||
                  m.organizer.name.toLowerCase().includes(q)
              );
          })
        : matches;

    return (
        <div className="pb-4">
            {/* ── Fully pinned header: app bar + search/pill + calendar + filters.
                Sticks as ONE unit from scroll position zero — the app bar never
                scrolls away, so no empty gap is left behind. ── */}
            <div className={stickyGroupClass}>
                {/* Standard app header — shared AppBar (Abdullah, 2026-09-06:
                    one header across screens; bells live on the Feed only) */}
                <AppBar />

                {/* Search bar + compact "+ Host a Match" pill (Abdullah,
                    2026-09-03; compact single-line 2026-09-09 — the hint
                    line is gone). Overflow rule (2026-09-09): BOTH row
                    children are shrinkable (min-w-0, no flex-shrink-0) and
                    the pill label truncates — the pill can never push this
                    row past the screen edge (mobile-first hard rule:
                    nothing surpasses the frame). */}
                <div className="flex items-center gap-2 px-4 pb-2.5 pt-1">
                    <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2 bg-gray-50 rounded-full px-4 py-2.5 border border-gray-100 focus-within:border-brand-green transition-colors">
                            <Search className="w-4 h-4 text-gray-400 flex-shrink-0" strokeWidth={2} />
                            <input
                                type="text"
                                value={searchQuery}
                                onChange={(e) => {
                                    setSearchQuery(e.target.value);
                                    setSuggestedNeighborhood(null); // free text unpins a chip
                                }}
                                onFocus={handleFocus}
                                onBlur={handleBlur}
                                onKeyDown={(e) => {
                                    if (e.key === 'Escape') dismiss();
                                }}
                                placeholder={t('play.searchPlaceholder')}
                                className="flex-1 min-h-hit text-sm text-brand-black placeholder:text-gray-400 outline-none bg-transparent"
                                aria-label={t('play.searchPlaceholder')}
                            />
                            {searchQuery && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        setSearchQuery('');
                                        setSuggestedNeighborhood(null);
                                        dismiss();
                                    }}
                                    aria-label={t('common.clear')}
                                    className="w-6 h-6 flex items-center justify-center rounded-full hover:bg-gray-200 active:scale-95 transition-transform flex-shrink-0"
                                >
                                    <X className="w-3.5 h-3.5 text-gray-400" strokeWidth={2} />
                                </button>
                            )}
                        </div>
                    </div>
                    <Link
                        href={`/${locale}/host`}
                        className="flex h-10 min-w-0 items-center gap-1.5 rounded-full bg-brand-green ps-1.5 pe-3.5 shadow-[0_2px_10px_rgba(37,65,50,0.35)] active:scale-95 transition-transform"
                        aria-label={t('host.title')}
                        data-testid="host-plus-button"
                    >
                        <span className="flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full bg-white text-brand-green">
                            <Plus className="w-4 h-4" strokeWidth={2.5} aria-hidden="true" />
                        </span>
                        <span className="min-w-0 max-w-[10rem] truncate whitespace-nowrap text-[12.5px] font-bold text-white">
                            {t('play.hostMatch')}
                        </span>
                    </Link>
                </div>

                {/* ── Suggestion chips — dynamic location filters UNDER the
                    search bar (2026-09-18 redesign, replaces the desktop-style
                    overlay dropdown). Popular city/neighborhood tags that
                    change with the typed text ("Jeddah" → Jeddah hoods); a tap
                    pins the matches list to that neighborhood server-side.
                    Render only while the bar is focused; empty = renders
                    nothing (never an empty-state panel). ── */}
                {open && (
                    <SuggestionChips
                        id="play-search-suggestions"
                        suggestions={filterSuggestions(suggestions, searchQuery)}
                        onSelect={(s) => {
                            // Toggle-pin: tapping the active chip unpins it
                            // (the matches list returns to the unfiltered
                            // date/feed) without blurring the input.
                            setSearchQuery((prev) =>
                                prev === s.neighborhood ? '' : s.neighborhood,
                            );
                            setSuggestedNeighborhood((prev) =>
                                prev === s.filterValue ? null : s.filterValue,
                            );
                        }}
                        selectedValue={suggestedNeighborhood}
                        listRef={listRef}
                        isLoading={suggestionsLoading}
                    />
                )}

                {/* ── Date Picker (all games by default; tap to filter, tap again to clear) ── */}
                <DatePicker
                    fireOnMount={false}
                    selectedDate={selectedDate ? new Date(selectedDate) : null}
                    onDateSelect={(date) => {
                        const iso = dateInRiyadh(date);
                        setSelectedDate((prev) => (prev === iso ? null : iso));
                    }}
                />
            </div>

            {/* ── Filter Bar — NOT pinned (Abdullah, 2026-09-03): scrolls away
                with the list; only app bar + search/pill + calendar stick. ── */}
            <FilterBar filters={filters} onChange={setFilters} />

            {/* ── Content: 5 UX States ────────────── */}

            {/* 1. Loading State */}
            {isLoading && (
                <div className="space-y-3">
                    {[1, 2, 3].map((i) => (
                        <div
                            key={i}
                            className="bg-white rounded-2xl shadow-card mx-4 mb-3 p-4 animate-pulse"
                        >
                            <div className="flex items-start gap-3 mb-3">
                                <div className="w-10 h-10 rounded-full bg-gray-200 flex-shrink-0" />
                                <div className="flex-1 space-y-2">
                                    <div className="h-4 bg-gray-200 rounded w-3/4" />
                                    <div className="h-3 bg-gray-100 rounded w-1/2" />
                                </div>
                            </div>
                            <div className="flex justify-between items-end mt-4">
                                <div className="h-6 bg-gray-200 rounded w-20" />
                                <div className="h-9 bg-gray-200 rounded-full w-24" />
                            </div>
                        </div>
                    ))}
                </div>
            )}

            {/* 2. Error State — online fetch failures only; offline is the
                banner below (a failed fetch is not proof of being offline). */}
            {error && !isLoading && isOnline && (
                <ErrorState
                    title={t(errorKey(classifyError(error)))}
                    onRetry={() => refetch()}
                    retryLabel={t('common.retry')}
                />
            )}

            {/* 3. Empty State (only when API returns empty array or search has no results) */}
            {!isLoading && !error && filteredMatches.length === 0 && (
                <EmptyState
                    icon={Trophy}
                    title={t('play.noMatches')}
                    description={t('play.noMatchesDescription')}
                    action={
                        <Link
                            href={`/${locale}/host`}
                            className="bg-brand-green text-white px-6 py-3 rounded-full text-sm font-bold active:scale-95 transition-transform"
                        >
                            {t('play.hostMatch')}
                        </Link>
                    }
                />
            )}

            {/* 4. Populated State — matches grouped by date, nearest-first within a day */}
            {!isLoading && !error && filteredMatches.length > 0 && (
                <MatchDateSections
                    matches={filteredMatches}
                    currentUserId={currentUserId}
                    locale={locale === 'ar' ? 'ar' : 'en'}
                />
            )}

            {/* 6. Load More — server-side pagination (P1-19); hidden when the
                last page is reached. The sr-only polite region (P2-525) announces
                the loading → loaded transitions to screen readers; the button
                text change alone is silent to AT. The region lives OUTSIDE the
                hasMore gate (PR-Agent r1: the final batch must still announce
                its completion) and starts empty (no false "loaded" on mount). */}
            {/* P2-525 r2: PERSISTENTLY mounted sr-only region (PR-Agent r2 — live
                regions that mount together with their first message are missed by
                VoiceOver). Empty until the first user-initiated load-more fetch
                settles, so there is still no false "loaded" callout on mount
                (r1 finding 1 stays fixed). */}
            <p aria-live="polite" role="status" className="sr-only">
                {loadMoreAnnounce === 'loading'
                    ? t('common.loading')
                    : loadMoreAnnounce === 'end'
                      ? t('play.loadMoreEnd')
                      : loadMoreAnnounce === 'loaded'
                        ? t('play.loadMoreAnnounce')
                        : loadMoreAnnounce === 'error'
                          ? t('play.loadMoreError')
                          : ''}
            </p>
            {!isLoading && !error && filteredMatches.length > 0 && hasMore && (
                <div className="flex justify-center py-6">
                    <button
                        onClick={() => {
                            setLoadMoreAnnounce('loading');
                            fetchNextPage();
                        }}
                        disabled={isFetchingNextPage}
                        className="bg-brand-green text-white px-6 py-3 rounded-full text-sm font-bold active:scale-95 transition-transform disabled:opacity-50"
                    >
                        {isFetchingNextPage ? t('common.loading') : t('play.loadMore')}
                    </button>
                </div>
            )}

            {/* 5. Edge Case — offline indicator, gated on real network state */}
            <OfflineBanner isOffline={!isOnline} variant="plain" className="mx-4 mb-3" />
        </div>
    );
}
