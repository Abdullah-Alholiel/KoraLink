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

    it('play feed load-more announces loading/loaded via an sr-only polite region', () => {
        expect(play).toMatch(/aria-live="polite"[\s\S]{0,80}role="status"[\s\S]{0,80}sr-only/);
        // Announces the loading state…
        expect(play).toMatch(
            /isFetchingNextPage \? t\('common\.loading'\) : t\('play\.loadMoreAnnounce'\)/,
        );
    });

    it('i18n carries play.loadMoreAnnounce in BOTH locales (parity-safe)', () => {
        const en = leafKeys(readFileSync(join(root, 'src/messages/en.json'), 'utf8'));
        const ar = leafKeys(readFileSync(join(root, 'src/messages/ar.json'), 'utf8'));
        expect(en.has('play.loadMoreAnnounce')).toBe(true);
        expect(ar.has('play.loadMoreAnnounce')).toBe(true);
        // Leaf-key parity stays exact (1431 → 1432 with the new key).
        expect(en.size).toBe(ar.size);
    });
});
