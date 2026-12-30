/**
 * t_21195f09 done-when proof: "with the DB stopped → /health/ready 503".
 *
 * The staging postgres container can't be stopped headless (approval wall),
 * so this rig proves the 503 leg in an ISOLATED in-process boot: the REAL
 * HealthController + REAL ReadinessService whose DB_CONNECTION points at a
 * port with no postgres (127.0.0.1:5499 — connection refused, the same
 * failure class a stopped DB produces: ECONNREFUSED → 'unreachable').
 * Exercised over REAL HTTP (Nest's express adapter listening on an ephemeral
 * port + fetch), not a direct method call — the status code is produced by
 * the actual res.status() path.
 *
 * Also proves the hanging-DB case (Neon cold start / wedged pool): the same
 * real service against a db.execute that never settles → 503 'timeout' after
 * the 2s wall clock.
 *
 * Mirrors the no-inbox browser-proof rig doctrine (skill §29): replicate the
 * real wiring, not a laxer stand-in.
 */
import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { HealthController } from './health.controller';
import { ReadinessService } from './readiness.service';
import { TurnstileService } from '../../common/captcha/turnstile.service';
import { UnifonicService } from '../auth/unifonic.service';

async function boot(dbProvider: { provide: string; useValue: unknown }): Promise<INestApplication> {
  const moduleRef = await Test.createTestingModule({
    imports: [ConfigModule.forRoot({ isGlobal: true })],
    controllers: [HealthController],
    providers: [
      { provide: TurnstileService, useValue: { getStatus: () => ({ enabled: false, siteKey: null }) } },
      { provide: UnifonicService, useValue: { isConfigured: () => false } },
      { provide: ReadinessService, useClass: ReadinessService },
      dbProvider,
    ],
  }).compile();
  const app = moduleRef.createNestApplication();
  await app.init();
  // Real HTTP listener on an ephemeral port — the probe goes over the wire.
  await app.listen(0, '127.0.0.1');
  return app;
}

async function probeReady(app: INestApplication): Promise<{ status: number; body: Record<string, unknown> }> {
  const url = await app.getUrl();
  const res = await fetch(`${url}/health/ready`);
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

describe('GET /health/ready — done-when proof (t_21195f09)', () => {
  it('200 {"status":"ok","db":"ok"} when SELECT 1 answers', async () => {
    const app = await boot({
      provide: 'DB_CONNECTION',
      useValue: { execute: async () => [{ '?column?': 1 }] },
    });
    const { status, body } = await probeReady(app);
    expect(status).toBe(200);
    expect(body).toEqual({ status: 'ok', db: 'ok' });
    await app.close();
  });

  it('503 {"status":"unavailable","db":"unreachable"} when the DB port refuses (stopped-DB class)', async () => {
    const app = await boot({
      provide: 'DB_CONNECTION',
      // Real postgres-js client against a dead port — the same shape the app
      // builds in database.module, pointed where no server listens.
      useValue: (() => {
        // eslint-disable-next-line @typescript-eslint/no-require-imports
        const pgMod = require('postgres');
        const postgres = (pgMod as { default?: typeof pgMod }).default ?? pgMod;
        return postgres('postgres://koralink:stub@127.0.0.1:5499/koralink', {
          max: 1,
          connect_timeout: 1,
        });
      })(),
    });
    const { status, body } = await probeReady(app);
    expect(status).toBe(503);
    expect(body).toEqual({ status: 'unavailable', db: 'unreachable' });
    await app.close();
  }, 30_000);

  it('503 {"status":"unavailable","db":"timeout"} when the query hangs past the 2s wall clock', async () => {
    const app = await boot({
      provide: 'DB_CONNECTION',
      useValue: { execute: () => new Promise(() => undefined) },
    });
    const { status, body } = await probeReady(app);
    expect(status).toBe(503);
    expect(body).toEqual({ status: 'unavailable', db: 'timeout' });
    await app.close();
  }, 30_000);
});
