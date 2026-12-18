import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { Logger } from '@nestjs/common';
import { HeartbeatService, HEARTBEAT_JOBS } from './heartbeat.service';
import type { ConfigService } from '@nestjs/config';

/**
 * t_21195f09 (owner P1 observability): HeartbeatService contract specs.
 *
 * Pins the four properties the outside-monitor model depends on:
 * 1. no env set → NO outgoing request (staging/dev must never phone home);
 * 2. set env → exactly one GET to that exact URL;
 * 3. fired on success only is the CALLERS' duty (documented) — here we pin
 *    that fire() itself is outcome-transparent (boolean) and never rejects;
 * 4. monitor failure is swallowed (no throw) — a dead monitor must never
 *    fail the cron it reports on.
 */

const makeConfig = (env: Record<string, string>) =>
  ({
    get: (key: string) => env[key],
  }) as unknown as ConfigService;

describe('HeartbeatService (t_21195f09)', () => {
  let fetchMock: jest.SpyInstance;

  beforeEach(() => {
    fetchMock = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 200 }));
  });

  afterEach(() => {
    fetchMock.mockRestore();
  });

  it('no env set → no outgoing request, fire() resolves false', async () => {
    const svc = new HeartbeatService(makeConfig({}));
    await expect(svc.fire('WALLET_RECONCILE')).resolves.toBe(false);
    for (const job of HEARTBEAT_JOBS) {
      await expect(svc.fire(job)).resolves.toBe(false);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('blank/whitespace env → treated as unset (no request)', async () => {
    const svc = new HeartbeatService(makeConfig({ HEARTBEAT_URL_POTM_FINALIZE: '   ' }));
    await expect(svc.fire('POTM_FINALIZE')).resolves.toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(HEARTBEAT_JOBS)('set env for %s → exactly one GET to the exact URL', async (job) => {
    const url = `https://hc-ping.com/${job.toLowerCase()}-uuid`;
    const svc = new HeartbeatService(makeConfig({ [`HEARTBEAT_URL_${job}`]: url }));
    await expect(svc.fire(job)).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, init] = fetchMock.mock.calls[0];
    expect(calledUrl).toBe(url);
    expect(init.method).toBe('GET');
    expect(init.keepalive).toBe(false);
    expect(init.signal).toBeDefined();
  });

  it('env lookup is per-call (ConfigService consulted every fire)', async () => {
    const get = jest.fn();
    const svc = new HeartbeatService({ get } as unknown as ConfigService);
    get.mockReturnValueOnce(undefined).mockReturnValueOnce('https://hc-ping.com/late');
    await expect(svc.fire('PUSH_SWEEP')).resolves.toBe(false);
    await expect(svc.fire('PUSH_SWEEP')).resolves.toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('non-2xx monitor answer → warn, resolves false, never throws', async () => {
    // P2-495 (run #281): logging moved console.warn → Nest Logger (Pino/journald).
    // Nest Logger writes to process.stdout/stderr directly, so the spy rides
    // Logger.prototype.warn, not console.
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(new Response(null, { status: 500 }));
    const svc = new HeartbeatService(makeConfig({ HEARTBEAT_URL_WALLET_RECONCILE: 'https://hc-ping.com/x' }));
    await expect(svc.fire('WALLET_RECONCILE')).resolves.toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    // The URL itself must never be logged (only the job name + status).
    expect(warnSpy.mock.calls[0][0]).not.toContain('hc-ping.com');
    warnSpy.mockRestore();
  });

  it('rejected fetch (dead monitor / timeout) → warn, resolves false, never throws', async () => {
    const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    fetchMock.mockRejectedValue(new Error('getaddrinfo ENOTFOUND'));
    const svc = new HeartbeatService(makeConfig({ HEARTBEAT_URL_PUSH_SWEEP: 'https://hc-ping.com/y' }));
    await expect(svc.fire('PUSH_SWEEP')).resolves.toBe(false);
    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(warnSpy.mock.calls[0][0]).not.toContain('hc-ping.com');
    warnSpy.mockRestore();
  });

  // P2-495 (run #281) source tripwire: the service must never regress to
  // console.* — that bypasses Pino structured logging, so heartbeat failures
  // vanish from journald error scans (Phase 1.6 discipline).
  it('P2-495: source has no console.* — logging goes through the Nest Logger', () => {
    const src = readFileSync(join(__dirname, 'heartbeat.service.ts'), 'utf8');
    expect(src).not.toMatch(/console\.(log|warn|error|info)/);
    expect(src).toContain('new Logger(HeartbeatService.name)');
    expect(src).toContain('this.logger.warn(');
  });

  it('urlFor trims and returns undefined on empty (never a truthy blank)', () => {
    const svc = new HeartbeatService(
      makeConfig({ HEARTBEAT_URL_MATCH_AUTOCOMPLETE: '  https://hc-ping.com/z  ' }),
    );
    expect(svc.urlFor('MATCH_AUTOCOMPLETE')).toBe('https://hc-ping.com/z');
    expect(svc.urlFor('WALLET_RECONCILE')).toBeUndefined();
  });
});
