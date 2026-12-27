import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P2-522 — admin mutation error-surfacing census (completes the P2-499 layer).
 *
 * P2-499 pinned the PROACTIVE offline affordance on every mutating surface;
 * Reviewer A (run #298) found the REACTIVE half missing on three pages
 * (pitches toggleActive, matches cancel, partner/settings submit): a bare
 * try/finally with NO catch — a failed PATCH/POST/PUT produced an unhandled
 * promise rejection, reset the busy spinner, and showed the operator nothing,
 * while every sibling surface classifies the failure via apiErrorToMessage
 * (the P2-451 venues pattern).
 *
 * Invariants pinned here:
 * 1. EVERY UI (.tsx) file that issues a mutating api.* call carries a catch
 *    (classified error state). Census scope = UI surfaces — non-UI .ts modules
 *    (lib senders, telemetry, fire-and-forget posters) are deliberately
 *    excluded (same rationale as P2-499 r1); runtime safety for those rides
 *    the apiFetch choke-point (P2-412).
 * 2. The three fixed surfaces keep the house idiom: apiErrorToMessage with a
 *    root translator, an error-state reset at call start, and a role="alert"
 *    render so screen readers announce the failure.
 * 3. Failure copy exists EN+AR — NO new i18n keys were added by P2-522
 *    (errors.failed / adminPitches.failed already carried truthful
 *    what+why+next copy in both locales).
 */

const ROOT = join(__dirname, '..', '..', '..');
const SRC = join(ROOT, 'apps', 'admin', 'src');

/** Minimal recursive walk (no fs.promises glob dependency in vitest node env). */
function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (/\.tsx$/.test(e)) acc.push(p);
  }
  return acc;
}

const MUTATING_RE = /api\.(post|patch|put|delete)\(/;

const mutators = walk(SRC).filter((f) => MUTATING_RE.test(readFileSync(f, 'utf8')));

describe('P2-522 admin mutation error-surfacing', () => {
  it('census finds the mutating UI surfaces (>= 18 files)', () => {
    expect(mutators.length).toBeGreaterThanOrEqual(18);
  });

  it('every mutating UI file carries a catch (classified error state)', () => {
    // P2-522 r1+r2 (PR-Agent MINORs): the real control-flow shapes —
    // `} catch (` / `} catch {` (optional binding) AND promise-chained
    // `.catch(` / `.catch({` — none satisfiable by a comment alone.
    // r3 DISPOSITION (accepted limitation, recorded deliberately): the census
    // pins the FILE-LEVEL defect signature (no catch anywhere = the bare
    // try/finally class this row fixed). A file with an unrelated catch plus a
    // bare mutation call would slip — AST-grade per-call-site verification
    // needs a parser dependency and is deliberately out of scope; the
    // per-surface idiom pins below + PR review cover the actual bug sites.
    const CATCH_RE = /}\s*catch\s*[({]|\.\s*catch\s*[({]/;
    const bare = mutators.filter((f) => !CATCH_RE.test(readFileSync(f, 'utf8')));
    expect(bare).toEqual([]);
  });

  it.each([
    'app/(dashboard)/pitches/page.tsx',
    'app/(dashboard)/matches/page.tsx',
    'app/(dashboard)/partner/settings/page.tsx',
  ])('%s keeps the P2-522 idiom (apiErrorToMessage + reset + role=alert)', (rel) => {
    const src = readFileSync(join(SRC, rel), 'utf8');
    expect(src).toContain('apiErrorToMessage');
    expect(src).toMatch(/role="alert"/);
    expect(src).toMatch(/set(Action|Save)Error\(null\)/);
  });

  it('failure copy exists EN+AR (no new i18n keys added by P2-522)', () => {
    const en = JSON.parse(readFileSync(join(SRC, 'messages', 'en.json'), 'utf8')) as {
      errors: { failed: string };
      adminPitches: { failed: string };
    };
    const ar = JSON.parse(readFileSync(join(SRC, 'messages', 'ar.json'), 'utf8')) as {
      errors: { failed: string };
      adminPitches: { failed: string };
    };
    expect(en.errors.failed).toContain('no changes were saved');
    expect(ar.errors.failed).toContain('لم تُحفظ أي تغييرات');
    expect(en.adminPitches.failed.length).toBeGreaterThan(0);
    expect(ar.adminPitches.failed.length).toBeGreaterThan(0);
  });
});
