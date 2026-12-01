import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import en from '@/messages/en.json';
import ar from '@/messages/ar.json';

/**
 * D-20261201-01 (run #247): the public support address lives in exactly ONE
 * definition (apps/player-pwa/src/lib/support-contact.ts). Every user-facing
 * paragraph interpolates it via the `{email}` ICU placeholder; the contact
 * page imports the constant for its mailto CTA. Swapping the address
 * (koralink.sa is not registered yet, D-20261124-04) must stay a single edit
 * — this census tripwire fails the moment a literal reappears anywhere else.
 */

// jsdom tests have no __dirname — resolve from this spec's module URL
// (spec lives in test/lib/, so the app root is two levels up).
// fileURLToPath (not raw pathname): survives spaces/%20/Windows-drive paths.
const SRC = join(dirname(fileURLToPath(import.meta.url)), '..', '..', 'src');

function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (statSync(p).isDirectory()) walk(p, acc);
    else if (/\.(tsx?|json)$/.test(e.name)) acc.push(p);
  }
  return acc;
}

const CONTACT_CONST = join(SRC, 'lib', 'support-contact.ts');

const EMAIL_KEYS: Array<[string, string]> = [
  ['legal', 'privacyControllerBody2'],
  ['legal', 'privacyRightsIntro'],
  ['legal', 'privacyContactBody1'],
  ['legal', 'termsContactBody1'],
  ['contact', 'supportBody2'],
  ['contact', 'pdplBody1'],
];

describe('support contact address is defined exactly once (D-20261201-01)', () => {
  it('exactly one literal address in the whole PWA src tree — the constant file', () => {
    const hits: string[] = [];
    for (const f of walk(SRC)) {
      const txt = readFileSync(f, 'utf8');
      if (txt.includes('hello@koralink.sa')) hits.push(f);
    }
    expect(hits).toEqual([CONTACT_CONST]);
  });

  it('constant file exports SUPPORT_EMAIL', () => {
    const src = readFileSync(CONTACT_CONST, 'utf8');
    expect(src).toMatch(/export const SUPPORT_EMAIL = '/);
  });

  it('all 6 email paragraphs interpolate {email} (EN+AR), no literals', () => {
    for (const [ns, key] of EMAIL_KEYS) {
      for (const [name, msgs] of [
        ['en', en],
        ['ar', ar],
      ] as const) {
        const val = (msgs as unknown as Record<string, Record<string, string>>)[ns]?.[key];
        expect(val, `${name}.${ns}.${key} missing`).toBeTruthy();
        expect(val).toContain('{email}');
        expect(val).not.toContain('hello@');
      }
    }
  });

  it('contact page imports the constant and uses it for the mailto CTA', () => {
    const page = readFileSync(join(SRC, 'app', '[locale]', 'contact', 'page.tsx'), 'utf8');
    expect(page).toContain("from '@/lib/support-contact'");
    expect(page).toContain('mailto:${SUPPORT_EMAIL}');
    expect(page).not.toContain('hello@koralink.sa');
  });
});
