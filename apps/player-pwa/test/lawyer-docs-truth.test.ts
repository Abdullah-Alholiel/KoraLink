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

// Run #261 (D-20261208-03, Life OS WORKER request): the package now carries the
// calendar feed + consent record facts, and the object-storage location is
// flagged UNVERIFIED (storage is staging-only; prod has no S3 keys). These pins
// keep those facts truthful — a prose revert cannot silently reintroduce an
// unqualified storage claim or drop the new engineering facts.
describe('lawyer docs D-20261208-03 truth (run #261)', () => {
  const PACKAGE_README = read('docs/legal/lawyer-package/README.md');
  const PROCESSORS = read('docs/legal/lawyer-package/processors-and-transfers.md');

  it('README carries the calendar-feed + consent-record engineering facts', () => {
    expect(PACKAGE_README).toContain('Opt-in calendar feed');
    expect(PACKAGE_README).toContain('Signup consent record');
    expect(PACKAGE_README).toContain('migration 0065');
    expect(PACKAGE_README).toContain('migration 0063');
    // The feed dies with the account (PR #361 privacy guards).
    expect(PACKAGE_README).toContain('dies with the account');
  });

  it('object-storage location is flagged UNVERIFIED, never stated as settled fact', () => {
    expect(PROCESSORS).toContain('UNVERIFIED');
    expect(PACKAGE_README).toContain('UNVERIFIED');
    expect(QUESTIONS).toContain('UNVERIFIED');
    // The authored docs must not carry an unflagged co-location claim.
    expect(PROCESSORS).not.toContain('Object storage (avatars, venue photos, dispute evidence) | **Riyadh, KSA** — same VPS |');
    expect(QUESTIONS).toContain('staging-only today');
    // PR-Agent #362 r1: the exact-string ban above could be evaded by a
    // REWORDED unqualified co-location row. Assert positively, row-scoped:
    // whichever table row mentions object storage MUST carry the flag.
    const storageRow = PROCESSORS
      .split('\n')
      .find((l) => l.includes('| Object storage ('));
    expect(storageRow, 'processors table must keep an Object storage row').toBeDefined();
    expect(storageRow).toContain('UNVERIFIED');
    const qRow = QUESTIONS
      .split('\n')
      .find((l) => l.includes('| Object storage location |'));
    expect(qRow, 'questions appendix must keep the storage row').toBeDefined();
    expect(qRow).toContain('UNVERIFIED');
  });
});

// Run #265 (D-20261210-02, Life OS WORKER request): pre-send truth fixes for the
// Sunday lawyer email. The cover email claimed production object storage runs in
// Riyadh (only staging is verified; prod uploads are OFF), the product paragraph
// implied real card charges (launch is a SANDBOX-ONLY beta, D-20261114-03), and
// the brief's refresh note still said "8 questions" (there are 9). These pins
// keep the send-copy truthful — a revert cannot silently restate an unqualified
// storage claim or drop the beta framing.
describe('lawyer docs D-20261210-02 send-truth (run #265)', () => {
  const COVER = read('docs/legal/lawyer-package/cover-email.en.md');

  it('cover email qualifies the object-storage claim (never states it as settled prod fact)', () => {
    // The qualified caveat is present...
    expect(COVER).toContain('production media storage is not yet');
    expect(COVER).toContain('UNVERIFIED');
    // ...and NO unqualified storage-in-Riyadh claim survives in any wrapping:
    // normalize whitespace, then ban the claim pattern itself (PR-Agent r1:
    // a wrap-bound exact ban misses reworded/rewrapped variants).
    const flat = COVER.replace(/\s+/g, ' ');
    expect(flat).not.toContain('object storage run on our own infrastructure in Riyadh');
    // The remaining storage mention must carry the flag on the same line.
    const storageLine = COVER.split('\n').find((l) => l.includes('processors table, flagged UNVERIFIED'));
    expect(storageLine, 'cover email must keep the flagged-storage line').toBeDefined();
  });

  it('cover email frames card top-up as the sandbox-only beta (D-20261114-03), not live charges', () => {
    expect(COVER).toContain('sandbox-only beta');
    expect(COVER).toContain('test money');
  });

  it('attachment list matches the folder contents (brief ships alongside the package)', () => {
    const listed = [...COVER.matchAll(/`([A-Za-z0-9._-]+\.md)`/g)].map((m) => m[1]);
    expect(listed.length).toBeGreaterThan(0);
    for (const name of listed) {
      expect(
        existsSync(resolve(REPO, 'docs/legal', name)) ||
          existsSync(resolve(REPO, 'docs/legal/lawyer-package', name)),
        `cover email lists a file that does not exist: ${name}`,
      ).toBe(true);
    }
    // The folder-vs-brief split is stated so the lawyer is never confused.
    expect(COVER).toContain('lawyer-brief.md');
  });

  it('brief states the 9-question count (never the stale 8)', () => {
    expect(BRIEF).toContain('the 9 questions');
    expect(BRIEF).not.toContain('the 8 questions');
  });

  it('brief marks media storage staging-only (UNVERIFIED for production)', () => {
    const row = BRIEF.split('\n').find((l) => l.includes('| SeaweedFS |'));
    expect(row, 'brief must keep the SeaweedFS row').toBeDefined();
    expect(row).toContain('STAGING-ONLY');
    expect(BRIEF).toContain('staging-only today');
  });
});
