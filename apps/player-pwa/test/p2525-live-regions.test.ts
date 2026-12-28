/**
 * P2-525 (run #300) — PWA live-region sweep: screen-reader announcements on the
 * two silent async-result surfaces found by the run-#300 design lens.
 *
 * (1) Home feed (`app/[locale]/(main)/page.tsx`): the custom error card rendered
 *     title + description with NO live-region semantics — screen readers never
 *     announced a failed feed load. Now wrapped in a text-only `role="status"`
 *     region per the ErrorState/EmptyState contract (retry button stays OUTSIDE
 *     so it keeps its own focus announcement — PR-Agent r2, run #160).
 *
 * (2) Play feed (`app/[locale]/(main)/play/page.tsx`): the Load More button
 *     flips between "Load More" and "Loading…" with no announcement. An sr-only
 *     `aria-live="polite"` region now announces the loading → loaded transition.
 *
 * Truth pins: if these regress, the design-lens audit re-finds the same gap.
 */

import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const root = process.cwd();

const home = readFileSync(
    join(root, 'src/app/[locale]/(main)/page.tsx'),
    'utf8',
);
const play = readFileSync(
    join(root, 'src/app/[locale]/(main)/play/page.tsx'),
    'utf8',
);

function leafKeys(raw: string): Set<string> {
    const obj = JSON.parse(raw) as Record<string, unknown>;
    const keys = new Set<string>();
    const walk = (node: unknown, prefix: string) => {
        if (node && typeof node === 'object') {
            for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
                walk(v, prefix ? `${prefix}.${k}` : k);
            }
        } else {
            keys.add(prefix);
        }
    };
    walk(obj, '');
    return keys;
}

describe('P2-525 — PWA live regions on async result areas', () => {
    it('home feed error card wraps its message in a text-only live region', () => {
        // role="status" present on the error card...
        expect(home).toMatch(/isError && \([\s\S]{0,400}role="status"/);
        // ...with the retry button rendered AFTER the region closes (text-only region).
        const regionStart = home.indexOf('<div role="status">');
        const regionEnd = home.indexOf('</div>', regionStart);
        const retryIdx = home.indexOf("aria-label={t('retry')}", regionEnd);
        expect(regionStart).toBeGreaterThan(-1);
        expect(retryIdx).toBeGreaterThan(regionEnd);
        // The region carries both error lines.
        const region = home.slice(regionStart, regionEnd);
        expect(region).toContain("t('error')");
        expect(region).toContain("t('errorDescription')");
    });

    it('play feed load-more announces via a persistent sr-only polite region', () => {
        expect(play).toMatch(/aria-live="polite"[\s\S]{0,40}role="status"[\s\S]{0,40}sr-only/);
        // PERSISTENT region (PR-Agent r2: VoiceOver misses regions mounted with
        // their first message) — rendered unconditionally, empty until the
        // announce state leaves null (no false "loaded" on mount, r1 finding 1).
        expect(play).toMatch(/<p aria-live="polite" role="status" className="sr-only">/);
        expect(play).not.toMatch(/loadMoreAnnounce !== null && \(/);
        // Driven by the announce state; final batch announces completion
        // ('end') instead of going silent (r1 finding 2); a FAILED fetch
        // announces the error key instead of a false success (r3 IMPORTANT).
        expect(play).toMatch(/loadMoreAnnounce === 'loading'[\s\S]{0,160}loadMoreAnnounce === 'end'[\s\S]{0,80}t\('play\.loadMoreEnd'\)/);
        expect(play).toMatch(/loadMoreAnnounce === 'error'[\s\S]{0,60}t\('play\.loadMoreError'\)/);
        expect(play).toMatch(/if \(isFetchNextPageError\) setLoadMoreAnnounce\('error'\)/);
        expect(play).toMatch(/setLoadMoreAnnounce\(hasMore \? 'loaded' : 'end'\)/);
    });

    it('i18n carries the load-more announce keys in BOTH locales (parity-safe)', () => {
        const en = leafKeys(readFileSync(join(root, 'src/messages/en.json'), 'utf8'));
        const ar = leafKeys(readFileSync(join(root, 'src/messages/ar.json'), 'utf8'));
        expect(en.has('play.loadMoreAnnounce')).toBe(true);
        expect(ar.has('play.loadMoreAnnounce')).toBe(true);
        expect(en.has('play.loadMoreEnd')).toBe(true);
        expect(ar.has('play.loadMoreEnd')).toBe(true);
        expect(en.has('play.loadMoreError')).toBe(true);
        expect(ar.has('play.loadMoreError')).toBe(true);
        // Leaf-key parity stays exact (1431 → 1434 with the three new keys).
        expect(en.size).toBe(ar.size);
    });
});
