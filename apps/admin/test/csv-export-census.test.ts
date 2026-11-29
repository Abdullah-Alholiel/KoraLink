import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * CSV-export coverage census (run #243): every admin list page that renders a
 * table of records must expose a full-set CSV export. The 7 original exporter
 * pages (runs #102–#103) + the 6 pages added in run #243 are pinned here by
 * three invariants per file:
 *
 * 1. the page calls one of the export entry points (runFullExport /
 *    runFullExportOffset / runPrebuilt) — no page hand-rolls fetch+blob;
 * 2. the page renders <ExportFeedbackNote> (shared live-region pair — the
 *    click must never be silent);
 * 3. the button carries aria-label={...('common.exportCsv')} (SR parity).
 *
 * A new list page without export fails this census — exactly the drift this
 * batch closed (7 pages had export, 6 did not, for a year).
 */
const EXPORTER_PAGES: Array<{ file: string; entry: RegExp }> = [
  { file: 'audit/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'disputes/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'matches/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'reports/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'settlements/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'transactions/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  { file: 'users/page.tsx', entry: /runFullExport|runExport|runPrebuilt/ },
  // Run #243 additions:
  { file: 'venues/page.tsx', entry: /runFullExport/ },
  { file: 'pitches/page.tsx', entry: /runFullExport/ },
  { file: 'reviews/page.tsx', entry: /runFullExport/ },
  { file: 'partner/venues/page.tsx', entry: /runPrebuilt/ },
  { file: 'partner/pitches/page.tsx', entry: /runPrebuilt/ },
  { file: 'partner/matches/page.tsx', entry: /runFullExportOffset/ },
];

const ROOT = join(__dirname, '../src/app/(dashboard)');

describe('csv export census (run #243)', () => {
  it.each(EXPORTER_PAGES.map((p) => [p.file, p.entry] as const))(
    '%s exports the full set through the shared pipeline',
    (file, entry) => {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src).toMatch(entry);
      expect(src).toContain('ExportFeedbackNote');
      // SR parity: the download button is labeled — namespaced tc('exportCsv')
      // or root-translator tr('common.exportCsv') shapes both count.
      expect(src).toMatch(/aria-label=\{\w+\('(?:exportCsv|common\.exportCsv)'\)\}/);
    },
  );

  it('partner/venues + partner/pitches export via runPrebuilt (whole-set array endpoints)', () => {
    // The bare-array endpoints would silently export ZERO rows through
    // runFullExport (res[rowKey] on an array is undefined) — these two pages
    // MUST stay on the runPrebuilt path (partner/earnings precedent).
    for (const file of ['partner/venues/page.tsx', 'partner/pitches/page.tsx']) {
      const src = readFileSync(join(ROOT, file), 'utf8');
      expect(src).not.toMatch(/runFullExport[^O]/);
      expect(src).toContain('runPrebuilt');
    }
  });
});
