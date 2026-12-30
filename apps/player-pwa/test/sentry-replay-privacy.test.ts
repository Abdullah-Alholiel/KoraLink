import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

/**
 * t_21195f09 (owner P1 observability, PDPL): Session Replay privacy guard.
 *
 * The player PWA records 5% of sessions to Sentry. With `maskAllText: false`
 * and `blockAllMedia: false` every name, phone number and chat text a player
 * types ships to Sentry as READABLE replay content — a PDPL problem. This
 * tripwire fails the build if either flag flips back to false, if the replay
 * integration is wired without the flags at all, or if the file loses the
 * init block shape these assertions are written against.
 *
 * Reads the SOURCE (same technique as csp-config.test.ts): the config module
 * imports @sentry/nextjs at top level, which vitest cannot load directly.
 */

const ROOT = resolve(__dirname, '..');
const configPath = resolve(ROOT, 'sentry.client.config.ts');
const source = readFileSync(configPath, 'utf8');

describe('Sentry Session Replay privacy (t_21195f09 PDPL guard)', () => {
  it('maskAllText is true', () => {
    expect(source).toMatch(/maskAllText:\s*true/);
    expect(source).not.toMatch(/maskAllText:\s*false/);
  });

  it('blockAllMedia is true', () => {
    expect(source).toMatch(/blockAllMedia:\s*true/);
    expect(source).not.toMatch(/blockAllMedia:\s*false/);
  });

  it('the flags sit INSIDE the replayIntegration call (not a stray object)', () => {
    const integrationIdx = source.indexOf('replayIntegration(');
    expect(integrationIdx).toBeGreaterThan(-1);
    const afterIntegration = source.slice(integrationIdx);
    expect(afterIntegration).toMatch(/maskAllText:\s*true/);
    expect(afterIntegration).toMatch(/blockAllMedia:\s*true/);
  });

  it('replay integration stays wired (removing it must be a conscious PDPL decision, not an accident)', () => {
    expect(source).toContain('replaysSessionSampleRate');
    expect(source).toContain('replayIntegration(');
  });

  it('release stamping survives (errors must keep mapping to the build commit)', () => {
    expect(source).toMatch(/\.\.\.\(release\s*\?\s*\{\s*release\s*\}\s*:\s*\{\}\)/);
  });
});
