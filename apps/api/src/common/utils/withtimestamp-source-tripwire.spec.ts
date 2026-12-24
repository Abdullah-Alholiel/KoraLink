/**
 * P2-505 (Reviewer A run #289) — withTimestamp source tripwire.
 *
 * Every Drizzle `.update(...).set({...})` on a table that HAS an `updated_at`
 * column must wrap its payload in `withTimestamp(...)` (common/utils/timestamp.ts).
 * This spec cannot type-check call sites, so it pins the three exact shapes
 * Reviewer A caught live (matches forfeit, venues rating recompute, disputes
 * evidence append) — a regression that drops the wrapper re-introduces the
 * line verbatim and fails here.
 *
 * The negative control (bare `.set({ rating_avg ... })`) keeps this spec honest:
 * if the module files move, the tripwire fails LOUD here rather than silently
 * passing a stale path (drift-spec convention, email-delivery.drift.spec.ts).
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const REPO_ROOT = join(__dirname, '..', '..', '..', '..', '..');

const PATHS = {
  matches: 'apps/api/src/modules/matches/matches.service.ts',
  venues: 'apps/api/src/modules/venues/venues.service.ts',
  adminDisputes: 'apps/api/src/modules/admin/disputes.service.ts',
};

const REGRESSION_LINES: Record<string, RegExp[]> = {
  [PATHS.matches]: [
    // D-20261115-04 forfeit stamp (matches.service.ts ~:3647)
    /\.set\(\{ pitch_forfeited_sar: match\.pitch_cost_sar \}\)/,
    // dispute evidence append (matches.service.ts ~:4842)
    /\.set\(\{ evidence: evidence as never \}\)/,
  ],
  [PATHS.venues]: [
    // venue rating recompute (venues.service.ts ~:563)
    /\.set\(\{ rating_avg: Number\(agg\.average\), rating_count: agg\.count \}\)/,
  ],
  [PATHS.adminDisputes]: [
    // P2-505b: admin dispute evidence append (admin/disputes.service.ts
    // appendDisputeEvidenceAtomically) — twin of the matches.service site.
    /\.set\(\{ evidence: evidence as never \}\)/,
  ],
};

describe('withTimestamp source tripwire (P2-505)', () => {
  it.each(Object.entries(PATHS))('%s carries the fixed call sites', (key, relPath) => {
    const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
    expect(src).toContain('withTimestamp');
  });

  it.each(Object.entries(REGRESSION_LINES))(
    '%s no longer carries a bare .set() on an updated_at table',
    (relPath, patterns) => {
      const src = readFileSync(join(REPO_ROOT, relPath), 'utf8');
      for (const pattern of patterns) {
        expect(src).not.toMatch(pattern);
      }
    },
  );

  it('P2-505b: admin appendDisputeEvidenceAtomically wraps its .set() in withTimestamp(', () => {
    const src = readFileSync(join(REPO_ROOT, PATHS.adminDisputes), 'utf8');
    const start = src.indexOf('private async appendDisputeEvidenceAtomically(');
    expect(start).toBeGreaterThan(-1);
    const body = src.slice(start);
    expect(body).toMatch(/\.set\(withTimestamp\(\{ evidence: evidence as never \}\)/);
  });

  it('tripwire is honest — the guarded files exist at the pinned paths', () => {
    for (const relPath of Object.values(PATHS)) {
      expect(() => readFileSync(join(REPO_ROOT, relPath), 'utf8')).not.toThrow();
    }
  });
});
