import { describe, it, expect } from 'vitest';
import { readFileSync, existsSync } from 'node:fs';
import { resolve } from 'node:path';

// Run #255 (D-20261205-01, Life OS WORKER request): the lawyer package goes out
// Sunday 2026-12-06. Since PRs #347/#348 the platform fee IS shown as its own
// itemised line before payment (staging app) — the package's Q3 fact ("not an
// itemised line before payment", PR-#346-era) went stale under it, and Q3 also
// cited a nonexistent file (`apps/api/src/modules/matches/match-pricing.ts`:
// the server rule is `calculatePricePerPlayer` in matches.service.ts). The
// brief cited `apps/player-pwa/src/lib/pricing.ts`, which is also wrong (the
// real file is `src/lib/match-pricing.ts`). These pins keep the fee facts AND
// every cited file path truthful — a prose revert cannot silently reintroduce
// the stale claims.

const REPO = resolve(__dirname, '..', '..', '..');
const read = (p: string) => readFileSync(resolve(REPO, p), 'utf-8');
const QUESTIONS = read('docs/legal/lawyer-package/questions.md');
const BRIEF = read('docs/legal/lawyer-brief.md');

// Longest-first alternation so `foo.tsx` is not cut to `foo.ts`.
const CITED_PATH = /apps\/[A-Za-z0-9/._-]+?\.(?:tsx|ts|mjs|json)/g;

describe('lawyer docs fee truth (run #255, D-20261205-01)', () => {
  it('Q3 states the itemised fee line is live on staging (not bundled-only)', () => {
    expect(QUESTIONS).toContain('itemised line before payment');
    expect(QUESTIONS).toContain('calculatePricePerPlayer');
    expect(QUESTIONS).toContain('platform_margin_sar');
    // Production honesty: staging-only until the next production release.
    expect(QUESTIONS).toContain('next production release');
  });

  it('Q3 no longer carries the PR-#346-era stale claims', () => {
    expect(QUESTIONS).not.toContain('not an itemised line before payment');
    expect(QUESTIONS).not.toContain('apps/api/src/modules/matches/match-pricing.ts');
  });

  it('lawyer-brief fee bullet mirrors the same truth', () => {
    expect(BRIEF).toContain('match-pricing.ts'); // real PWA pricing file
    expect(BRIEF).toContain('itemised');
    expect(BRIEF).toContain('next production release');
    expect(BRIEF).not.toContain('embedded in pricing');
    expect(BRIEF).not.toContain('apps/player-pwa/src/lib/pricing.ts');
  });

  it('every apps/ file path cited in either doc exists on disk', () => {
    for (const [label, text] of [
      ['questions.md', QUESTIONS],
      ['lawyer-brief.md', BRIEF],
    ] as const) {
      const paths = [...new Set(text.match(CITED_PATH) ?? [])];
      expect(paths.length, `${label} should cite at least one path`).toBeGreaterThan(0);
      for (const p of paths) {
        expect(
          existsSync(resolve(REPO, p)),
          `${label} cites nonexistent path: ${p}`,
        ).toBe(true);
      }
    }
  });
});
