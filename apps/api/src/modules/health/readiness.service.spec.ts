import { Test } from '@nestjs/testing';
import type { ConfigService } from '@nestjs/config';
import type { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { ReadinessService, READINESS_QUERY_TIMEOUT_MS } from './readiness.service';
import * as schema from '../../database/schema';

/**
 * t_21195f09: ReadinessService — the SELECT 1 + 2s wall-clock race.
 *
 * The controller spec pins the HTTP contract; THIS spec pins the race:
 * - a resolving query → ok, no matter how the driver resolves;
 * - a rejecting query → ok:false, detail 'unreachable';
 * - a HANGING query (the wedged-pool case) → ok:false detail 'timeout'
 *   after ~READINESS_QUERY_TIMEOUT_MS — real timers, so the assertion is
 *   the wall clock itself;
 * - never throws.
 */

type ExecFn = (query: unknown) => Promise<unknown>;

const makeDb = (exec: ExecFn) => ({ execute: exec }) as unknown as PostgresJsDatabase<typeof schema>;

const makeConfig = (env: Record<string, string> = {}) =>
  ({ get: (key: string) => env[key] }) as unknown as ConfigService;

describe('ReadinessService (t_21195f09)', () => {
  it('SELECT 1 resolves → { ok: true } with no detail', async () => {
    const svc = new ReadinessService(
      makeDb(() => Promise.resolve([{ '?column?': 1 }])),
      makeConfig(),
    );
    await expect(svc.checkDatabase()).resolves.toEqual({ ok: true });
  });

  it('SELECT 1 rejects (bad auth, dead DB) → { ok:false, detail:"unreachable" }', async () => {
    const svc = new ReadinessService(
      makeDb(() => Promise.reject(new Error('password authentication failed'))),
      makeConfig(),
    );
    const result = await svc.checkDatabase();
    expect(result.ok).toBe(false);
    expect(result.detail).toBe('unreachable');
    // Classifier only — the driver message must NOT ride back.
    expect(JSON.stringify(result)).not.toContain('password');
  });

  it('hanging query → timeout classification after the 2s wall clock (real timers)', async () => {
    const svc = new ReadinessService(
      makeDb(() => new Promise(() => undefined)), // never settles
      makeConfig(),
    );
    const started = Date.now();
    const result = await svc.checkDatabase();
    const elapsed = Date.now() - started;
    expect(result).toEqual({ ok: false, detail: 'timeout' });
    // The race must fire at the declared cap, not the driver's own 10s
    // connect timeout — generous ±400ms for CI jitter.
    expect(elapsed).toBeGreaterThanOrEqual(READINESS_QUERY_TIMEOUT_MS - 100);
    expect(elapsed).toBeLessThan(READINESS_QUERY_TIMEOUT_MS + 400);
  }, 10_000);

  it('HEALTH_READY_TIMEOUT_MS overrides the cap (parsed per call)', async () => {
    const svc = new ReadinessService(
      makeDb(() => new Promise(() => undefined)),
      makeConfig({ HEALTH_READY_TIMEOUT_MS: '300' }),
    );
    const started = Date.now();
    const result = await svc.checkDatabase();
    expect(Date.now() - started).toBeLessThan(1_500);
    expect(result.detail).toBe('timeout');
  }, 10_000);

  it('garbage override falls back to the 2s default', async () => {
    const svc = new ReadinessService(
      makeDb(() => new Promise(() => undefined)),
      makeConfig({ HEALTH_READY_TIMEOUT_MS: 'not-a-number' }),
    );
    const started = Date.now();
    await svc.checkDatabase();
    expect(Date.now() - started).toBeGreaterThanOrEqual(READINESS_QUERY_TIMEOUT_MS - 100);
  }, 10_000);

  it('never rejects — a non-Error rejection still classifies as unreachable', async () => {
    const svc = new ReadinessService(makeDb(() => Promise.reject('string rejection')), makeConfig());
    await expect(svc.checkDatabase()).resolves.toEqual({ ok: false, detail: 'unreachable' });
  });
});
