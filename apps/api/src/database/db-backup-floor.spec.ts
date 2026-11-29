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
 * Post-cutover addition (kanban t_506240cb, Card 2, 2026-11-29): the VPS
 * (Coolify koralink-prod-pg) target is the DEFAULT since production moved to
 * the VPS on 2026-11-16 — pin the target selection too:
 *  - default TARGET_MODE is vps (docker exec inside the Coolify container; no
 *    credentials — the DB is on the `coolify` network only, unreachable by URI);
 *  - container resolution never derives from a name like "koralink-prod"
 *    (Coolify names containers by uuid — docker ps finds nothing; the run
 *    reports that could not see the prod containers were this exact trap): the
 *    fallback resolves the coolify.resourceName label, override via env file;
 *  - the legacy-neon URI path survives only behind TARGET_MODE=legacy-neon.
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

describe('db-backup-prod.sh VPS target is the post-cutover default (t_506240cb, 2026-11-29)', () => {
  const src = readFileSync(SCRIPT_PATH, 'utf8');

  it('defaults to the VPS (Coolify) target — no TARGET_MODE set means vps', () => {
    expect(src).toMatch(/TARGET_MODE:-vps/);
  });

  it('resolves the prod container by coolify.resourceName label, never by a derived name', () => {
    // Coolify names containers by uuid — a name-derived docker ps filter finds
    // nothing (that is exactly why old run reports could not see prod).
    expect(src).toMatch(/coolify\.resourceName=koralink-prod-pg/);
    expect(src).not.toMatch(/docker ps[^\n]*koralink-prod"/);
  });

  it('the legacy Neon URI client is gated behind the non-default branch (legacy-neon)', () => {
    // default branch is vps; legacy-neon is the documented non-default mode.
    // Every momentum-db reference (URI client path) must sit AFTER the branch
    // decision begins — never on the default (vps) path.
    expect(src).toMatch(/TARGET_MODE:-vps/);
    expect(src).toMatch(/legacy-neon/);
    const firstBranchGate = src.indexOf('[ "$TARGET_MODE" = "vps" ]');
    const legacyClient = src.lastIndexOf('CLIENT_CONTAINER="momentum-db"');
    expect(firstBranchGate).toBeGreaterThan(-1);
    expect(legacyClient).toBeGreaterThan(firstBranchGate);
  });

  it('promotes the final name only after ALL checks pass on BOTH target paths', () => {
    const sizeFailIdx = src.indexOf('dump suspiciously small');
    const tablesFailIdx = src.indexOf('dump looks truncated');
    const promoteIdx = src.indexOf('mv "$TMP" "$OUT"');
    expect(promoteIdx).toBeGreaterThan(sizeFailIdx);
    expect(promoteIdx).toBeGreaterThan(tablesFailIdx);
  });
});
