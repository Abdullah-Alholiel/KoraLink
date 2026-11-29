import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * D-20261129-02 tripwire (run #242): scripts/db-backup-prod.sh must keep its
 * two dump-quality guards at the calibrated floors:
 *  - SIZE floor 4096 bytes: real prod dumps run ~12 KB gzipped
 *    (a2-preflight.sh:73-77; the preserved 2026-11-20 dump is 12,087 bytes).
 *    The original 10000-byte floor false-FAILed a healthy SMALL prod DB as
 *    "suspiciously small" — the guard exists to catch the corrupt/truncated
 *    class (0-100 bytes), not to enforce a minimum DB size.
 *  - CREATE TABLE floor >= 20: truncation guard, unchanged by D-20261129-02
 *    but pinned here so neither floor can silently regress.
 *
 * Static structure spec (the script is a standalone .sh not importable in
 * jest — same pattern as migrate-vps-atomicity.spec.ts).
 */

const SCRIPT_PATH = join(
  __dirname,
  '..',
  '..',
  '..',
  '..',
  'scripts',
  'db-backup-prod.sh',
);

describe('db-backup-prod.sh dump-quality floors (D-20261129-02, run #242)', () => {
  const src = readFileSync(SCRIPT_PATH, 'utf8');

  it('size floor stays at 4096 bytes (10000 false-FAILs the ~12 KB real dumps)', () => {
    expect(src).toMatch(/SIZE" -lt 4096/);
    // the old floor must be gone
    expect(src).not.toMatch(/SIZE" -lt 10000/);
  });

  it('CREATE TABLE truncation guard stays at >= 20', () => {
    expect(src).toMatch(/TABLES:-0\}" -lt 20/);
  });

  it('final name is promoted ONLY after all checks pass', () => {
    const sizeFailIdx = src.indexOf('dump suspiciously small');
    const tablesFailIdx = src.indexOf('dump looks truncated');
    const promoteIdx = src.indexOf('mv "$TMP" "$OUT"');
    expect(sizeFailIdx).toBeGreaterThan(-1);
    expect(tablesFailIdx).toBeGreaterThan(-1);
    // promotion must come after BOTH guards (PR-Agent r1, run #242: a reorder
    // that promoted before the size floor would otherwise still pass)
    expect(promoteIdx).toBeGreaterThan(sizeFailIdx);
    expect(promoteIdx).toBeGreaterThan(tablesFailIdx);
  });
});
