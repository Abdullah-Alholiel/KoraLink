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

  // 2026-12-18 (D-20261207-03, owner-delegated session): production storage is
  // now VERIFIED live on the Riyadh VPS (release/v4, 2026-12-16; checked
  // 2026-12-18 via docker inspect + instance metadata). The pins flip from
  // "must say UNVERIFIED" to "must carry the dated VERIFIED stamp, and the
  // stale staging-only / no-keys claim must never come back".
  it('object-storage location carries the dated VERIFIED stamp, row-scoped', () => {
    const storageRow = PROCESSORS
      .split('\n')
      .find((l) => l.includes('| Object storage ('));
    expect(storageRow, 'processors table must keep an Object storage row').toBeDefined();
    expect(storageRow).toContain('VERIFIED 2026-12-18');
    expect(storageRow).toContain('avatar uploads are switched off');
    const qRow = QUESTIONS
      .split('\n')
      .find((l) => l.includes('| Object storage location |'));
    expect(qRow, 'questions appendix must keep the storage row').toBeDefined();
    expect(qRow).toContain('VERIFIED 2026-12-18');
    expect(PACKAGE_README).toContain('VERIFIED on production 2026-12-18');
    // The stale claim (true only before the v4 release) must not resurface.
    for (const [label, doc] of [['processors', PROCESSORS], ['questions', QUESTIONS], ['README', PACKAGE_README]] as const) {
      const flat = doc.replace(/\s+/g, ' ');
      expect(flat, `${label} restates the stale no-S3-keys claim`).not.toContain('production carries no S3 keys');
      expect(flat, `${label} restates the stale staging-only claim`).not.toContain('staging-only today');
    }
  });

  it('contact address is flagged PENDING (koralink.sa not registered), never assumed live', () => {
    expect(PACKAGE_README).toContain('`koralink.sa` is not');
    expect(QUESTIONS).toContain('domain `koralink.sa` is not registered');
    expect(PROCESSORS).toContain('is not registered');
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

  // 2026-12-18 refresh: prod storage verified (D-20261207-03), free invite beta
  // (D-20261204-04), 10 questions, contact domain unregistered.
  it('cover email states verified prod media storage and never the stale "not switched on" caveat', () => {
    const flat = COVER.replace(/\s+/g, ' ');
    expect(flat).toContain('database and uploaded media (venue photos, chat photos, dispute evidence) run on our own infrastructure in Riyadh');
    expect(flat).not.toContain('production media storage is not yet');
    expect(flat).toContain('An encrypted offsite copy of the uploaded media');
    // never claim the PROD media copy is already nightly (timer not installed 2026-12-18)
    expect(flat).not.toContain('nightly encrypted offsite backup of the database and of the uploaded media');
  });

  it('cover email frames the launch as a free invite beta with no money through the app', () => {
    const flat = COVER.replace(/\s+/g, ' ');
    expect(flat).toContain('free, invite-only beta');
    expect(flat).toContain('no real money moves through the app');
    expect(flat).toContain('venues are paid directly outside the app');
  });

  it('cover email flags the contact address as not live and lists the four fill-in fields up top', () => {
    const flat = COVER.replace(/\s+/g, ' ');
    expect(flat).toContain('that domain is not registered yet');
    const head = COVER.split('---')[0];
    for (const f of ['[Lawyer name]', '[Your name]', '[Email]', '[Phone]']) {
      expect(head, `fill-in field ${f} listed before the email body`).toContain(f);
    }
  });

  it('question count in the send copy matches questions.md', () => {
    const n = (QUESTIONS.match(/^## Q\d+/gm) ?? []).length;
    expect(n).toBe(10);
    expect(COVER).toContain(`${n} questions`);
    expect(COVER).not.toContain('9 questions');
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

  it('brief carries the current 10-question count in its latest refresh note', () => {
    expect(BRIEF).toContain('**10 questions**');
    expect(BRIEF).not.toContain('the 8 questions');
  });

  it('brief marks media storage VERIFIED on production (2026-12-18)', () => {
    const row = BRIEF.split('\n').find((l) => l.includes('| SeaweedFS |'));
    expect(row, 'brief must keep the SeaweedFS row').toBeDefined();
    expect(row).toContain('VERIFIED on production 2026-12-18');
    expect(row).not.toContain('STAGING-ONLY');
  });
});
