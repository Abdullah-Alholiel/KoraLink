import { readFileSync } from 'fs';
import { join } from 'path';
import { describe, expect, it } from 'vitest';

/**
 * P2-417c (run #241): the audit log's free-text ACTOR search. Source-grep
 * tripwire (same style as the census tests): the page must label its actor
 * input with the hq.filterByActor key, send it as the `actor` query param,
 * and both locales must carry the key.
 */
const ROOT = join(__dirname, '..', 'src');
const PAGE = readFileSync(join(ROOT, 'app', '(dashboard)', 'audit', 'page.tsx'), 'utf8');
const EN = JSON.parse(readFileSync(join(ROOT, 'messages', 'en.json'), 'utf8'));
const AR = JSON.parse(readFileSync(join(ROOT, 'messages', 'ar.json'), 'utf8'));

describe('audit actor filter (P2-417c)', () => {
  it('audit page references the hq.filterByActor i18n key for label + placeholder', () => {
    expect(PAGE).toContain("aria-label={t('filterByActor')}");
    expect(PAGE).toContain("placeholder={t('filterByActor')}");
  });

  it('sends the debounced actor term as the `actor` query param', () => {
    expect(PAGE).toContain("if (actorQuery) qs.set('actor', actorQuery);");
    expect(PAGE).toMatch(/setTimeout\(\(\) => setActorQuery\(actor\), 300\)/);
  });

  it('both locales define hq.filterByActor', () => {
    expect(EN.hq.filterByActor).toBe('Search by actor');
    expect(typeof AR.hq.filterByActor).toBe('string');
    expect(AR.hq.filterByActor.length).toBeGreaterThan(0);
  });
});
