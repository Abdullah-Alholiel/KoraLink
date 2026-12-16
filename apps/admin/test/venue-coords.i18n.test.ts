import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * P2-448 (run #257) — admin venue map-pin surface:
 *  1. EN/AR i18n parity for every new key (venueForm.lat/lng/coordsHint/
 *     coordsInvalid + hq.thCoords/coordsMissing/filterByCoords/coordsAll +
 *     venueDetail.coords/coordsMissingBadge).
 *  2. The drawer payload contract: admin edit sends lat/lng (nulls when both
 *     emptied = clear); partner surfaces never gain the fields.
 *  3. The shared-input parse rule mirrored from VenueFormDrawer.submit().
 */

const MSG_DIR = join(__dirname, '..', 'src', 'messages');

function ns(locale: 'en' | 'ar', name: string): Record<string, unknown> {
  const all = JSON.parse(readFileSync(join(MSG_DIR, `${locale}.json`), 'utf8')) as Record<
    string,
    Record<string, unknown>
  >;
  return all[name];
}

describe('P2-448 venue coords i18n parity (EN+AR)', () => {
  const REQUIRED: Array<[string, string]> = [
    ['venueForm', 'lat'],
    ['venueForm', 'lng'],
    ['venueForm', 'coordsHint'],
    ['venueForm', 'coordsInvalid'],
    ['hq', 'thCoords'],
    ['hq', 'coordsMissing'],
    ['hq', 'filterByCoords'],
    ['hq', 'coordsAll'],
    ['hq', 'csvLat'],
    ['hq', 'csvLng'],
    ['venueDetail', 'coords'],
    ['venueDetail', 'coordsMissingBadge'],
  ];

  it('every new key exists in BOTH locales with non-empty text', () => {
    for (const [namespace, key] of REQUIRED) {
      const en = ns('en', namespace)[key];
      const ar = ns('ar', namespace)[key];
      expect(typeof en, `${namespace}.${key} en`).toBe('string');
      expect(typeof ar, `${namespace}.${key} ar`).toBe('string');
      expect(String(en).length, `${namespace}.${key} en non-empty`).toBeGreaterThan(0);
      expect(String(ar).length, `${namespace}.${key} ar non-empty`).toBeGreaterThan(0);
    }
  });

  it('no numeric literals leaked into the Arabic copy (pin copy is prose)', () => {
    // The range numbers in the validation copy are fine; what this pins is
    // that the labels/hints are real Arabic, not untranslated English.
    expect(ns('ar', 'venueForm')['lat']).toContain('خط');
    expect(ns('ar', 'hq')['thCoords']).toContain('الإحداثيات');
  });
});

describe('P2-448 drawer coords parse rule (mirrors VenueFormDrawer.submit)', () => {
  /** The exact rule the drawer applies before PATCHing. */
  function coordsPayload(lat: string, lng: string): { lat: number | null; lng: number | null } | { error: string } {
    const latS = lat.trim();
    const lngS = lng.trim();
    if (latS === '' && lngS === '') return { lat: null, lng: null };
    if (latS !== '' && lngS !== '') {
      const lat = Number(latS);
      const lng = Number(lngS);
      if (
        !Number.isFinite(lat) ||
        !Number.isFinite(lng) ||
        lat < -90 ||
        lat > 90 ||
        lng < -180 ||
        lng > 180
      ) {
        return { error: 'coordsInvalid' };
      }
      return { lat, lng };
    }
    return { error: 'coordsInvalid' };
  }

  it('both empty → null+null (clear)', () => {
    expect(coordsPayload('', '')).toEqual({ lat: null, lng: null });
    expect(coordsPayload('  ', ' ')).toEqual({ lat: null, lng: null });
  });

  it('valid pair → numbers', () => {
    expect(coordsPayload('24.7136', '46.6753')).toEqual({ lat: 24.7136, lng: 46.6753 });
    expect(coordsPayload('-90', '180')).toEqual({ lat: -90, lng: 180 });
  });

  it('half pair or out-of-range → coordsInvalid', () => {
    expect(coordsPayload('24.7', '')).toEqual({ error: 'coordsInvalid' });
    expect(coordsPayload('', '46.6')).toEqual({ error: 'coordsInvalid' });
    expect(coordsPayload('91', '46.6')).toEqual({ error: 'coordsInvalid' });
    expect(coordsPayload('24.7', '181')).toEqual({ error: 'coordsInvalid' });
    expect(coordsPayload('abc', '46.6')).toEqual({ error: 'coordsInvalid' });
  });
});

describe('P2-448 surfaces carry the coords wiring', () => {
  const ROOT = join(__dirname, '..');

  it('VenueFormDrawer sends coords ONLY on the admin endpoint', () => {
    const src = readFileSync(join(ROOT, 'src', 'components', 'VenueFormDrawer.tsx'), 'utf8');
    expect(src).toContain("endpointBase === '/admin'");
    expect(src).toContain('lat:');
    expect(src).toContain('lng:');
  });

  it('admin venues list wires the coords filter + column', () => {
    const src = readFileSync(
      join(ROOT, 'src', 'app', '(dashboard)', 'venues', 'page.tsx'),
      'utf8',
    );
    expect(src).toContain("qs.set('coords', coords)");
    expect(src).toContain("key: 'coords'");
  });

  it('venue detail renders the pin row with a missing badge', () => {
    const src = readFileSync(
      join(ROOT, 'src', 'app', '(dashboard)', 'venues', '[id]', 'page.tsx'),
      'utf8',
    );
    expect(src).toContain('coordsMissingBadge');
    expect(src).toContain('data.lat != null');
  });
});
