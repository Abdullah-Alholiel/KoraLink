/**
 * Run #254 — CostFooter truth pins (Reviewer B #254 B2 + B3):
 *  1. Series matches show per-week cost label + a series total row
 *     (the wallet is debited per instance; the sticky footer must show
 *     the ×N charge, not just the single-week cost).
 *  2. The itemised platform-fee ROW uses the LINE label
 *     ("Platform fee"), not the bundling prose ("Includes platform fee").
 *  3. Single matches render exactly as before (no total row, old label).
 *  4. i18n parity: the three new keys exist in BOTH en.json and ar.json
 *     and neither uses the inverted bundling prose as a row label.
 */
import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import CostFooter from '@/components/host/CostFooter';
import enMessages from '@/messages/en.json';
import arMessages from '@/messages/ar.json';

// next-intl: label renderer — keys resolve against the REAL message files
// so a missing/wrong key fails the test instead of silently rendering the key.
vi.mock('next-intl', () => ({
    useTranslations: () => (key: string, values?: Record<string, unknown>) => {
        const [ns, leaf] = key.split('.');
        const table = { host: enMessages.host, payment: enMessages.payment } as Record<string, Record<string, unknown>>;
        const found = table[ns]?.[leaf];
        if (typeof found !== 'string') return key;
        let raw: string = found;
        if (values) {
            for (const [k, v] of Object.entries(values)) {
                // ICU plural: {weeks, plural, one {X} other {Y}} — pick branch by value.
                const pluralRe = new RegExp(`\\{${k}, plural, one \\{([^}]*)\\} other \\{([^}]*)\\}\\}`);
                const m = raw.match(pluralRe);
                if (m) {
                    raw = raw.replace(pluralRe, Number(v) === 1 ? m[1] : m[2]);
                } else {
                    raw = raw.replace(new RegExp(`\\{${k}\\}`, 'g'), String(v));
                }
            }
            return raw.replace(/#/g, String(Object.values(values)[0] ?? ''));
        }
        return raw;
    },
    useLocale: () => 'en',
}));

vi.mock('@/lib/format', () => ({
    formatMoney: (n: number) => `SAR ${n}`,
}));

function renderFooter(props: Partial<Parameters<typeof CostFooter>[0]> = {}) {
    return render(
        <CostFooter
            selectedPitch
            pitchCostSar={200}
            playerShare={37.5}
            platformFee={2.5}
            canPublish
            isPending={false}
            onPublish={() => {}}
            {...props}
        />,
    );
}

describe('CostFooter — run #254 truth pins', () => {
    it('single match: old label, NO series total row', () => {
        renderFooter();
        expect(screen.getByText('Pitch cost:')).toBeTruthy();
        expect(screen.queryByTestId('cost-series-total-row')).toBeNull();
    });

    it('weekly series: per-week label + bold total row = cost × weeks', () => {
        renderFooter({ repeatWeeks: 8, totalPitchCostSar: 1600 });
        expect(screen.getByText('Pitch cost (per week):')).toBeTruthy();
        const total = screen.getByTestId('cost-series-total-row');
        expect(total.textContent).toContain('SAR 1600');
        expect(total.textContent).toContain('8 weeks');
    });

    it('fee row label is the LINE key (never the bundling prose)', () => {
        renderFooter();
        expect(screen.getByText('Platform fee')).toBeTruthy();
        expect(screen.queryByText('Includes platform fee')).toBeNull();
    });

    it('repeatWeeks=1 with a total passed still renders single mode', () => {
        renderFooter({ repeatWeeks: 1, totalPitchCostSar: 200 });
        expect(screen.getByText('Pitch cost:')).toBeTruthy();
        expect(screen.queryByTestId('cost-series-total-row')).toBeNull();
    });

    it('i18n parity: new keys exist EN+AR; AR fee-line label correct', () => {
        for (const key of ['platformFeeLine', 'pitchCostWeekly', 'totalPitchCost'] as const) {
            expect(typeof enMessages.host[key]).toBe('string');
            expect(typeof arMessages.host[key]).toBe('string');
        }
        expect(typeof arMessages.payment.platformFeeLine).toBe('string');
        // AR line label = رسوم المنصة (never the bundling prose تشمل رسوم المنصة)
        expect(arMessages.host.platformFeeLine).toBe('رسوم المنصة');
        expect(enMessages.host.platformFeeLine).not.toContain('Includes');
        // PR-Agent r1: Arabic cardinal plurals are six-category — the series-total
        // key must carry one/two/few/many/other (zero unreachable: row renders only
        // when repeatWeeks > 1, UI offers 2/4/6/8).
        for (const cat of ['one', 'two', 'few', 'many', 'other'] as const) {
            expect(arMessages.host.totalPitchCost).toContain(`${cat} {`);
        }
    });
});
