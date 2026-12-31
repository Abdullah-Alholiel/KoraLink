import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * P1-45 (run #249 — D-20261202-01): admin broadcast composer tripwires.
 * The composer is a money-adjacent ops surface; these pins keep the
 * guardrails from regressing:
 *   1. send path goes through apiFetch (api.post) — never a raw fetch;
 *   2. confirmation gate BEFORE the POST (no accidental broadcasts);
 *   3. result + error banners carry role=status / role=alert;
 *   4. every user-facing string is an i18n key (no hardcoded copy);
 *   5. i18n parity: broadcasts ns + partner.broadcast ns exist in en + ar.
 */
const REPO = join(process.cwd(), '../..');
const APP_DIR = process.cwd();
const PAGE = readFileSync(
  join(APP_DIR, 'src/app/(dashboard)/broadcasts/page.tsx'),
  'utf-8',
);
const CARD = readFileSync(
  join(APP_DIR, 'src/components/PartnerBroadcastCard.tsx'),
  'utf-8',
);
const EN = JSON.parse(readFileSync(join(REPO, 'apps/admin/src/messages/en.json'), 'utf-8'));
const AR = JSON.parse(readFileSync(join(REPO, 'apps/admin/src/messages/ar.json'), 'utf-8'));

describe('P1-45 broadcast composer guardrails (run #249)', () => {
  it('sends only through the shared api client (admin convention)', () => {
    expect(PAGE).toContain('api.post<BroadcastResult>(');
    expect(PAGE).not.toMatch(/\bfetch\(/);
    expect(CARD).toContain('api.post<BroadcastResult>(');
    expect(CARD).not.toMatch(/\bfetch\(/);
  });

  it('confirms BEFORE the POST in both composers', () => {
    for (const [name, src] of [['admin page', PAGE], ['partner card', CARD]] as const) {
      const confirmIdx = src.indexOf('window.confirm(');
      const postIdx = src.indexOf('api.post<BroadcastResult>(');
      expect(confirmIdx, `${name}: confirmation gate`).toBeGreaterThan(-1);
      expect(postIdx, `${name}: post call`).toBeGreaterThan(-1);
      expect(confirmIdx, `${name}: confirm must precede the POST`).toBeLessThan(postIdx);
    }
  });

  it('result + error banners announce their state (role=status / role=alert)', () => {
    expect(PAGE).toContain('role="alert"');
    expect(PAGE).toContain('role="status"');
    expect(CARD).toContain('role="alert"');
    expect(CARD).toContain('role="status"');
  });

  it('admin nav exposes the broadcasts section (rbac + sidebar wired)', () => {
    const rbac = readFileSync(join(REPO, 'apps/admin/src/lib/rbac.ts'), 'utf-8');
    const sidebar = readFileSync(join(REPO, 'apps/admin/src/components/Sidebar.tsx'), 'utf-8');
    expect(rbac).toContain("'broadcasts'");
    expect(SECTION_BY_ROLE_ADMIN_HAS_BROADCASTS(rbac)).toBe(true);
    expect(sidebar).toContain("broadcasts: { href: '/broadcasts'");
  });

  it('i18n: broadcasts + partner.broadcast namespaces exist in BOTH locales', () => {
    for (const [loc, cat] of [['en', EN], ['ar', AR]] as const) {
      expect(cat.broadcasts, loc).toBeTruthy();
      expect(cat.broadcasts.send, `${loc} broadcasts.send`).toBeTruthy();
      expect(cat.broadcasts.sent, `${loc} broadcasts.sent`).toBeTruthy();
      expect(cat.partner?.broadcast?.send, `${loc} partner.broadcast.send`).toBeTruthy();
      expect(cat.nav?.broadcasts, `${loc} nav.broadcasts`).toBeTruthy();
    }
  });

  it('composer enforces the API text caps client-side (120/500)', () => {
    expect(PAGE).toContain('TITLE_MAX = 120');
    expect(PAGE).toContain('BODY_MAX = 500');
    expect(CARD).toContain('TITLE_MAX = 120');
    expect(CARD).toContain('BODY_MAX = 500');
  });
});

// ─── P2-532 (run #307): drill pagination + CSV export guardrails ───────────
describe('P2-532 broadcast drill-down pagination + export guardrails', () => {
  it('drill export rides the shared full-set walker (never a hand-rolled fetch loop)', () => {
    expect(PAGE).toContain('runFullExport<');
    expect(PAGE).toContain("rowKey: 'items'");
    // The walker derives pages from the same URL — the page must NOT build
    // its own paging loop (a second implementation would drift from the cap).
    expect(PAGE).not.toMatch(/for\s*\(let\s*page/);
    // Export feedback + Sentry/trackEvent ride the shared hook.
    expect(PAGE).toContain('ExportFeedbackNote feedback={exportFeedback}');
    expect(PAGE).toContain("trackEvent('admin_csv_export'");
  });

  it('drill export URL carries the status filter (exported set = filtered set)', () => {
    const m = PAGE.match(/deliveries\?\$\{statusQ\}sort=stable/);
    expect(m).toBeTruthy();
    expect(PAGE).toContain("const statusQ = drillStatus === 'all' ? '' : `status=${drillStatus}&`");
  });

  it('r1: the export walk MUST use the immutable stable order (source pin)', () => {
    expect(PAGE).toContain('sort=stable');
    // The walker URL must NOT omit the stable marker (guard against a future
    // "cleanup" that drops it and reintroduces the mutable-rank walk).
    expect(PAGE).toMatch(/\$\{statusQ\}sort=stable/);
  });

  it('export button disabled on loading/offline/empty and carries truthful labels', () => {
    expect(PAGE).toContain('disabled={drillLoading || !online || !drillRows || drillRows.length === 0 || exportFeedback.exporting}');
    expect(PAGE).toContain("aria-label={drillRows && drillRows.length > 0 ? t('exportDeliveries') : t('exportDisabledEmpty')}");
  });

  it('pager renders through the shared Pagination component (common.prev/next/pageOf i18n)', () => {
    expect(PAGE).toContain('<Pagination');
    expect(PAGE).toContain('page={drillPage}');
    expect(PAGE).toContain('perPage={DRILL_PER_PAGE}');
    expect(PAGE).toContain('total={drillTotal}');
  });

  it('the 2000-row silent cap stays gone on BOTH sides (source pins)', () => {
    const svc = readFileSync(join(APP_DIR, '../api/src/modules/notifications/broadcasts.service.ts'), 'utf-8');
    expect(svc).not.toContain('LIMIT 2000');
    expect(PAGE).not.toContain('2000');
  });

  it('i18n: the 5 new drill/export keys exist in BOTH locales (parity pinned)', () => {
    for (const [loc, cat] of [['en', EN], ['ar', AR]] as const) {
      for (const k of ['exportDeliveries', 'exportDisabledEmpty', 'exportColUser', 'exportColStatus', 'exportColDetail']) {
        expect(cat.broadcasts?.[k], `${loc} broadcasts.${k}`).toBeTruthy();
      }
    }
  });
});

/** Parse SECTION_BY_ROLE's Admin list out of rbac.ts source (no import needed). */
function SECTION_BY_ROLE_ADMIN_HAS_BROADCASTS(src: string): boolean {
  const m = src.match(/Admin:\s*\[([^\]]*)]/);
  return !!m && m[1].includes("'broadcasts'");
}
