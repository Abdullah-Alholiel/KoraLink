/**
 * P2-473 (run #274): pagination query-param parse guard.
 *
 * Bare `parseInt(x, 10)` on an `@Query()` string returns NaN for junk
 * (`?perPage=abc`); the service clamps (`Math.max(1, NaN)`) stay NaN and
 * `LIMIT NaN` reaches PostgreSQL as a SQL syntax error → HTTP 500. Junk
 * query params must fall back to the endpoint default (clean 200), never
 * 500 — the users.controller.ts:96-97 house pattern.
 *
 * Two layers pinned here: (1) the helper's contract table, (2) SOURCE
 * tripwires on the two controllers that had the bare pattern, so a
 * reintroduction fails CI instead of shipping a 500 (P2-464 pin style).
 */
import * as fs from 'fs';
import * as path from 'path';
import { parseIntParam } from './parse-int-param';

describe('parseIntParam contract', () => {
  it('ABSENT param → fallback (caller keeps its own documented default)', () => {
    expect(parseIntParam(undefined, 1)).toBe(1);
    expect(parseIntParam(undefined, 20)).toBe(20);
    expect(parseIntParam(undefined, 30)).toBe(30);
  });

  it('JUNK value → fallback, never NaN (the 500 class)', () => {
    expect(parseIntParam('abc', 1)).toBe(1);
    expect(parseIntParam('', 20)).toBe(20); // parseInt('') = NaN
    expect(parseIntParam('abc', 30)).toBe(30);
  });

  it("partial-numeric prefixes parse (parseInt semantics preserved: '12abc' → 12)", () => {
    // parseInt does NOT reject trailing junk — only full-NaN results fall
    // back. This matches the house `|| 1` pattern's observable behavior
    // ('12abc' || 1 → 12) — the fix is NaN-shaped, not a strict validator.
    expect(parseIntParam('12abc', 1)).toBe(12);
    expect(parseIntParam('3x', 20)).toBe(3);
  });

  it('VALID value → the number (0 and negatives pass through; service clamps)', () => {
    expect(parseIntParam('2', 1)).toBe(2);
    expect(parseIntParam('0', 20)).toBe(0); // service Math.max(1, 0) → 1, as before
    expect(parseIntParam('-5', 30)).toBe(-5); // clamped by the service, as before
  });

  it('fractional values truncate (parseInt semantics, unchanged from before)', () => {
    expect(parseIntParam('2.9', 1)).toBe(2);
  });
});

describe('P2-473 source tripwires (no bare parseInt on pagination params)', () => {
  const read = (rel: string) =>
    fs.readFileSync(path.resolve(__dirname, rel), 'utf8');

  it('activities.controller.ts routes page/perPage through parseIntParam (both endpoints)', () => {
    const src = read('../../modules/activities/activities.controller.ts');
    expect(src).toContain('parseIntParam(page, 1)');
    expect(src).toContain('parseIntParam(perPage, 20)');
    // The bare pattern (NaN → LIMIT NaN → 500) must never come back.
    expect(src).not.toMatch(/parseInt\(page, 10\)/);
    expect(src).not.toMatch(/parseInt\(perPage, 10\)/);
  });

  it('conversations.controller.ts routes listMessages page/perPage through parseIntParam', () => {
    const src = read('../../modules/conversations/conversations.controller.ts');
    expect(src).toContain('parseIntParam(page, 1)');
    expect(src).toContain('parseIntParam(perPage, 30)');
    expect(src).not.toMatch(/parseInt\(page, 10\)/);
    expect(src).not.toMatch(/parseInt\(perPage, 10\)/);
  });
});
