import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * P2-499 — admin proactive offline guards (census + idiom tripwires).
 *
 * P2-412 already gates WRITE submits at the apiFetch choke-point (typed
 * ApiError 'OFFLINE' → classifier 'offline' bucket). This spec pins the
 * PROACTIVE affordance layer (run #286): every file that issues a mutating
 * api.* call must mount the useOnline hook, and this run's 9 surfaces must
 * carry the disabled+title+aria-disabled idiom so an offline tap is visibly
 * disabled BEFORE the attempt (broadcasts-page pattern, P2-459).
 *
 * Copy comes from common.offlineActionTitle (EN+AR parity asserted) — no new
 * i18n keys were added by P2-499.
 */

const ROOT = join(__dirname, '..', '..', '..');
const SRC = join(ROOT, 'apps', 'admin', 'src');

/** Minimal recursive walk (no fs.promises glob dependency in vitest node env). */
function walk(dir: string, acc: string[] = []): string[] {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    const st = statSync(p);
    if (st.isDirectory()) walk(p, acc);
    else if (/\.(tsx?|ts)$/.test(e)) acc.push(p);
  }
  return acc;
}

const MUTATING_RE = /api\.(post|patch|put|delete)\(/;
// Census scope = UI surfaces (.tsx pages/components) — the layer where the
// proactive affordance lives. Non-UI .ts modules (lib senders, telemetry,
// module-level posters) are deliberately EXCLUDED (PR-Agent #412 r1): they
// have no buttons to disable, and demanding useOnline there would be noise.
// Runtime safety for EVERY write (including wrapper-routed or non-UI) is
// belt-2, the apiFetch choke-point (P2-412) — this census pins the UI
// affordance invariant, not a security boundary.
const srcFiles = walk(SRC).filter((f) => /\.tsx$/.test(f));
const mutators = srcFiles.filter((f) => MUTATING_RE.test(readFileSync(f, 'utf8')));

describe('P2-499 census: every mutating admin file mounts useOnline', () => {
  it('the mutating census is non-empty (tripwire self-check)', () => {
    expect(mutators.length).toBeGreaterThanOrEqual(15);
  });

  it.each(mutators.map((f) => [f.replace(SRC + '/', ''), f] as const))(
    '%s imports use-online',
    (_label, file) => {
      const src = readFileSync(file, 'utf8');
      expect(src).toContain("from '@/lib/use-online'");
    },
  );
});

describe('P2-499 idiom: this run\u2019s 9 surfaces disable actions while offline', () => {
  const surfaces = [
    'app/(dashboard)/matches/page.tsx',
    'app/(dashboard)/pitches/page.tsx',
    'app/(dashboard)/settings/page.tsx',
    'app/(dashboard)/partner/settings/page.tsx',
    'components/MatchEditDrawer.tsx',
    'components/PitchFormDrawer.tsx',
    'components/VenueFormDrawer.tsx',
    'components/VenueTransferDrawer.tsx',
    'components/SlotManager.tsx',
  ];

  it.each(surfaces.map((s) => ['apps/admin/src/' + s, join(SRC, s)] as const))(
    '%s carries the offline-disabled idiom',
    (_label, file) => {
      const src = readFileSync(file, 'utf8');
      expect(src).toContain('!online');
      expect(src).toContain("tc('offlineActionTitle')");
      expect(src).toContain('aria-disabled={!online}');
    },
  );

  it('broadcasts reference pattern still intact (the idiom\u2019s source)', () => {
    const src = readFileSync(join(SRC, 'app', '(dashboard)', 'broadcasts', 'page.tsx'), 'utf8');
    expect(src).toContain('useOnline');
    expect(src).toContain('canSend');
  });
});

describe('P2-499 copy parity', () => {
  const en = JSON.parse(readFileSync(join(SRC, 'messages', 'en.json'), 'utf8')) as {
    common: Record<string, string>;
    errors: Record<string, string>;
  };
  const ar = JSON.parse(readFileSync(join(SRC, 'messages', 'ar.json'), 'utf8')) as {
    common: Record<string, string>;
    errors: Record<string, string>;
  };

  it('common.offlineActionTitle exists in BOTH locales (non-empty)', () => {
    expect(en.common.offlineActionTitle.trim()).not.toBe('');
    expect(ar.common.offlineActionTitle.trim()).not.toBe('');
  });

  it('errors.offline (the fallback copy) stays in EN/AR parity', () => {
    expect(en.errors.offline.trim()).not.toBe('');
    expect(ar.errors.offline.trim()).not.toBe('');
  });
});
